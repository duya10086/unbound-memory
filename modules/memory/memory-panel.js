function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

export function mountMemoryPanel(container, { engine, getChatId, getCurrentChat, onReindex, onStatus = () => {} } = {}) {
    if (!container) throw new Error('记忆面板容器不存在。');
    container.replaceChildren();

    const header = element('div', 'ubt-memory-header');
    const heading = element('div', 'ubt-memory-heading');
    heading.append(element('h3', '', '记忆引擎'));
    heading.append(element('p', '', '本地保存当前聊天历史，按需检索，不额外调用 AI。'));
    header.append(heading);

    const actions = element('div', 'ubt-memory-actions');
    const reindex = element('button', 'ubt-memory-reindex', '重新索引当前聊天');
    reindex.type = 'button';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索人物、事件或历史原文';
    searchInput.setAttribute('aria-label', '搜索记忆');
    const searchButton = element('button', 'ubt-memory-search', '搜索历史');
    searchButton.type = 'button';
    const listButton = element('button', 'ubt-memory-list', '查看本聊天记忆');
    listButton.type = 'button';
    actions.append(reindex, searchInput, searchButton, listButton);

    const note = element('details', 'ubt-memory-note-editor');
    const noteSummary = element('summary', '', '手动添加一条长期记忆');
    const noteFields = element('div', 'ubt-memory-note-fields');
    const noteType = document.createElement('select');
    noteType.setAttribute('aria-label', '记忆类型');
    for (const [value, label] of [
        ['character', '人物'], ['event', '事件'], ['relationship', '人物关系'],
        ['state', '当前状态'], ['thread', '未解决剧情 / 伏笔'],
    ]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        noteType.append(option);
    }
    const noteTitle = document.createElement('input');
    noteTitle.placeholder = '标题，例如：林雪发现账目异常';
    noteTitle.setAttribute('aria-label', '记忆标题');
    const noteConfidence = document.createElement('select');
    noteConfidence.setAttribute('aria-label', '信息可靠程度');
    for (const [value, label] of [['confirmed', '已确认事实'], ['inferred', '推断 / 推测'], ['uncertain', '尚不确定']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        noteConfidence.append(option);
    }
    noteConfidence.value = 'uncertain';
    const noteKnowledge = document.createElement('select');
    noteKnowledge.setAttribute('aria-label', '信息认知类型');
    for (const [value, label] of [
        ['unspecified', '未标注 / 不适用'], ['objective', '客观发生的事实'], ['knows', '某些人物明确知道'], ['suspects', '某些人物有所怀疑'],
        ['believes', '某些人物相信但未必正确'], ['reader-only', '读者已知 / 人物未知'], ['narrator-only', '作者后台信息'],
    ]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        noteKnowledge.append(option);
    }
    const noteKnownBy = document.createElement('input');
    noteKnownBy.placeholder = '知情人物（可选，多个名字用逗号分隔）';
    noteKnownBy.setAttribute('aria-label', '知情人物');
    const notePerspective = document.createElement('input');
    notePerspective.placeholder = '认知边界说明（可选，例如：林雪只怀疑账目异常，不知道主角有证据）';
    notePerspective.setAttribute('aria-label', '认知边界说明');
    const noteContent = document.createElement('textarea');
    noteContent.rows = 3;
    noteContent.placeholder = '记录已确认的事实、人物认知或尚未证实的猜测；尽量写清楚来源和边界。';
    noteContent.setAttribute('aria-label', '记忆内容');
    const noteSave = element('button', 'ubt-memory-note-save', '保存记忆');
    noteSave.type = 'button';
    noteFields.append(noteType, noteTitle, noteConfidence, noteKnowledge, noteKnownBy, notePerspective, noteContent, noteSave);
    note.append(noteSummary, noteFields);

    const preview = element('details', 'ubt-memory-preview');
    const previewSummary = element('summary', '', '查看本轮注入给 AI 的记忆');
    const previewContent = element('pre', 'ubt-memory-preview-content', '尚未产生预加载内容。');
    preview.append(previewSummary, previewContent);

    const backupActions = element('div', 'ubt-memory-backup-actions');
    const exportButton = element('button', 'ubt-memory-export', '导出记忆备份');
    exportButton.type = 'button';
    const importButton = element('button', 'ubt-memory-import', '导入记忆备份');
    importButton.type = 'button';
    const importFile = document.createElement('input');
    importFile.type = 'file';
    importFile.accept = '.json,application/json';
    importFile.hidden = true;
    backupActions.append(element('small', 'ubt-memory-backup-note', '备份包含本地所有已索引聊天的历史原文与结构化记忆，请妥善保存。'), exportButton, importButton, importFile);

    const status = element('p', 'ubt-memory-status', '记忆引擎已启动，尚未执行索引。');
    status.setAttribute('aria-live', 'polite');
    const results = element('div', 'ubt-memory-results');
    container.append(header, actions, backupActions, note, preview, status, results);
    let editingMemoryId = null;

    function setStatus(message, good = true) {
        status.textContent = message;
        status.dataset.state = good ? 'good' : 'bad';
        onStatus(message, good);
    }

    function renderResults(result) {
        results.replaceChildren();
        const entries = [
            ...(result.memories ?? []).map(item => ({ kind: '记忆', id: item.id, memory: item, title: item.title, body: item.content, source: item.source, relevance: item.relevance })),
            ...(result.messages ?? []).map(item => ({ kind: '原始历史', title: item.chatId + ' · 第 ' + (item.index + 1) + ' 条 · ' + item.role, body: item.content, source: { chatId: item.chatId, index: item.index }, relevance: item.relevance })),
        ];
        if (!entries.length) {
            results.append(element('p', 'ubt-memory-empty', '没有找到相关内容。可以换关键词，或确认当前聊天已经完成索引。'));
            return;
        }
        for (const item of entries) {
            const card = element('article', 'ubt-memory-result');
            card.append(element('strong', 'ubt-memory-result-title', '[' + item.kind + '] ' + item.title));
            card.append(element('p', 'ubt-memory-result-body', item.body));
            if (item.source) card.append(element('small', 'ubt-memory-result-source', '来源：' + JSON.stringify(item.source)));
            if (item.memory) {
                const controls = element('div', 'ubt-memory-result-controls');
                const edit = element('button', 'ubt-memory-result-edit', '编辑');
                edit.type = 'button';
                edit.addEventListener('click', () => {
                    const memory = item.memory;
                    editingMemoryId = memory.id;
                    noteType.value = memory.type;
                    noteTitle.value = memory.title;
                    noteConfidence.value = memory.confidence;
                    noteKnowledge.value = memory.knowledgeType ?? 'unspecified';
                    noteKnownBy.value = (memory.knownBy ?? []).join('，');
                    notePerspective.value = memory.perspective ?? '';
                    noteContent.value = memory.content;
                    noteSave.textContent = '保存修改';
                    note.open = true;
                    setStatus('正在编辑记忆：' + memory.title);
                });
                const remove = element('button', 'ubt-memory-result-delete', '删除');
                remove.type = 'button';
                remove.addEventListener('click', async () => {
                    remove.disabled = true;
                    try {
                        await engine.deleteMemory(item.id);
                        card.remove();
                        setStatus('已删除记忆：' + item.title);
                    } catch (error) {
                        remove.disabled = false;
                        setStatus('删除失败：' + error.message, false);
                    }
                });
                controls.append(edit, remove);
                card.append(controls);
            }
            results.append(card);
        }
    }

    async function runSearch() {
        const query = searchInput.value.trim();
        if (!query) return setStatus('请输入要搜索的内容。', false);
        searchButton.disabled = true;
        try {
            const chatId = await getChatId();
            const result = await engine.retrieve(query, { chatId, memoryLimit: 12, historyLimit: 12 });
            renderResults(result);
            setStatus('检索完成：找到 ' + result.memories.length + ' 条结构化记忆、' + result.messages.length + ' 条历史原文。');
        } catch (error) {
            setStatus('检索失败：' + error.message, false);
        } finally {
            searchButton.disabled = false;
        }
    }

    async function runReindex() {
        reindex.disabled = true;
        try {
            const chatId = await getChatId();
            const chat = getCurrentChat();
            const count = await engine.indexChat(chat, { chatId });
            setStatus('当前聊天已重新索引：' + count + ' 条有效消息。');
            await onReindex?.();
        } catch (error) {
            setStatus('索引失败：' + error.message, false);
        } finally {
            reindex.disabled = false;
        }
    }


    exportButton.addEventListener('click', async () => {
        exportButton.disabled = true;
        try {
            const payload = await engine.exportData();
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = 'unbound-memory-backup-' + new Date().toISOString().slice(0, 10) + '.json';
            document.body.append(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            setStatus('记忆备份已导出：' + payload.messages.length + ' 条历史、' + payload.memories.length + ' 条结构化记忆。');
        } catch (error) {
            setStatus('导出备份失败：' + error.message, false);
        } finally {
            exportButton.disabled = false;
        }
    });

    importButton.addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', async () => {
        const file = importFile.files?.[0];
        if (!file) return;
        importButton.disabled = true;
        try {
            const payload = JSON.parse(await file.text());
            const result = await engine.importData(payload);
            setStatus('备份导入完成：' + result.messages + ' 条历史、' + result.memories + ' 条结构化记忆。已有相同 ID 的记录会被更新。');
        } catch (error) {
            setStatus('导入备份失败：' + error.message, false);
        } finally {
            importButton.disabled = false;
            importFile.value = '';
        }
    });

    noteSave.addEventListener('click', async () => {
        const title = noteTitle.value.trim();
        const content = noteContent.value.trim();
        if (!title || !content) return setStatus('请填写记忆标题和内容。', false);
        noteSave.disabled = true;
        try {
            const chatId = await getChatId();
            await engine.saveMemory({
                chatId,
                type: noteType.value,
                title,
                content,
                confidence: noteConfidence.value,
                knowledgeType: noteKnowledge.value,
                knownBy: noteKnownBy.value.split(/[，,]/).map(value => value.trim()).filter(Boolean),
                perspective: notePerspective.value.trim(),
                id: editingMemoryId ?? undefined,
                source: { kind: 'manual', createdIn: 'memory-panel' },
            });
            editingMemoryId = null;
            noteSave.textContent = '保存记忆';
            noteTitle.value = '';
            noteKnownBy.value = '';
            notePerspective.value = '';
            noteContent.value = '';
            noteConfidence.value = 'uncertain';
            noteKnowledge.value = 'unspecified';
            setStatus('长期记忆已保存。它只属于当前聊天，不会串入其他故事。');
        } catch (error) {
            setStatus('保存记忆失败：' + error.message, false);
        } finally {
            noteSave.disabled = false;
        }
    });

    async function listMemories() {
        listButton.disabled = true;
        try {
            const chatId = await getChatId();
            const memories = (await engine.getAllMemories())
                .filter(item => item.chatId === chatId && item.status !== 'archived')
                .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
            renderResults({ memories, messages: [] });
            setStatus('当前聊天共保存 ' + memories.length + ' 条结构化记忆。');
        } catch (error) {
            setStatus('读取记忆失败：' + error.message, false);
        } finally {
            listButton.disabled = false;
        }
    }

    listButton.addEventListener('click', listMemories);
    searchButton.addEventListener('click', runSearch);
    searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') runSearch();
    });
    reindex.addEventListener('click', runReindex);
    return {
        setStatus,
        setPreview: content => {
            previewContent.textContent = String(content ?? '').trim() || '本轮没有找到需要注入的相关记忆。';
        },
        refresh: async () => {
            try {
                const chatId = await getChatId();
                const count = getCurrentChat().length;
                setStatus('当前聊天：' + count + ' 条消息；聊天标识：' + chatId.slice(0, 8) + '…');
            } catch {
                setStatus('记忆引擎已启动；打开一个聊天后会自动建立历史索引。');
            }
        },
        destroy: () => container.replaceChildren(),
    };
}
