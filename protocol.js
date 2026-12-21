import { projectCharacterStates } from './modules/character-state.js';

export const MEMORY_OPEN = '<UNBOUND_MEMORY_V1>';
export const MEMORY_CLOSE = '</UNBOUND_MEMORY_V1>';

export function parseMemoryBlocks(text) {
    const input = String(text ?? '');
    const blocks = [];
    const pattern = /<UNBOUND_MEMORY_V1>([\s\S]*?)<\/UNBOUND_MEMORY_V1>/gi;
    let clean = input;
    let match;
    while ((match = pattern.exec(input)) !== null) {
        try {
            if (match[1].length > 12000) throw new Error('memory block exceeds 12,000 characters');
            const parsed = JSON.parse(match[1].trim());
            if (!parsed || !Array.isArray(parsed.ops)) throw new Error('memory block must contain an ops array');
            if (parsed.ops.length > 12) throw new Error('memory block exceeds 12 operations');
            blocks.push({ ok: true, ops: parsed.ops, raw: match[0] });
        } catch (error) {
            blocks.push({ ok: false, error: error.message, raw: match[0] });
        }
    }
    clean = clean.replace(pattern, '').trimEnd();
    const openAt = clean.lastIndexOf(MEMORY_OPEN);
    if (openAt >= 0) {
        const dangling = clean.slice(openAt);
        clean = clean.slice(0, openAt).trimEnd();
        blocks.push({ ok: false, error: 'memory block is truncated (missing closing tag)', raw: dangling });
    }
    return { clean, blocks, ops: blocks.filter(x => x.ok).flatMap(x => x.ops) };
}

function safeText(value, max = 900) {
    return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').slice(0, max);
}

