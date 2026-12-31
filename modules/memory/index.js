import { openMemoryDatabase, createMemoryDatabase } from './database.js';
import { createMessageRecord, createMemoryRecord } from './schema.js';
import { searchMemory } from './retriever.js';
import { buildSceneQuery } from './scheduler.js';
import { buildMemoryContext } from './context.js';

export async function createMemoryEngine(options = {}) {
    const rawDb = await openMemoryDatabase(options);
    const database = createMemoryDatabase(rawDb);

    async function syncChat(chat, { chatId, overlap = 4 } = {}) {
        if (!Array.isArray(chat) || !chatId) throw new TypeError('chat array and chatId are required');
        const key = 'lastIndexed:' + chatId;
        const previous = await database.getMetadata(key);
        const previousCount = Number(previous?.count) || 0;
        const startIndex = Math.max(0, Math.min(previousCount, chat.length) - Math.max(0, overlap));
        const records = chat.slice(startIndex).map((message, offset) => createMessageRecord(message, {
            chatId, index: startIndex + offset,
        })).filter(record => record.content.trim());
        await database.putMessages(records);
        await database.deleteMessagesFrom(chatId, chat.length);
        await database.setMetadata(key, { count: chat.length, indexedAt: Date.now() });
        return { indexed: records.length, fromIndex: startIndex, total: chat.length };
    }

    async function indexChat(chat, { chatId } = {}) {
        if (!Array.isArray(chat) || !chatId) throw new TypeError('chat array and chatId are required');
        const records = chat.map((message, index) => createMessageRecord(message, {
            chatId, index,
        })).filter(record => record.content.trim());
        await database.putMessages(records);
        await database.deleteMessagesFrom(chatId, chat.length);
        await database.setMetadata('lastIndexed:' + chatId, { count: chat.length, indexedAt: Date.now() });
        return records.length;
    }

    async function saveMemory(input) {
        const record = createMemoryRecord(input);
        await database.putMemory(record);
        return record;
    }

    async function retrieve(query, searchOptions = {}) {
        return searchMemory(database, query, searchOptions);
    }

    async function exportData() {
        const [messages, memories, metadata] = await Promise.all([
            database.getAllMessages(),
            database.getAllMemories(),
            database.getAllMetadata(),
        ]);
        return {
            format: 'unbound-memory-backup',
            version: 1,
            exportedAt: new Date().toISOString(),
            messages,
            memories,
            metadata,
        };
    }

    async function importData(payload) {
        if (!payload || payload.format !== 'unbound-memory-backup' || payload.version !== 1) {
            throw new TypeError('备份文件格式或版本不受支持。');
        }
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        const memories = Array.isArray(payload.memories) ? payload.memories : [];
        const metadata = Array.isArray(payload.metadata) ? payload.metadata : [];
        if (messages.some(item => !item?.id || !item?.chatId || !Number.isInteger(item.index))) {
            throw new TypeError('备份中的历史消息记录不完整，已取消导入。');
        }
        const memoryRecords = memories.map(item => createMemoryRecord(item));
        if (metadata.some(item => !item?.key)) throw new TypeError('备份中的元数据记录不完整，已取消导入。');
        if (messages.length) await database.putMessages(messages);
        if (memoryRecords.length) await database.putMemories(memoryRecords);
        for (const item of metadata) await database.setMetadata(item.key, item.value);
        return { messages: messages.length, memories: memories.length, metadata: metadata.length };
    }

    async function prepareContext(chat, contextOptions = {}) {
        const query = buildSceneQuery(chat, contextOptions);
        if (!query) return { query, result: { memories: [], messages: [] }, content: '' };
        const result = await retrieve(query, contextOptions);
        return {
            query,
            result,
            content: buildMemoryContext(result, contextOptions),
        };
    }

    return Object.freeze({
        indexChat,
        syncChat,
        saveMemory,
        retrieve,
        exportData,
        importData,
        prepareContext,
        getAllMemories: database.getAllMemories,
        getMessages: database.getMessages,
        deleteMemory: database.deleteMemory,
        close: database.close,
    });
}

export { buildSceneQuery, buildMemoryContext, rankMemoryDocuments } from './public-api.js';
