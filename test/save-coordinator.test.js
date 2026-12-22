import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoalescedSaveQueue } from '../core/save-coordinator.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('same-turn saves for one database coalesce into one immutable snapshot', async () => {
    const db = { chatId: 'chat-a', sequence: 0 };
    let clones = 0;
    const writes = [];
    const queue = createCoalescedSaveQueue({
        cloneSnapshot(value) {
            clones++;
            return structuredClone(value);
        },
        async persistSnapshot(batch) {
            writes.push(batch);
            return { sequence: batch.snapshot.sequence, forceBase: batch.forceBase };
        },
    });

    const first = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    db.sequence = 1;
    const second = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db, forceBase: true });
    db.sequence = 2;
    const third = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });

    const results = await Promise.all([first, second, third]);
    assert.equal(clones, 1);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].snapshot.sequence, 2);
    assert.equal(writes[0].forceBase, true);
    assert.deepEqual(results, [
        { sequence: 2, forceBase: true },
        { sequence: 2, forceBase: true },
        { sequence: 2, forceBase: true },
    ]);
});

test('a request arriving after a batch starts creates a separate ordered save', async () => {
    const db = { chatId: 'chat-a', sequence: 1 };
    let markStarted;
    const started = new Promise(resolve => { markStarted = resolve; });
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const writes = [];
    const queue = createCoalescedSaveQueue({
        cloneSnapshot: value => structuredClone(value),
        async persistSnapshot(batch) {
            writes.push(batch.snapshot.sequence);
            if (writes.length === 1) {
                markStarted();
                await firstGate;
            }
            return batch.snapshot.sequence;
        },
    });

    const first = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    await started;
    db.sequence = 2;
    const second = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    db.sequence = 3;
    const third = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });

    releaseFirst();
    assert.deepEqual(await Promise.all([first, second, third]), [1, 3, 3]);
    assert.deepEqual(writes, [1, 3]);
});

test('different databases remain isolated and writes stay serialized', async () => {
    const dbA = { chatId: 'chat-a', sequence: 1 };
    const dbB = { chatId: 'chat-b', sequence: 4 };
    const order = [];
    const queue = createCoalescedSaveQueue({
        cloneSnapshot: value => structuredClone(value),
        async persistSnapshot({ chatId, snapshot }) {
            order.push(`start:${chatId}`);
            await tick();
            order.push(`end:${chatId}`);
            return snapshot.sequence;
        },
    });

    const a = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db: dbA });
    const b = queue.enqueue({ handle: 'handle-b', chatId: 'chat-b', db: dbB });
    assert.deepEqual(await Promise.all([a, b]), [1, 4]);
    assert.deepEqual(order, ['start:chat-a', 'end:chat-a', 'start:chat-b', 'end:chat-b']);
});

test('a failed batch rejects all joined callers and does not poison later saves', async () => {
    const db = { chatId: 'chat-a', sequence: 1 };
    let attempts = 0;
    const queue = createCoalescedSaveQueue({
        cloneSnapshot: value => structuredClone(value),
        async persistSnapshot() {
            attempts++;
            if (attempts === 1) throw new Error('storage unavailable');
            return 'saved';
        },
    });

    const failedA = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    const failedB = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    await assert.rejects(failedA, /storage unavailable/);
    await assert.rejects(failedB, /storage unavailable/);
    assert.equal(await queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db }), 'saved');
    assert.equal(attempts, 2);
});

test('a new database object for the same chat cannot join an old pending batch', async () => {
    const oldDb = { chatId: 'chat-a', sequence: 1 };
    const newDb = { chatId: 'chat-a', sequence: 9 };
    const snapshots = [];
    const queue = createCoalescedSaveQueue({
        cloneSnapshot: value => structuredClone(value),
        async persistSnapshot({ snapshot }) {
            snapshots.push(snapshot.sequence);
            return snapshot.sequence;
        },
    });

    const oldSave = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db: oldDb });
    const newSave = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db: newDb });
    assert.deepEqual(await Promise.all([oldSave, newSave]), [1, 9]);
    assert.deepEqual(snapshots, [1, 9]);
});

test('save batches capture branch and pending revisions alongside their source arrays', async () => {
    const db = { chatId: 'chat-a', sequence: 1, branchRevision: 0, pendingRevision: 0 };
    let captured;
    const queue = createCoalescedSaveQueue({
        cloneSnapshot: value => structuredClone(value),
        getRevisionInfo: value => ({
            branchRevision: value.branchRevision,
            pendingRevision: value.pendingRevision,
        }),
        async persistSnapshot(batch) {
            captured = batch.sourceIndex;
            return batch.snapshot.sequence;
        },
    });
    const save = queue.enqueue({ handle: 'handle-a', chatId: 'chat-a', db });
    db.branchRevision = 2;
    db.pendingRevision = 3;
    await save;
    assert.equal(captured.branchRevision, 2);
    assert.equal(captured.pendingRevision, 3);
});
