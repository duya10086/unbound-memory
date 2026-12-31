import { openMemoryDatabase, createMemoryDatabase } from './database.js';
import { createMessageRecord, createMemoryRecord } from './schema.js';
import { searchMemory } from './retriever.js';
import { buildSceneQuery } from './scheduler.js';
import { buildMemoryContext } from './context.js';

export async function createMemoryEngine(options = {}) {
    const rawDb = await openMemoryDatabase(options);
    const database = createMemoryDatabase(rawDb);

    async function indexChat(chat, { chatId, startIndex = 0 } = {}) {
        if (!Array.isArray(chat) || !chatId) throw new TypeError('chat array and chatId are required');
        const records = chat.map((message, offset) => createMessageRecord(message, {
            chatId, index: startIndex + offset,
        })).filter(record => record.content.trim());
        await database.putMessages(records);
        await database.setMetadata('lastIndexed:' + chatId, {
            count: Math.max(0, startIndex + chat.length),
            indexedAt: Date.now(),
        });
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
        saveMemory,
        retrieve,
        prepareContext,
        getAllMemories: database.getAllMemories,
        getMessages: database.getMessages,
        deleteMemory: database.deleteMemory,
        close: database.close,
    });
}

export { buildSceneQuery, buildMemoryContext, rankMemoryDocuments } from './public-api.js';
