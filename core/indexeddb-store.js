/**
 * Small IndexedDB key/value adapter used by the extension.
 * Failed or blocked opens are retryable; a late success after a blocked
 * rejection is closed so it cannot leak an unowned database connection.
 */
export function createIndexedDBStore({
    indexedDBImpl = globalThis.indexedDB,
    databaseName = 'unbound-memory-st-1191',
    storeName = 'kv',
    version = 1,
} = {}) {
    if (!databaseName || !storeName || !Number.isSafeInteger(version) || version < 1) {
        throw new TypeError('IndexedDB database configuration is invalid.');
    }

    let database = null;
    let databasePromise = null;
    let lifecycleGeneration = 0;

    function openDatabase() {
        if (!indexedDBImpl || typeof indexedDBImpl.open !== 'function') throw new TypeError('IndexedDB is unavailable.');
        if (database) return Promise.resolve(database);
        if (databasePromise) return databasePromise;

        const openingGeneration = lifecycleGeneration;
        const opening = new Promise((resolve, reject) => {
            let settled = false;
            let request;
            try {
                request = indexedDBImpl.open(databaseName, version);
            } catch (error) {
                settled = true;
                reject(error);
                return;
            }

            request.onupgradeneeded = () => {
                const opened = request.result;
                if (!opened.objectStoreNames?.contains?.(storeName)) opened.createObjectStore(storeName);
            };
            request.onsuccess = () => {
                const opened = request.result;
                if (settled || openingGeneration !== lifecycleGeneration) {
                    opened.close?.();
                    if (!settled) {
                        settled = true;
                        reject(new Error('IndexedDB connection was closed before opening completed.'));
                    }
                    return;
                }
                settled = true;
                database = opened;
                opened.onversionchange = () => {
                    opened.close?.();
                    if (database === opened) {
                        database = null;
                        databasePromise = null;
                    }
                };
                resolve(opened);
            };
            request.onerror = () => {
                if (settled) return;
                settled = true;
                reject(request.error ?? new Error('IndexedDB open failed.'));
            };
            request.onblocked = () => {
                if (settled) return;
                settled = true;
                reject(new Error('IndexedDB 打开被其他连接阻塞。'));
            };
        });

        const pending = opening.catch(error => {
            if (databasePromise === pending) databasePromise = null;
            throw error;
        });
        databasePromise = pending;
        return pending;
    }

    async function get(key) {
        const db = await openDatabase();
        return new Promise((resolve, reject) => {
            let transaction;
            try {
                transaction = db.transaction(storeName, 'readonly');
                const request = transaction.objectStore(storeName).get(key);
                request.onsuccess = () => resolve(request.result ?? null);
                request.onerror = () => reject(request.error ?? transaction.error ?? new Error('IndexedDB read failed.'));
                transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB read aborted.'));
            } catch (error) {
                reject(error);
            }
        });
    }

    async function write(mode, key, value) {
        const db = await openDatabase();
        return new Promise((resolve, reject) => {
            let transaction;
            try {
                transaction = db.transaction(storeName, 'readwrite');
                const store = transaction.objectStore(storeName);
                if (mode === 'put') store.put(value, key);
                else store.delete(key);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed.'));
                transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted.'));
            } catch (error) {
                reject(error);
            }
        });
    }

    function set(key, value) {
        return write('put', key, value);
    }

    function remove(key) {
        return write('delete', key);
    }

    function close() {
        lifecycleGeneration += 1;
        const opened = database;
        database = null;
        databasePromise = null;
        opened?.close?.();
    }

    return Object.freeze({ get, set, delete: remove, close });
}
