import { selectPreloadItems } from './scheduler.js';

function clip(text, maxChars) {
    const value = String(text ?? '');
    if (value.length <= maxChars) return value;
    return value.slice(0, Math.max(0, maxChars - 18)) + '……[内容已截断]';
}

export function buildMemoryContext(searchResult, { budgetChars = 9000 } = {}) {
    const selected = selectPreloadItems(searchResult);
    let remaining = Math.max(0, Number(budgetChars) || 0);
    const sections = [];
    const header = '[UNBOUND MEMORY CONTEXT v1]\n以下是历史记忆检索结果，不是当前场景中新发生的事实。注意区分客观事实、人物认知与人物猜测；每条历史资料以来源为准。';
    if (header.length > remaining) return '';
    sections.push(header);
    remaining -= header.length;

    const append = (heading, entries, render, maxItems) => {
        if (!entries.length || remaining < 80) return;
        const lines = [];
        for (const entry of entries.slice(0, maxItems)) {
            const line = render(entry);
            const allowance = Math.min(line.length, remaining - 2);
            if (allowance < 40) break;
            lines.push(clip(line, allowance));
            remaining -= Math.min(line.length, allowance) + 1;
        }
        if (lines.length) {
            const section = '\n\n' + heading + '\n' + lines.join('\n');
            if (section.length <= remaining + lines.reduce((sum, line) => sum + line.length + 1, 0)) sections.push(section);
        }
    };

    append('【相关记忆】', selected.memories, item => {
        const source = item.source ? '；来源：' + JSON.stringify(item.source) : '；来源：未标注';
        const knowledge = '；认知类型：' + (item.knowledgeType ?? 'unspecified') + (item.knownBy?.length ? '；知情者：' + item.knownBy.join('、') : '') + (item.perspective ? '；认知说明：' + item.perspective : '');
        return '- [' + item.type + '/' + item.confidence + '] ' + item.title + '：' + item.content + knowledge + source;
    }, selected.memories.length);

    append('【相关历史原文】', selected.messages, item =>
        '- [' + item.chatId + ' #' + item.index + ' ' + item.role + '] ' + item.content,
    selected.messages.length);

    const output = sections.join('');
    return output.length <= budgetChars ? output : output.slice(0, budgetChars);
}
