const CHAT_ID_KEY = 'unbound_memory_chat_id';
const pendingChatIds = new WeakMap();

function makeId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'ubm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

export async function getOrCreateMemoryChatId(context) {
    const metadata = context?.chatMetadata;
    if (!metadata || typeof metadata !== 'object') {
        throw new Error('当前酒馆没有提供 chatMetadata，无法安全区分不同聊天。');
    }
    if (metadata[CHAT_ID_KEY]) return String(metadata[CHAT_ID_KEY]);
    if (pendingChatIds.has(metadata)) return pendingChatIds.get(metadata);
    if (typeof context.saveMetadata !== 'function') {
        throw new Error('当前酒馆没有提供 saveMetadata，无法持久化聊天标识。');
    }
    const pending = (async () => {
        const id = makeId();
        metadata[CHAT_ID_KEY] = id;
        try {
            await context.saveMetadata();
            return id;
        } catch (error) {
            delete metadata[CHAT_ID_KEY];
            throw error;
        }
    })();
    pendingChatIds.set(metadata, pending);
    try {
        return await pending;
    } finally {
        pendingChatIds.delete(metadata);
    }
}

export function getCurrentRawChat(context) {
    return Array.isArray(context?.chat) ? context.chat : [];
}

export function injectMemoryMessage(chat, content) {
    if (!Array.isArray(chat) || !String(content ?? '').trim()) return false;
    const marker = '[UNBOUND MEMORY CONTEXT v1]';
    if (chat.some(message => typeof message?.content === 'string' && message.content.includes(marker))) return false;
    const lastUserIndex = chat.reduce((last, message, index) => message?.role === 'user' ? index : last, -1);
    const message = { role: 'system', content };
    if (lastUserIndex >= 0) chat.splice(lastUserIndex, 0, message);
    else chat.push(message);
    return true;
}
