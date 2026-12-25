import test from 'node:test';
import assert from 'node:assert/strict';
import { createIndexedDBStore } from '../core/indexeddb-store.js';

function makeFakeIndexedDB({ blockFirstOpen = false, failRead = false } = {}) {
    const data = new Map();
    const stores = new Set();
    const databases = [];
    let opens = 0;
    let closed = 0;

    const indexedDBImpl = {
        open(name, version) {
            opens += 1;
            const request = { result: null, error: null };
            const database = {
                name,
                version,
                objectStoreNames: { contains: store => stores.has(store) },
                createObjectStore(store) { stores.add(store); },
                transaction(storeName, mode) {
                    assert.equal(stores.has(storeName), true);
                    const transaction = {
                        error: null,
                        mode,
                        objectStore() {
                            return {
                                get(key) {
                                    const req = { result: undefined, error: null };
                                    queueMicrotask(() => {
                                        if (failRead) {
                                            req.error = new Error('read failed');
                                            req.onerror?.();
                                            transaction.error = req.error;
                                            transaction.onabort?.();
                                        } else {
                                            req.result = data.get(key);
                                            req.onsuccess?.();
                                        }
                                    });
                                    return req;
                                },
                                put(value, key) {
                                    data.set(key, structuredClone(value));
                                    queueMicrotask(() => transaction.oncomplete?.());
                                },
                                delete(key) {
                                    data.delete(key);
                                    queueMicrotask(() => transaction.oncomplete?.());
                                },
                            };
                        },
                    };
                    return transaction;
                },
                close() { closed += 1; },
                onversionchange: null,
            };
            databases.push(database);
            request.result = database;
            queueMicrotask(() => {
                request.onupgradeneeded?.();
                if (blockFirstOpen && opens === 1) {
                    request.onblocked?.();
                    queueMicrotask(() => request.onsuccess?.());
                } else {
                    request.onsuccess?.();
                }
            });
            return request;
        },
    };
    return { indexedDBImpl, data, databases, get opens() { return opens; }, get closed() { return closed; } };
}

test('IndexedDB store supports get, set, delete and reuses its open connection', async () => {
    const fake = makeFakeIndexedDB();
    const store = createIndexedDBStore({ indexedDBImpl: fake.indexedDBImpl });
    assert.equal(await store.get('missing'), null);
    await store.set('chat-a', { sequence: 3 });
    assert.deepEqual(await store.get('chat-a'), { sequence: 3 });
    await store.delete('chat-a');
    assert.equal(await store.get('chat-a'), null);
    assert.equal(fake.opens, 1);
    store.close();
    assert.equal(fake.closed, 1);
});

test('blocked IndexedDB open is retryable and a late success is closed', async () => {
    const fake = makeFakeIndexedDB({ blockFirstOpen: true });
    const store = createIndexedDBStore({ indexedDBImpl: fake.indexedDBImpl });
    await assert.rejects(store.get('key'), /被其他连接阻塞/);
    // Let the late onsuccess callback run after the blocked rejection.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fake.closed, 1);
    await store.set('key', 'value');
    assert.equal(await store.get('key'), 'value');
    assert.equal(fake.opens, 2);
});

test('IndexedDB read failures reject rather than masquerading as missing data', async () => {
    const fake = makeFakeIndexedDB({ failRead: true });
    const store = createIndexedDBStore({ indexedDBImpl: fake.indexedDBImpl });
    await assert.rejects(store.get('key'), /read failed/);
});


test('IndexedDB version changes close the old connection and allow a fresh open', async () => {
    const fake = makeFakeIndexedDB();
    const store = createIndexedDBStore({ indexedDBImpl: fake.indexedDBImpl });
    await store.set('key', 'before');
    fake.databases[0].onversionchange();
    assert.equal(fake.closed, 1);
    await store.set('key', 'after');
    assert.equal(fake.opens, 2);
    assert.equal(await store.get('key'), 'after');
});


test('closing while an IndexedDB open is pending rejects it and closes late success', async () => {
    const fake = makeFakeIndexedDB();
    const store = createIndexedDBStore({ indexedDBImpl: fake.indexedDBImpl });
    const pending = store.get('key');
    store.close();
    await assert.rejects(pending, /closed before opening completed/);
    assert.equal(fake.closed, 1);
});


test('missing IndexedDB does not prevent extension modules from constructing the adapter', async () => {
    const store = createIndexedDBStore({ indexedDBImpl: null });
    await assert.rejects(store.get('key'), /IndexedDB is unavailable/);
});
