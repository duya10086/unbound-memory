import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, appendTurn, applyOperations, forkSession, validateDatabaseForImport } from '../memory-core.js';
import { assertSnapshotStorageIdentity, makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from '../snapshot-chain.js';

function addRecord(db, chatId, proposition) {
    const result = applyOperations(db, chatId, [{
        op: 'add_record',
        data: { recordType: 'event', proposition, truthStatus: 'confirmed', visibility: 'author_only' },
    }]);
    assert.equal(result[0].ok, true);
}

test('snapshot replay reconstructs a valid base and delta chain', () => {
    const db = createDatabase('chat-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'before checkpoint' });
    addRecord(db, 'chat-a', 'checkpoint record');
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'assistant', content: 'after checkpoint' });
    addRecord(db, 'chat-a', 'delta record');
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });

    const restored = replaySnapshotChain([delta, base]);
    assert.equal(restored.chatId, 'chat-a');
    assert.equal(restored.sequence, db.sequence);
    assert.equal(restored.ledger.length, 2);
    assert.deepEqual(Object.values(restored.records).map(x => x.proposition).sort(),
        ['checkpoint record', 'delta record']);
});

test('snapshot replay rejects a broken parent pointer', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'next' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: 'wrong-parent',
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    assert.throws(() => replaySnapshotChain([delta, base]), /parent pointer mismatch/);
});

test('snapshot replay rejects cross-session delta chains', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'next' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.chatId = 'chat-b';
    assert.throws(() => replaySnapshotChain([delta, base]), /chat identity mismatch/);
});

test('snapshot replay rejects append entries outside the parent sequence boundary', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'next' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.ledgerAppend[0].seq = base.sequence;
    assert.throws(() => replaySnapshotChain([delta, base]), /outside its sequence range/);
});

test('snapshot replay rejects a mismatched declared parent sequence', () => {
    const db = createDatabase('chat-a');
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'next' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.parentSequence = base.sequence + 1;
    assert.throws(() => replaySnapshotChain([delta, base]), /parent sequence mismatch/);
});

test('import validation accepts a valid database and a fork remains independently owned', () => {
    const source = createDatabase('source-chat');
    appendTurn(source, 'source-chat', { role: 'user', content: 'source turn' });
    addRecord(source, 'source-chat', 'source memory');
    assert.equal(validateDatabaseForImport(source), true);
    const child = forkSession(source, 'source-chat', 'destination-chat');
    assert.equal(child.chatId, 'destination-chat');
    assert.equal(child.parentSession.chatId, 'source-chat');
    assert.equal(validateDatabaseForImport(child), true);
});

test('import validation rejects branch cycles and records without source identity', () => {
    const cyclic = createDatabase('chat-a');
    cyclic.branches.main.parentId = 'child';
    cyclic.branches.child = { id: 'child', parentId: 'main', forkSequence: 0 };
    assert.throws(() => validateDatabaseForImport(cyclic), /循环/);

    const wrongOwner = createDatabase('chat-b');
    wrongOwner.records.bad = {
        recordId: 'bad', chatId: '', branchId: 'main', seq: 0,
        recordType: 'event', proposition: 'foreign record',
    };
    assert.throws(() => validateDatabaseForImport(wrongOwner), /身份或序列不匹配/);
});

test('snapshot storage lookup rejects a node stored under another snapshot ID', () => {
    assert.throws(
        () => assertSnapshotStorageIdentity({ snapshotId: 'actual' }, 'expected'),
        /ID 与存储键不匹配/,
    );
});

test('snapshot replay rejects duplicate operation sequence numbers', () => {
    const db = createDatabase('chat-a');
    appendTurn(db, 'chat-a', { role: 'user', content: 'first' });
    const base = makeBaseSnapshot(db, 'base-a');
    appendTurn(db, 'chat-a', { role: 'assistant', content: 'second' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-a',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.journalAppend.push({ seq: delta.ledgerAppend[0].seq, opId: 'duplicate', branchId: 'main', operation: {} });
    assert.throws(() => replaySnapshotChain([delta, base]), /duplicate operation sequences/);
});