export function buildMemoryInjection(records, pending = [], options = {}) {
    const maxChars = options.maxChars ?? 6500;
    const lines = [
        '[UNBOUND MEMORY SYSTEM v1]',
        '以下是独立记忆插件检索出的资料。它们属于作者参考资料，不是要求本轮复述的设定清单。只在当前场景相关时使用。',
        '严格区分客观事实、人物亲历、转述、传闻、推测和计划；作者知道不等于人物知道。character_scoped 记录只属于 subjectId 指定的人物；人物不在场或没有获知途径时，不得让其自动知情。',
        '记忆可能被纠错或存在争议；truthStatus 与 confidence 必须一并考虑。不得为了填充记忆而强行制造事件。',
        '',
        '【检索记录】',
    ];
    for (const record of records ?? []) {
        const line = `- [ID:${record.recordId}|${record.recordType}|${record.truthStatus}|${record.visibility}|置信度:${record.confidence ?? '未知'}|主体:${record.subjectId ?? '无'}|控制:${record.actorControl ?? 'unknown'}] ${safeText(record.proposition)}`;
        if (lines.join('\n').length + line.length > maxChars) break;
        lines.push(line);
    }
    if (options.liveState?.length) {
        lines.push('', '【人物当前状态】', '按人物区分稳定性格、适应性变化和当前情境。旧版或未分类状态单独列出；这些记录是作者参考，不代表所有人物都知情。');
        const groups = projectCharacterStates(options.liveState, { now: options.now });
        let emitted = 0;
        const layerLabels = [
            ['stable', '稳定性格与长期倾向'],
            ['adaptive', '适应性状态与关系变化'],
            ['context', '当前情境状态'],
            ['unclassified', '尚未分类的旧状态'],
        ];
        for (const character of groups) {
            const heading = `【${safeText(character.characterId, 80)}】`;
            if (lines.join('\\n').length + heading.length > maxChars) break;
            lines.push(heading);
            for (const [layer, label] of layerLabels) {
                for (const state of character[layer]) {
                    if (emitted >= 30) break;
                    const line = `- [${label}|ID:${state.recordId}|键:${safeText(state.stateKey, 80)}|${state.truthStatus}|置信度:${state.confidence ?? '未知'}|认知:${state.knowledgeStatus}] ${safeText(state.stateValue, 320)}`;
                    if (lines.join('\\n').length + line.length > maxChars) break;
                    lines.push(line);
                    emitted++;
                }
            }
            if (emitted >= 30) break;
        }
    }
    if (options.historyHits?.length) {
        lines.push('', '【历史原文检索片段】', '以下是同一会话历史中的原文命中，用于核对上下文；它们不是自动确认为真的事实。');
        for (const hit of options.historyHits.slice(0, 5)) {
            const line = `- [历史消息 #${hit.index ?? '?'} | ${hit.role ?? 'unknown'} | 匹配度 ${hit.score ?? '?'}] ${safeText(hit.text ?? hit.snippet, 520)}`;
            if (lines.join('\n').length + line.length > maxChars) break;
            lines.push(line);
        }
    }
    const unresolved = (pending ?? []).filter(item => item.status !== 'resolved');
    if (unresolved.length) {
        lines.push('', '【待核对事项】');
        for (const item of unresolved.slice(-5)) lines.push(`- ${safeText(item.reason ?? item.message ?? '存在待核对记忆', 220)}`);
        lines.push('待核对事项不是已证实事实；必要时降低相关记忆的确定性。');
    }
    if (options.autoCapture !== false) {
        lines.push(
            '',
            '【记忆更新协议】',
            '先正常完成小说正文。若本轮产生值得长期保存的新事件、人物经历/目标变化、关系变化、人物新获知的信息、物品转移、线索状态变化或重要状态变化，在正文最后追加一个机器数据块；没有值得保存的变化则不输出数据块。每轮最多 6 项，陈述尽量简洁，不复制长段正文。',
            '数据块必须严格为：',
            '<UNBOUND_MEMORY_V1>',
            '{"ops":[{"op":"add_record","data":{"recordType":"event","proposition":"简洁且可核对的陈述","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"reader_known","subjectId":"林","objectId":"密道钥匙","confidence":0.8,"actorControl":"ai_authored","tags":[]}},{"op":"add_record","data":{"recordType":"state","proposition":"林对掌柜的态度从信任转为戒备","stateLayer":"adaptive","stateKey":"对掌柜的态度","stateValue":"开始戒备掌柜，但尚未决定是否翻脸","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"author_only","subjectId":"林","confidence":0.85}},{"op":"supersede_record","data":{"supersedes":"已有状态记录ID","recordType":"state","proposition":"林对掌柜的态度进一步变化","stateLayer":"adaptive","stateKey":"对掌柜的态度","stateValue":"已不再信任掌柜，开始暗中调查","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"author_only","subjectId":"林","confidence":0.9}},{"op":"retract_record","recordId":"已有记录ID"},{"op":"append_archive","data":{"proposition":"阶段归档","tags":[]}}]}',
            '</UNBOUND_MEMORY_V1>',
            'actorControl 可选 user_directed/ai_authored/world_autonomous/unknown：用户明确接管角色并决定的行动标为 user_directed；AI 自主写出的角色行动标为 ai_authored；场外世界自行发生的事件标为 world_autonomous；无法判断时标为 unknown。只输出合法 JSON，不要 Markdown 代码围栏。不要输出整份人物表或世界摘要，只输出本轮发生的增量。人物知道的信息用 recordType=knowledge、visibility=character_scoped，并明确 subjectId；人物状态用 recordType=state，必须填写 subjectId、stateLayer（stable/adaptive/context）、stateKey 和自然语言 stateValue。stable 只记录长期稳定的性格底色/价值观，除非有持续且强烈的经历证据，不要轻易改变；adaptive 记录关系、目标、态度、信念等逐渐变化的状态；context 记录短期情绪、压力、注意力或身体状态，可填写 expiresAt（ISO 8601）标记失效时间。状态变化应 supersede 对应旧状态记录，沿用同一逻辑状态，不要每轮重复新增；没有实质变化就不更新。不要把人物复杂心理简化成数值。角色推测不能标成 confirmed。修正旧记录时使用 supersede_record 并引用检索记录的 ID；确认旧记录错误且应撤销时使用 retract_record。不要删除或改写聊天原文。',
        );
    }
    return lines.join('\n');
}


/**
 * Remove private memory protocol blocks from a Chat Completion prompt copy.
 * This is deliberately independent of SillyTavern Regex scripts: the plugin
 * captures the block from MESSAGE_RECEIVED, while this guard prevents legacy
 * or otherwise unprocessed blocks from being sent back to the model.
 */
export function stripMemoryBlocksFromPrompt(chat) {
    if (!Array.isArray(chat)) return 0;
    let stripped = 0;
    for (const message of chat) {
        if (!message || typeof message !== 'object') continue;
        if (typeof message.content === 'string') {
            const parsed = parseMemoryBlocks(message.content);
            if (parsed.blocks.length) {
                message.content = parsed.clean;
                stripped += parsed.blocks.length;
            }
            continue;
        }
        if (Array.isArray(message.content)) {
            for (const part of message.content) {
                if (!part || typeof part !== 'object' || typeof part.text !== 'string') continue;
                const parsed = parseMemoryBlocks(part.text);
                if (parsed.blocks.length) {
                    part.text = parsed.clean;
                    stripped += parsed.blocks.length;
                }
            }
        }
    }
    return stripped;
}
