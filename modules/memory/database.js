import { MEMORY_DB_NAME, MEMORY_DB_VERSION, MEMORY_STORES } from './schema.js';

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
    });
}

export function openMemoryDatabase({ indexedDBImpl = globalThis.indexedDB } = {}) {
    if (!indexedDBImpl) throw new Error('当前环境不支持 IndexedDB，记忆数据库无法启动。');
    return new Promise((resolve, reject) => {
        const request = indexedDBImpl.open(MEMORY_DB_NAME, MEMORY_DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(MEMORY_STORES.messages)) {
                const store = db.createObjectStore(MEMORY_STORES.messages, { keyPath: 'id' });
                store.createIndex('chatId', 'chatId', { unique: false });
                store.createIndex('chatIndex', ['chatId', 'index'], { unique: true });
            }
            if (!db.objectStoreNames.contains(MEMORY_STORES.memories)) {
                const store = db.createObjectStore(MEMORY_STORES.memories, { keyPath: 'id' });
                store.createIndex('type', 'type', { unique: false });
                store.createIndex('status', 'status', { unique: false });
            }
            if (!db.objectStoreNames.contains(MEMORY_STORES.metadata)) {
                db.createObjectStore(MEMORY_STORES.metadata, { keyPath: 'key' });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('无法打开记忆数据库'));
        request.onblocked = () => reject(new Error('记忆数据库升级被其他打开的页面阻止，请关闭其他酒馆页面后重试。'));
    });
}

export function createMemoryDatabase(db) {
    if (!db) throw new TypeError('An opened IndexedDB database is required');

    async function write(storeName, value) {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value);
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve(value);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
    }

    async function readAll(storeName, indexName, query) {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = indexName ? store.index(indexName).getAll(query) : store.getAll();
        return requestResult(request);
    }

    async function remove(storeName, id) {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(id);
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'));
        });
    }

    function deleteMessagesFrom(chatId, startIndex = 0) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEMORY_STORES.messages, 'readwrite');
            const request = tx.objectStore(MEMORY_STORES.messages).index('chatId').openCursor(String(chatId));
            let deleted = 0;
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (Number(cursor.value.index) >= startIndex) {
                    cursor.delete();
                    deleted++;
                }
                cursor.continue();
            };
            request.onerror = () => reject(request.error ?? new Error('IndexedDB cleanup cursor failed'));
            tx.oncomplete = () => resolve(deleted);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB cleanup failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB cleanup aborted'));
        });
    }

    function replaceMessagesFrom(chatId, startIndex = 0, values = []) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEMORY_STORES.messages, 'readwrite');
            const store = tx.objectStore(MEMORY_STORES.messages);
            const request = store.index('chatId').openCursor(String(chatId));
            request.onsuccess = () => {
                const cursor = request.result;
                if (cursor) {
                    if (Number(cursor.value.index) >= startIndex) cursor.delete();
                    cursor.continue();
                    return;
                }
                for (const value of values) store.put(value);
            };
            request.onerror = () => reject(request.error ?? new Error('IndexedDB replace cursor failed'));
            tx.oncomplete = () => resolve(values.length);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB replace failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB replace aborted'));
        });
    }

    function iterateMessages(visitor, { chatId } = {}) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEMORY_STORES.messages, 'readonly');
            const store = tx.objectStore(MEMORY_STORES.messages);
            const source = chatId ? store.index('chatId') : store;
            const request = source.openCursor(chatId ? String(chatId) : undefined);
            let count = 0;
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return resolve(count);
                try {
                    visitor(cursor.value);
                    count++;
                    cursor.continue();
                } catch (error) {
                    reject(error);
                }
            };
            request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB cursor transaction aborted'));
        });
    }

    return Object.freeze({
        putMessage: value => write(MEMORY_STORES.messages, value),
        putMessages: async values => {
            if (!Array.isArray(values) || !values.length) return 0;
            const tx = db.transaction(MEMORY_STORES.messages, 'readwrite');
            const store = tx.objectStore(MEMORY_STORES.messages);
            for (const value of values) store.put(value);
            await new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onerror = () => reject(tx.error ?? new Error('IndexedDB bulk write failed'));
                tx.onabort = () => reject(tx.error ?? new Error('IndexedDB bulk write aborted'));
            });
            return values.length;
        },
        getMessages: chatId => readAll(MEMORY_STORES.messages, 'chatId', String(chatId)),
        getAllMessages: () => readAll(MEMORY_STORES.messages),
        iterateMessages,
        deleteMessagesFrom,
        replaceMessagesFrom,
        putMemory: value => write(MEMORY_STORES.memories, value),
        putMemories: async values => {
            if (!Array.isArray(values) || !values.length) return 0;
            const tx = db.transaction(MEMORY_STORES.memories, 'readwrite');
            const store = tx.objectStore(MEMORY_STORES.memories);
            for (const value of values) store.put(value);
            await new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onerror = () => reject(tx.error ?? new Error('IndexedDB memory bulk write failed'));
                tx.onabort = () => reject(tx.error ?? new Error('IndexedDB memory bulk write aborted'));
            });
            return values.length;
        },
        getMemories: ({ status = 'active' } = {}) => readAll(MEMORY_STORES.memories, 'status', status),
        getAllMemories: () => readAll(MEMORY_STORES.memories),
        getAllMetadata: () => readAll(MEMORY_STORES.metadata),
        deleteMemory: id => remove(MEMORY_STORES.memories, id),
        setMetadata: (key, value) => write(MEMORY_STORES.metadata, { key: String(key), value }),
        getMetadata: async key => {
            const tx = db.transaction(MEMORY_STORES.metadata, 'readonly');
            const value = await requestResult(tx.objectStore(MEMORY_STORES.metadata).get(String(key)));
            return value?.value;
        },
        close: () => db.close(),
    });
}
