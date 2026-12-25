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


test('snapshot chain rejects entries outside the delta sequence interval', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-range');
    const delta = {
        kind: 'delta', snapshotId: 'delta-range', parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence, chatId: db.chatId, sequence: 3,
        ledgerAppend: [{ seq: 0 }], journalAppend: [], recordsUpsert: [],
    };
    assert.throws(() => replaySnapshotChain([delta, base]), /ledger sequence is outside/);
});

test('snapshot chain rejects a forged parent sequence', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-parent-seq');
    const delta = {
        kind: 'delta', snapshotId: 'delta-parent-seq', parentSnapshotId: base.snapshotId,
        parentSequence: 99, chatId: db.chatId, sequence: 3,
        ledgerAppend: [], journalAppend: [], recordsUpsert: [],
    };
    assert.throws(() => replaySnapshotChain([delta, base]), /parent sequence mismatch/);
});

test('snapshot chain rejects a mismatched base database identity', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-identity');
    base.database.chatId = 'chat-b';
    assert.throws(() => replaySnapshotChain([base]), /base identity or sequence mismatch/);
});

test('snapshot chain remains compatible with deltas written before parentSequence was stored', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-legacy');
    const delta = {
        kind: 'delta', snapshotId: 'delta-legacy', parentSnapshotId: base.snapshotId,
        chatId: db.chatId, sequence: base.sequence,
        ledgerAppend: [], journalAppend: [], recordsUpsert: [],
    };
    assert.equal(replaySnapshotChain([delta, base]).chatId, 'chat-a');
});
