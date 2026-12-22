import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, appendTurn, applyOperations, forkSession, validateDatabaseForImport, getBranchVisibleRecords } from '../memory-core.js';
import { projectCharacterRelations } from '../modules/character-context.js';
import { assertSnapshotStorageIdentity, makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from '../snapshot-chain.js';


test('base snapshot clones caller data by default but can reuse an already detached save snapshot', () => {
    const db = createDatabase('base-snapshot-ownership');
    appendTurn(db, db.chatId, { role: 'user', content: 'original' });

    const owned = makeBaseSnapshot(db, 'base-owned');
    assert.notEqual(owned.database, db);
    db.ledger[0].content = 'mutated after snapshot';
    assert.equal(owned.database.ledger[0].content, 'original');

    const detached = structuredClone(db);
    const reused = makeBaseSnapshot(detached, 'base-detached', undefined, { databaseIsDetached: true });
    assert.equal(reused.database, detached);
    detached.ledger[0].content = 'mutated detached input';
    assert.equal(reused.database.ledger[0].content, 'mutated detached input');
});

function addRecord(db, chatId, proposition) {
    const result = applyOperations(db, chatId, [{
        op: 'add_record',
        data: { recordType: 'event', proposition, truthStatus: 'confirmed', visibility: 'author_only' },
    }]);
    assert.equal(result[0].ok, true);
}

test('delta snapshot uses cached monotonic sequence indexes for appended ledger and journal tails', () => {
    const db = createDatabase('delta-sequence-index');
    for (let index = 0; index < 80; index++) {
        appendTurn(db, db.chatId, { role: 'user', content: `turn ${index}` });
    }
    addRecord(db, db.chatId, 'base record');

    let ledgerReads = 0;
    let journalReads = 0;
    const ledgerProxy = new Proxy(db.ledger, {
        get(target, property, receiver) {
            if (typeof property === 'string' && /^\\d+$/.test(property)) ledgerReads++;
            return Reflect.get(target, property, receiver);
        },
    });
    const journalProxy = new Proxy(db.journal, {
        get(target, property, receiver) {
            if (typeof property === 'string' && /^\\d+$/.test(property)) journalReads++;
            return Reflect.get(target, property, receiver);
        },
    });
    const makeSourceIndex = () => ({
        ledger: ledgerProxy, ledgerLength: db.ledger.length,
        journal: journalProxy, journalLength: db.journal.length,
    });

    // First use validates the append-only sequence ordering once.
    let snapshot = structuredClone(db);
    makeDeltaSnapshot(snapshot, {
        snapshotId: 'delta-sequence-warm', parentSnapshotId: 'base',
        parentSequence: db.sequence, parentDepth: 0,
    }, makeSourceIndex());

    appendTurn(db, db.chatId, { role: 'assistant', content: 'new turn' });
    applyOperations(db, db.chatId, [{
        op: 'add_record',
        data: { recordType: 'event', proposition: 'new journal record', visibility: 'author_only' },
    }]);
    ledgerReads = 0;
    journalReads = 0;
    snapshot = structuredClone(db);
    const delta = makeDeltaSnapshot(snapshot, {
        snapshotId: 'delta-sequence-next', parentSnapshotId: 'base',
        parentSequence: db.sequence - 2, parentDepth: 0,
    }, makeSourceIndex());

    assert.equal(delta.ledgerAppend.length, 1);
    assert.equal(delta.journalAppend.length, 1);
    assert.equal(delta.recordsUpsert.length, 1);
    assert.ok(ledgerReads < 12, `expected logarithmic ledger reads, got ${ledgerReads}`);
    assert.ok(journalReads < 12, `expected logarithmic journal reads, got ${journalReads}`);
});

test('delta snapshot falls back after a cached sequence array is truncated', () => {
    const db = createDatabase('delta-truncated-sequence');
    appendTurn(db, db.chatId, { role: 'user', content: 'first' });
    appendTurn(db, db.chatId, { role: 'assistant', content: 'second' });
    appendTurn(db, db.chatId, { role: 'user', content: 'third' });
    const proxy = new Proxy(db.ledger, {});
    const source = () => ({
        ledger: proxy, ledgerLength: db.ledger.length,
        journal: db.journal, journalLength: db.journal.length,
    });
    makeDeltaSnapshot(structuredClone(db), {
        snapshotId: 'delta-truncate-warm', parentSnapshotId: 'base',
        parentSequence: 0, parentDepth: 0,
    }, source());

    db.ledger.length = 2;
    const snapshot = structuredClone(db);
    const delta = makeDeltaSnapshot(snapshot, {
        snapshotId: 'delta-truncate-fallback', parentSnapshotId: 'base',
        parentSequence: 1, parentDepth: 0,
    }, source());
    assert.deepEqual(delta.ledgerAppend.map(entry => entry.content), ['second']);
});

test('delta snapshot falls back to filtering when a sequence array is not monotonic', () => {
    const db = createDatabase('delta-unsorted-sequence');
    appendTurn(db, db.chatId, { role: 'user', content: 'first' });
    appendTurn(db, db.chatId, { role: 'assistant', content: 'second' });
    const base = makeBaseSnapshot(db, 'delta-unsorted-base');
    db.ledger.reverse();
    appendTurn(db, db.chatId, { role: 'user', content: 'third' });
    const snapshot = structuredClone(db);
    const delta = makeDeltaSnapshot(snapshot, {
        snapshotId: 'delta-unsorted', parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence, parentDepth: 0,
    }, {
        ledger: db.ledger, ledgerLength: db.ledger.length,
        journal: db.journal, journalLength: db.journal.length,
    });
    assert.equal(delta.ledgerAppend.length, 1);
    assert.equal(delta.ledgerAppend[0].content, 'third');
});

test('delta snapshot selects newly written records through journal record IDs without scanning all records', () => {
    const db = createDatabase('delta-record-index');
    addRecord(db, db.chatId, 'base record');
    const base = makeBaseSnapshot(db, 'delta-record-base');

    const first = applyOperations(db, db.chatId, [{
        op: 'add_record',
        data: { recordType: 'event', proposition: 'new event', truthStatus: 'confirmed', visibility: 'author_only' },
    }])[0];
    const revised = applyOperations(db, db.chatId, [{
        op: 'supersede_record',
        data: {
            recordType: 'event', proposition: 'revised event', truthStatus: 'confirmed',
            visibility: 'author_only', supersedes: first.recordId,
        },
    }])[0];
    const retracted = applyOperations(db, db.chatId, [{
        op: 'retract_record', recordId: revised.recordId,
    }])[0];
    const archived = applyOperations(db, db.chatId, [{
        op: 'append_archive', data: { proposition: 'archive fragment' },
    }])[0];
    assert.equal(retracted.ok, true);
    assert.equal(archived.ok, true);

    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(target) {
            enumerations++;
            return Reflect.ownKeys(target);
        },
    });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-record-index', parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence, parentDepth: 0,
    });
    assert.equal(enumerations, 0);
    assert.deepEqual(
        delta.recordsUpsert.map(record => record.proposition).sort(),
        ['archive fragment', 'new event', 'revised event', '撤销：revised event'].sort(),
    );
});

