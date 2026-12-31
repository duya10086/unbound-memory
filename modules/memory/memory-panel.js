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
    actions.append(reindex, searchInput, searchButton);

    const status = element('p', 'ubt-memory-status', '记忆引擎已启动，尚未执行索引。');
    status.setAttribute('aria-live', 'polite');
    const results = element('div', 'ubt-memory-results');
    container.append(header, actions, status, results);

    function setStatus(message, good = true) {
        status.textContent = message;
        status.dataset.state = good ? 'good' : 'bad';
        onStatus(message, good);
    }

    function renderResults(result) {
        results.replaceChildren();
        const entries = [
            ...(result.memories ?? []).map(item => ({ kind: '记忆', title: item.title, body: item.content, source: item.source, relevance: item.relevance })),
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

    searchButton.addEventListener('click', runSearch);
    searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') runSearch();
    });
    reindex.addEventListener('click', runReindex);
    return {
        setStatus,
        refresh: async () => {
            const chatId = await getChatId();
            const count = getCurrentChat().length;
            setStatus('当前聊天：' + count + ' 条消息；聊天标识：' + chatId.slice(0, 8) + '…');
        },
        destroy: () => container.replaceChildren(),
    };
}
