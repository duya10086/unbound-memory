import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, applyOperations, forkBranch, retrieve, getLiveState } from '../memory-core.js';

function addRecord(db, chatId, data) {
    const [result] = applyOperations(db, chatId, [{ op: 'add_record', data }]);
    assert.equal(result.ok, true);
    return result.recordId;
}

function supersedeRecord(db, chatId, supersedes, data, context = {}) {
    const [result] = applyOperations(db, chatId, [{ op: 'supersede_record', data: { ...data, supersedes } }], context);
    assert.equal(result.ok, true);
    return result.recordId;
}

function retractRecord(db, chatId, recordId, context = {}) {
    const [result] = applyOperations(db, chatId, [{ op: 'retract_record', recordId }], context);
    assert.equal(result.ok, true);
}

test('retracting the latest logical record does not resurrect an older version', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'old secret version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: 'latest secret version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    retractRecord(db, 'chat-1', latestId);
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'author', topK: 20 }), []);
});

test('retracting an older superseded version does not hide the newer version', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'old secret version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: 'latest secret version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    retractRecord(db, 'chat-1', oldId);
    const results = retrieve(db, 'chat-1', 'secret', { audience: 'author', topK: 20 });
    assert.deepEqual(results.map(record => record.recordId), [latestId]);
});

test('a latest system-only version masks the older reader-visible version', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'public secret',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: 'internal correction',
        truthStatus: 'confirmed', visibility: 'system_only',
    });
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'author', topK: 20 }), []);
});

test('a latest author-only version masks older reader-visible content for non-author audiences', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'public secret',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: 'private correction',
        truthStatus: 'confirmed', visibility: 'author_only',
    });
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'reader', topK: 20 }), []);
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'author', topK: 20 }).map(record => record.recordId), [latestId]);
});

test('a latest character-scoped version masks older reader-visible content for other POVs', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'public secret',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: '林独自知道的秘密',
        truthStatus: 'confirmed', visibility: 'character_scoped', subjectId: '林',
    });
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'character', povCharacterId: '苏', topK: 20 }), []);
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { audience: 'character', povCharacterId: '林', topK: 20 }).map(record => record.recordId), [latestId]);
});

test('a child-branch retraction does not retract the parent branch record', () => {
    const db = createDatabase('chat-1');
    const eventId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'event-x', proposition: 'branch secret',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    forkBranch(db, 'chat-1', 'child');
    retractRecord(db, 'chat-1', eventId, { branchId: 'child' });
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { branchId: 'main', audience: 'author', topK: 20 }).map(record => record.recordId), [eventId]);
    assert.deepEqual(retrieve(db, 'chat-1', 'secret', { branchId: 'child', audience: 'author', topK: 20 }), []);
});

test('state index does not resurrect a previous state after the latest state is retracted', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'state', logicalId: 'state-x', proposition: '旧状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '信任',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'state', proposition: '新状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '戒备',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    retractRecord(db, 'chat-1', latestId);
    assert.deepEqual(getLiveState(db, 'chat-1'), []);
});

test('a child-branch state retraction remains isolated from the parent state index', () => {
    const db = createDatabase('chat-1');
    const stateId = addRecord(db, 'chat-1', {
        recordType: 'state', logicalId: 'state-x', proposition: '状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '信任',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    forkBranch(db, 'chat-1', 'child');
    retractRecord(db, 'chat-1', stateId, { branchId: 'child' });
    assert.equal(getLiveState(db, 'chat-1', 'main').length, 1);
    assert.equal(getLiveState(db, 'chat-1', 'child').length, 0);
});

test('superseding a legacy record without logicalId preserves its logical identity', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'event', logicalId: 'legacy-logical', proposition: 'legacy version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    delete db.records[oldId].logicalId;
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'event', proposition: 'corrected legacy version',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    assert.equal(db.records[latestId].logicalId, oldId);
    assert.deepEqual(retrieve(db, 'chat-1', 'legacy', { audience: 'author', topK: 20 }).map(record => record.recordId), [latestId]);
});

test('non-state operations do not rebuild the live state index', () => {
    const db = createDatabase('chat-1');
    addRecord(db, 'chat-1', {
        recordType: 'state', logicalId: 'state-x', proposition: '角色状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '信任',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    const cachedIndex = db.stateIndex;
    const cachedBranch = db.stateIndexBranchId;

    addRecord(db, 'chat-1', {
        recordType: 'event', proposition: '一件新事件',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });

    assert.equal(db.stateIndex, cachedIndex);
    assert.equal(db.stateIndexBranchId, cachedBranch);
    assert.equal(getLiveState(db, 'chat-1').length, 1);
});

test('state supersession and retraction still rebuild the live state index', () => {
    const db = createDatabase('chat-1');
    const oldId = addRecord(db, 'chat-1', {
        recordType: 'state', logicalId: 'state-x', proposition: '旧状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '信任',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    const oldIndex = db.stateIndex;
    const latestId = supersedeRecord(db, 'chat-1', oldId, {
        recordType: 'state', proposition: '新状态',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '戒备',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    assert.notEqual(db.stateIndex, oldIndex);
    assert.equal(getLiveState(db, 'chat-1')[0].stateValue, '戒备');

    const latestIndex = db.stateIndex;
    retractRecord(db, 'chat-1', latestId);
    assert.notEqual(db.stateIndex, latestIndex);
    assert.deepEqual(getLiveState(db, 'chat-1'), []);
});

test('a state superseded by a different record type is removed from the live state index', () => {
    const db = createDatabase('chat-1');
    const stateId = addRecord(db, 'chat-1', {
        recordType: 'state', logicalId: 'shared-logical', proposition: '林对苏保持信任',
        stateLayer: 'adaptive', stateKey: '态度', stateValue: '信任',
        truthStatus: 'confirmed', visibility: 'author_only', subjectId: '林',
    });
    supersedeRecord(db, 'chat-1', stateId, {
        recordType: 'event', proposition: '林与苏公开决裂',
        truthStatus: 'confirmed', visibility: 'author_only',
    });
    assert.deepEqual(getLiveState(db, 'chat-1'), []);
});
