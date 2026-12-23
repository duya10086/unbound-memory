import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, applyOperations, applyOperationsAtomic, forkBranch, retrieve } from '../memory-core.js';

const record = proposition => ({
    recordType: 'event',
    proposition,
    truthStatus: 'confirmed',
    visibility: 'reader_known',
});

test('atomic operation batch commits every operation when all validate', () => {
    const db = createDatabase('chat-a');
    const results = applyOperationsAtomic(db, 'chat-a', [
        { op: 'add_record', data: record('事件甲') },
        { op: 'add_record', data: record('事件乙') },
    ]);
    assert.equal(results.length, 2);
    assert.ok(results.every(item => item.ok));
    assert.equal(Object.keys(db.records).length, 2);
    assert.equal(db.journal.length, 2);
});

test('atomic operation batch leaves the database unchanged when one operation fails', () => {
    const db = createDatabase('chat-a');
    const before = structuredClone(db);
    const results = applyOperationsAtomic(db, 'chat-a', [
        { op: 'add_record', data: record('这条不能单独提交') },
        { op: 'add_record', data: { ...record('无效记录'), recordType: 'not-a-record-type' } },
    ]);
    assert.ok(results.some(item => !item.ok));
    assert.equal(db.sequence, before.sequence);
    assert.deepEqual(db.journal, before.journal);
    assert.deepEqual(db.records, before.records);
});

test('a retraction made on a child branch does not hide the parent branch record', () => {
    const db = createDatabase('chat-a');
    const created = applyOperations(db, 'chat-a', [{ op: 'add_record', data: record('主线事实') }]);
    assert.equal(created[0].ok, true);
    const recordId = created[0].recordId;

    forkBranch(db, 'chat-a', 'child', '子分支');
    const retracted = applyOperations(db, 'chat-a', [{ op: 'retract_record', recordId }]);
    assert.equal(retracted[0].ok, true);

    assert.ok(!retrieve(db, 'chat-a', '', { branchId: 'child' }).some(item => item.recordId === recordId));
    assert.ok(retrieve(db, 'chat-a', '', { branchId: 'main' }).some(item => item.recordId === recordId));
});
