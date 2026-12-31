function tokenize(value) {
    const text = String(value ?? '').toLocaleLowerCase();
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
        const words = [...segmenter.segment(text)]
            .map(item => item.segment.trim())
            .filter(item => item.length > 1 || /[a-z0-9]/i.test(item));
        if (words.length) return [...new Set(words)];
    }
    const latin = text.match(/[a-z0-9_]{2,}/g) ?? [];
    const cjk = text.replace(/[^\u3400-\u9fff]/g, '');
    const grams = [];
    for (let i = 0; i < cjk.length - 1; i++) grams.push(cjk.slice(i, i + 2));
    return [...new Set([...latin, ...grams])];
}

function scoreDocument(document, queryTokens, queryText) {
    const title = String(document.title ?? '');
    const content = String(document.content ?? '');
    const haystack = (title + '\n' + content).toLocaleLowerCase();
    let score = 0;
    if (queryText && haystack.includes(queryText.toLocaleLowerCase())) score += 8;
    for (const token of queryTokens) {
        const titleHits = title.toLocaleLowerCase().split(token).length - 1;
        const bodyHits = content.toLocaleLowerCase().split(token).length - 1;
        if (titleHits) score += 4 + Math.min(titleHits, 3);
        if (bodyHits) score += Math.min(bodyHits, 5);
    }
    if (document.status === 'archived') score *= 0.25;
    if (document.confidence === 'confirmed') score *= 1.15;
    return score;
}

export function rankMemoryDocuments(documents, query, { limit = 12, chatId } = {}) {
    const queryText = String(query ?? '').trim();
    if (!queryText) return [];
    const tokens = tokenize(queryText);
    return (Array.isArray(documents) ? documents : [])
        .filter(item => !chatId || !item.chatId || item.chatId === chatId)
        .map(item => ({ item, score: scoreDocument(item, tokens, queryText) }))
        .filter(result => result.score > 0)
        .sort((a, b) => b.score - a.score || Number(b.item.updatedAt ?? 0) - Number(a.item.updatedAt ?? 0))
        .slice(0, Math.max(0, limit))
        .map(result => ({ ...result.item, relevance: Number(result.score.toFixed(3)) }));
}

export async function searchMemory(database, query, options = {}) {
    const [memories, messages] = await Promise.all([
        database.getMemories({ status: 'active' }),
        options.includeHistory === false
            ? Promise.resolve([])
            : options.chatId
                ? database.getMessages(options.chatId)
                : database.getAllMessages(),
    ]);
    const rankedMemories = rankMemoryDocuments(memories, query, { limit: options.memoryLimit ?? 10 });
    const rankedMessages = rankMemoryDocuments(messages, query, { limit: options.historyLimit ?? 8, chatId: options.chatId });
    return { memories: rankedMemories, messages: rankedMessages };
}
