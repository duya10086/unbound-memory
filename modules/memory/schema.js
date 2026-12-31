export const MEMORY_DB_NAME = 'unbound-memory';
export const MEMORY_DB_VERSION = 1;
export const MEMORY_STORES = Object.freeze({
    messages: 'messages',
    memories: 'memories',
    metadata: 'metadata',
});

export const MEMORY_TYPES = Object.freeze([
    'character', 'event', 'relationship', 'state', 'thread'
]);

export function normalizeMessageContent(content) {
    if (typeof content === 'string') return content;
    if (content == null) return '';
    if (!Array.isArray(content)) return String(content?.mes ?? '');
    return content.map(part => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
    }).filter(Boolean).join('\n');
}

export function createMessageRecord(message, { chatId, index, timestamp = Date.now() } = {}) {
    if (!chatId) throw new TypeError('chatId is required');
    if (!Number.isInteger(index) || index < 0) throw new TypeError('message index must be a non-negative integer');
    const content = normalizeMessageContent(message?.content ?? message?.mes);
    return {
        id: String(chatId) + ':' + index,
        chatId: String(chatId),
        index,
        role: String(message?.role ?? (message?.is_user ? 'user' : message?.is_system ? 'system' : 'assistant')),
        name: String(message?.name ?? ''),
        content,
        timestamp: Number(message?.timestamp) || timestamp,
        updatedAt: Date.now(),
    };
}

export function createMemoryRecord(input = {}) {
    const type = String(input.type ?? '');
    if (!MEMORY_TYPES.includes(type)) throw new TypeError('Unsupported memory type: ' + type);
    const chatId = String(input.chatId ?? '').trim();
    if (!chatId) throw new TypeError('Memory chatId is required to prevent cross-story leakage');
    const title = String(input.title ?? '').trim();
    const content = String(input.content ?? '').trim();
    if (!title || !content) throw new TypeError('Memory title and content are required');
    const now = Date.now();
    return {
        id: String(input.id ?? (type + '_' + now + '_' + Math.random().toString(36).slice(2, 8))),
        chatId,
        type,
        title,
        content,
        entityIds: Array.isArray(input.entityIds) ? [...new Set(input.entityIds.map(String))] : [],
        knowledgeType: ['objective', 'knows', 'suspects', 'believes', 'reader-only', 'narrator-only'].includes(input.knowledgeType) ? input.knowledgeType : 'unspecified',
        knownBy: Array.isArray(input.knownBy) ? [...new Set(input.knownBy.map(value => String(value).trim()).filter(Boolean))] : [],
        perspective: String(input.perspective ?? '').trim(),
        source: input.source && typeof input.source === 'object' ? { ...input.source } : null,
        confidence: ['confirmed', 'inferred', 'uncertain'].includes(input.confidence) ? input.confidence : 'uncertain',
        status: input.status === 'archived' ? 'archived' : 'active',
        createdAt: Number(input.createdAt) || now,
        updatedAt: now,
    };
}
