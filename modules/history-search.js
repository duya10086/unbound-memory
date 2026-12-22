import { tokenizeText } from '../memory-core.js';
import { parseMemoryBlocks } from '../protocol.js';

// Chat messages are mutable in SillyTavern (editing and swiping replace .mes).
// Keep tokenization runtime-only and validate the cached source text on every read.
const messageTokenCache = new WeakMap();

function getMessageIndex(message) {
    const sourceText = message.mes;
    const cached = messageTokenCache.get(message);
    if (cached?.sourceText === sourceText) return cached;

    const cleanText = parseMemoryBlocks(sourceText).clean.trim();
    const tokens = cleanText ? tokenizeText(cleanText) : [];
    const frequencies = new Map();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    const entry = {
        sourceText,
        cleanText,
        lowerText: cleanText.toLocaleLowerCase(),
        frequencies,
    };
    messageTokenCache.set(message, entry);
    return entry;
}

function messageRole(message) {
    if (message.is_user === true) return 'user';
    if (message.is_system === true) return 'system';
    return 'assistant';
}

function makeSnippet(text, lowerText, terms, maxLength = 520) {
    if (text.length <= maxLength) return text;
    let firstMatch = -1;
    for (const term of terms) {
        if (term.length < 2) continue;
        const position = lowerText.indexOf(term);
        if (position >= 0 && (firstMatch < 0 || position < firstMatch)) firstMatch = position;
    }
    const start = firstMatch < 0 ? 0 : Math.max(0, firstMatch - 160);
    const end = Math.min(text.length, start + maxLength);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/**
 * Search the already-loaded SillyTavern chat array. This is local-only:
 * no DOM scraping, server request, embedding model, or additional AI endpoint.
 *
 * filters.endIndex is inclusive. filters.scanLimit bounds the number of
 * messages inspected, newest first.
 */
export function searchChatMessages(chat, query, options = {}) {
    if (!Array.isArray(chat)) return [];
    const terms = new Set(tokenizeText(query));
    if (!terms.size) return [];

    const limit = Math.max(1, Math.min(Number.isInteger(options.limit) ? options.limit : 5, 20));
    const filters = options.filters ?? {};
    const endIndex = Math.min(
        chat.length - 1,
        Number.isInteger(filters.endIndex) ? filters.endIndex : chat.length - 1,
    );
    const scanLimit = Math.max(1, Math.min(
        Number.isInteger(filters.scanLimit) ? filters.scanLimit : 1800,
        5000,
    ));
    const startIndex = Math.max(0, endIndex - scanLimit + 1);
    if (endIndex < startIndex) return [];

    const normalizedQuery = String(query ?? '').trim().toLocaleLowerCase();
    const ranked = [];

    for (let index = endIndex; index >= startIndex; index--) {
        const message = chat[index];
        if (!message || typeof message !== 'object' || message.is_system === true || typeof message.mes !== 'string') continue;

        // Older conversations may still contain protocol blocks. Parse a copy;
        // never mutate the user's original chat message during retrieval.
        const indexed = getMessageIndex(message);
        const cleanText = indexed.cleanText;
        if (!cleanText) continue;

        let overlap = 0;
        for (const term of terms) overlap += indexed.frequencies.get(term) ?? 0;
        if (!overlap) continue;

        const phraseBoost = normalizedQuery.length >= 2 && indexed.lowerText.includes(normalizedQuery) ? 5 : 0;
        const distance = Math.max(0, endIndex - index);
        const recencyBoost = 0.15 / (distance + 1);
        const score = overlap + phraseBoost + recencyBoost;

        ranked.push({
            index,
            role: messageRole(message),
            name: typeof message.name === 'string' ? message.name : null,
            swipeId: Number.isInteger(message.swipe_id) ? message.swipe_id : 0,
            timestamp: message.send_date ?? null,
            score: Number(score.toFixed(3)),
            text: makeSnippet(cleanText, indexed.lowerText, terms),
        });
    }

    ranked.sort((a, b) => b.score - a.score || b.index - a.index);
    return ranked.slice(0, limit);
}
