import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from '../snapshot-chain.js';
import { createDatabase } from '../memory-core.js';

test('snapshot chain replays a correctly linked delta', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-1');
    const next = structuredClone(db);
    next.sequence = 2;
    const delta = makeDeltaSnapshot(next, {
        snapshotId: 'delta-2',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: base.depth,
    });
    assert.equal(replaySnapshotChain([delta, base]).sequence, 2);
});

test('snapshot chain rejects a mismatched parent pointer', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-1');
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-2',
        parentSnapshotId: 'missing-parent',
        parentSequence: 0,
    });
    assert.throws(() => replaySnapshotChain([delta, base]), /parent pointer mismatch/);
});

test('snapshot chain rejects a backwards sequence', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-2');
    const delta = {
        kind: 'delta', snapshotId: 'delta-1', parentSnapshotId: base.snapshotId,
        chatId: db.chatId, sequence: -1, ledgerAppend: [], journalAppend: [],
    };
    assert.throws(() => replaySnapshotChain([delta, base]), /sequence moved backwards/);
});