test('legacy retraction journal entries fall back to the complete record scan', () => {
    const db = createDatabase('delta-legacy-retract');
    addRecord(db, db.chatId, 'base record');
    const base = makeBaseSnapshot(db, 'delta-legacy-base');
    const target = Object.values(db.records)[0];
    const result = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: target.recordId }]);
    assert.equal(result[0].ok, true);
    delete db.journal.at(-1).operation.tombstoneRecordId;

    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(targetObject) {
            enumerations++;
            return Reflect.ownKeys(targetObject);
        },
    });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-legacy-retract', parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence, parentDepth: 0,
    });
    assert.equal(enumerations, 1);
    assert.equal(delta.recordsUpsert.length, 1);
    assert.equal(delta.recordsUpsert[0].retracted, true);
});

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

test('a forked session retains parent provenance without absorbing later parent writes', () => {
    const source = createDatabase('source-chat');
    const sourceEvent = applyOperations(source, 'source-chat', [{
        op: 'add_record',
        data: { recordType: 'event', proposition: '苏在北门救了林', truthStatus: 'confirmed', visibility: 'reader_known' },
    }])[0];
    assert.equal(sourceEvent.ok, true);

    const child = forkSession(source, 'source-chat', 'child-chat');
    addRecord(source, 'source-chat', 'only written after the fork');
    const childRelation = applyOperations(child, 'child-chat', [{
        op: 'add_record',
        data: {
            recordType: 'relation', subjectId: '林', objectId: '苏',
            proposition: '林因此对苏心存感激，但仍有戒心',
            truthStatus: 'confirmed', visibility: 'author_only',
            sourceRefs: [{ recordId: sourceEvent.recordId, role: 'evidence' }],
        },
    }])[0];
    assert.equal(childRelation.ok, true);

    const base = makeBaseSnapshot(child, 'child-base');
    appendTurn(child, 'child-chat', { role: 'assistant', content: 'child session continues' });
    addRecord(child, 'child-chat', 'child-only later memory');
    const delta = makeDeltaSnapshot(child, {
        snapshotId: 'child-delta',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    const restored = replaySnapshotChain([delta, base]);
    const visible = getBranchVisibleRecords(restored, 'child-chat');
    const relationRecord = visible.find(record => record.recordId === childRelation.recordId);
    const historicalSource = visible.find(record => record.recordId === sourceEvent.recordId);

    assert.ok(relationRecord);
    assert.equal(relationRecord.chatId, 'child-chat');
    assert.ok(historicalSource);
    assert.equal(historicalSource.chatId, 'source-chat');
    assert.equal(visible.some(record => record.proposition === 'only written after the fork'), false);

    const projected = projectCharacterRelations(visible);
    assert.equal(projected[0].evidence[0].resolved, true);
    assert.equal(projected[0].evidence[0].proposition, '苏在北门救了林');
});

test('import validation rejects pending reviews with missing branch lineage or impossible sequence bounds', () => {
    const wrongBranch = createDatabase('pending-wrong-branch');
    appendTurn(wrongBranch, 'pending-wrong-branch', { role: 'user', content: 'turn' });
    wrongBranch.pending.push({
        pendingId: 'source-change-1', branchId: 'deleted-branch',
        invalidatesSources: true, invalidationSequence: 1, status: 'needs_review',
    });
    assert.throws(() => validateDatabaseForImport(wrongBranch), /不存在的分支/);

    const wrongSequence = createDatabase('pending-wrong-sequence');
    appendTurn(wrongSequence, 'pending-wrong-sequence', { role: 'user', content: 'turn' });
    wrongSequence.pending.push({
        pendingId: 'source-change-2', branchId: 'main',
        invalidatesSources: true, invalidationSequence: wrongSequence.sequence + 1, status: 'needs_review',
    });
    assert.throws(() => validateDatabaseForImport(wrongSequence), /序列边界无效/);
});

test('import validation rejects duplicate pending IDs but preserves legacy pending without branch metadata', () => {
    const duplicate = createDatabase('pending-duplicate');
    duplicate.pending.push({ pendingId: 'same-id', reason: 'first' }, { pendingId: 'same-id', reason: 'second' });
    assert.throws(() => validateDatabaseForImport(duplicate), /重复或无效/);

    const legacy = createDatabase('pending-legacy');
    legacy.pending.push({ reason: 'legacy review item', status: 'needs_review' });
    assert.equal(validateDatabaseForImport(legacy), true);
});


test('snapshot replay rejects base ledger and journal entries beyond the base sequence', () => {
    const db = createDatabase('base-sequence-bound');
    appendTurn(db, db.chatId, { role: 'user', content: 'valid turn' });
    const base = makeBaseSnapshot(db, 'base-bound');
    base.database.ledger[0].seq = base.sequence + 1;
    assert.throws(() => replaySnapshotChain([base]), /outside its sequence range/);
});

test('snapshot replay validates base record ownership and branch identity', () => {
    const db = createDatabase('base-record-identity');
    addRecord(db, db.chatId, 'valid record');
    const base = makeBaseSnapshot(db, 'base-record');
    const record = Object.values(base.database.records)[0];
    record.branchId = 'missing-branch';
    assert.throws(() => replaySnapshotChain([base]), /身份或序列不匹配/);
});

test('snapshot replay rejects duplicate record IDs inside one delta', () => {
    const db = createDatabase('delta-record-duplicates');
    addRecord(db, db.chatId, 'base record');
    const base = makeBaseSnapshot(db, 'base-duplicate-records');
    addRecord(db, db.chatId, 'new record');
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-duplicate-records',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.recordsUpsert.push(structuredClone(delta.recordsUpsert[0]));
    assert.throws(() => replaySnapshotChain([delta, base]), /duplicate record IDs/);
});

test('snapshot replay rejects malformed delta append containers before applying them', () => {
    const db = createDatabase('delta-invalid-containers');
    const base = makeBaseSnapshot(db, 'base-invalid-containers');
    appendTurn(db, db.chatId, { role: 'user', content: 'next' });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-invalid-containers',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    delta.ledgerAppend = {};
    assert.throws(() => replaySnapshotChain([delta, base]), /append structures are invalid/);
});


test('snapshot replay rejects non-monotonic base and delta ledger order', () => {
    const baseDb = createDatabase('base-order');
    appendTurn(baseDb, baseDb.chatId, { role: 'user', content: 'first' });
    appendTurn(baseDb, baseDb.chatId, { role: 'assistant', content: 'second' });
    const base = makeBaseSnapshot(baseDb, 'base-order');
    base.database.ledger.reverse();
    assert.throws(() => replaySnapshotChain([base]), /sequence order is not strictly increasing/);

    const deltaDb = createDatabase('delta-order');
    const deltaBase = makeBaseSnapshot(deltaDb, 'delta-order-base');
    appendTurn(deltaDb, deltaDb.chatId, { role: 'user', content: 'first' });
    appendTurn(deltaDb, deltaDb.chatId, { role: 'assistant', content: 'second' });
    const delta = makeDeltaSnapshot(deltaDb, {
        snapshotId: 'delta-order-node',
        parentSnapshotId: deltaBase.snapshotId,
        parentSequence: deltaBase.sequence,
        parentDepth: 0,
    });
    delta.ledgerAppend.reverse();
    assert.throws(() => replaySnapshotChain([delta, deltaBase]), /sequence order is not strictly increasing/);
});

test('snapshot replay rejects a record ID reused by a later delta node', () => {
    const db = createDatabase('record-id-chain-collision');
    addRecord(db, db.chatId, 'original record');
    const originalId = Object.values(db.records).find(record => record.proposition === 'original record').recordId;
    const base = makeBaseSnapshot(db, 'record-id-base');
    addRecord(db, db.chatId, 'new record');
    const newId = Object.values(db.records).find(record => record.proposition === 'new record').recordId;
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'record-id-delta',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        parentDepth: 0,
    });
    assert.equal(delta.recordsUpsert[0].recordId, newId);
    delta.recordsUpsert[0].recordId = originalId;
    assert.throws(() => replaySnapshotChain([delta, base]), /duplicate record IDs/);
});


