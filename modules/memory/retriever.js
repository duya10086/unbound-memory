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

function rankOne(document, queryTokens, queryText) {
    const score = scoreDocument(document, queryTokens, queryText);
    return score > 0 ? { ...document, relevance: Number(score.toFixed(3)) } : null;
}

export function rankMemoryDocuments(documents, query, { limit = 12, chatId } = {}) {
    const queryText = String(query ?? '').trim();
    if (!queryText) return [];
    const tokens = tokenize(queryText);
    return (Array.isArray(documents) ? documents : [])
        .filter(item => !chatId || item.chatId === chatId)
        .map(item => rankOne(item, tokens, queryText))
        .filter(Boolean)
        .sort((a, b) => b.relevance - a.relevance || Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
        .slice(0, Math.max(0, limit));
}

async function rankHistoryCursor(database, query, { limit = 8, chatId } = {}) {
    const queryText = String(query ?? '').trim();
    if (!queryText || !chatId) return [];
    const tokens = tokenize(queryText);
    const best = [];
    await database.iterateMessages(document => {
        if (document.chatId !== chatId) return;
        const ranked = rankOne(document, tokens, queryText);
        if (!ranked) return;
        best.push(ranked);
        best.sort((a, b) => b.relevance - a.relevance);
        if (best.length > limit) best.pop();
    }, { chatId });
    return best;
}

export async function searchMemory(database, query, options = {}) {
    const chatId = String(options.chatId ?? '').trim();
    if (!chatId) return { memories: [], messages: [], skippedReason: 'missing-chat-id' };
    const memories = await database.getMemories({ status: 'active' });
    const rankedMemories = rankMemoryDocuments(memories, query, {
        limit: options.memoryLimit ?? 10,
        chatId,
    });
    const rankedMessages = options.includeHistory === false
        ? []
        : await rankHistoryCursor(database, query, {
            limit: options.historyLimit ?? 8,
            chatId,
        });
    return { memories: rankedMemories, messages: rankedMessages };
}
