export const CHAT_PROMPT_PACKS_KEY = 'unbound-memory-prompt-packs';

export function readChatPromptPackIds(metadata, availablePackIds = []) {
    const stored = metadata?.extensions?.[CHAT_PROMPT_PACKS_KEY]?.selectedPackIds;
    if (!Array.isArray(stored)) return [];
    const available = new Set(availablePackIds);
    return [...new Set(stored.filter(id => typeof id === 'string' && available.has(id)))];
}

export function withChatPromptPackIds(metadata, ids, availablePackIds = []) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        throw new TypeError('Chat metadata must be an object.');
    }
    const next = structuredClone(metadata);
    next.extensions = next.extensions && typeof next.extensions === 'object' && !Array.isArray(next.extensions)
        ? next.extensions
        : {};
    const available = new Set(availablePackIds);
    next.extensions[CHAT_PROMPT_PACKS_KEY] = {
        selectedPackIds: [...new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && available.has(id)))],
    };
    return next;
}