test('import validation handles deep branch ancestry with an iterative linear walk', () => {
    const db = createDatabase('deep-branch-import-validation');
    let parentId = 'main';
    for (let index = 1; index <= 1500; index++) {
        const branchId = `deep-import-${index}`;
        db.branches[branchId] = {
            id: branchId,
            parentId,
            forkSequence: 0,
            createdAt: '2026-12-23T00:00:00.000Z',
            label: branchId,
        };
        parentId = branchId;
    }
    db.activeBranchId = parentId;
    assert.equal(validateDatabaseForImport(db), true);
});


test('delta snapshots clone metadata subtrees by default and reuse detached save snapshots', () => {
    const db = createDatabase('delta-snapshot-ownership');
    db.parentSession = { chatId: 'parent-chat', label: 'source' };
    db.pending.push({ pendingId: 'pending-a', reason: 'needs review', detail: { source: 'message' } });
    const base = makeBaseSnapshot(db, 'delta-owner-base');
    appendTurn(db, db.chatId, { role: 'user', content: 'next turn' });

    const owned = makeDeltaSnapshot(db, {
        snapshotId: 'delta-owned',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
    });
    assert.notEqual(owned.branches, db.branches);
    assert.notEqual(owned.pending, db.pending);
    assert.notEqual(owned.parentSession, db.parentSession);
    db.pending[0].detail.source = 'mutated';
    assert.equal(owned.pending[0].detail.source, 'message');

    const detached = structuredClone(db);
    const reused = makeDeltaSnapshot(detached, {
        snapshotId: 'delta-detached',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        snapshotDataIsDetached: true,
    });
    assert.equal(reused.branches, detached.branches);
    assert.equal(reused.pending, detached.pending);
    assert.equal(reused.parentSession, detached.parentSession);
});

test('delta snapshots omit unchanged branch and pending projections while replay inherits them', () => {
    const db = createDatabase('delta-projection-omission');
    db.pending.push({ pendingId: 'pending-before', branchId: 'main', status: 'needs_review' });
    const base = makeBaseSnapshot(db, 'projection-base');
    appendTurn(db, db.chatId, { role: 'user', content: 'one more turn' });

    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'projection-delta',
        parentSnapshotId: base.snapshotId,
        parentSequence: base.sequence,
        includeBranches: false,
        includePending: false,
    });
    assert.equal(Object.hasOwn(delta, 'branches'), false);
    assert.equal(Object.hasOwn(delta, 'pending'), false);

    const restored = replaySnapshotChain([delta, base]);
    assert.deepEqual(restored.branches, db.branches);
    assert.deepEqual(restored.pending, db.pending);
    assert.equal(restored.activeBranchId, db.activeBranchId);
});
