import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrphanKey, getFailedOrphanOperations, prepareOrphanOperations } from '../modules/orphan-recovery.js';

test('orphan operations receive stable IDs across retries', () => {
    const source = [{ op: 'add_record', data: { recordType: 'event', proposition: '事件' } }];
    const first = prepareOrphanOperations('orphan-key', source);
    const retry = prepareOrphanOperations('orphan-key', source);
    assert.equal(first[0].opId, 'orphan:orphan-key:0');
    assert.equal(retry[0].opId, first[0].opId);
    assert.equal(source[0].opId, undefined);
});

test('only failed orphan operations remain eligible for retry', () => {
    const operations = prepareOrphanOperations('orphan-key', [
        { op: 'add_record', data: { recordType: 'event', proposition: '已成功' } },
        { op: 'add_record', data: { recordType: 'event', proposition: '失败待重试' } },
        { op: 'add_record', data: { recordType: 'event', proposition: '结果缺失也应保留' } },
    ]);
    const failed = getFailedOrphanOperations(operations, [
        { ok: true, recordId: 'saved' },
        { ok: false, error: 'validation failed' },
    ]);
    assert.deepEqual(failed.map(item => item.data.proposition), ['失败待重试', '结果缺失也应保留']);
    assert.equal(failed[0].opId, operations[1].opId);
});

test('orphan recovery helper rejects invalid inputs', () => {
    assert.throws(() => prepareOrphanOperations('', []), /orphan key/);
    assert.throws(() => getFailedOrphanOperations([], null), /arrays/);
});

test('orphan storage keys are stable for repeated captures and distinct for changed payloads', () => {
    const base = { chatKey: 'chat-hash', messageIndex: 12, swipeId: 1, payloadHash: 'payload-a' };
    assert.equal(createOrphanKey(base), createOrphanKey({ ...base }));
    assert.notEqual(createOrphanKey(base), createOrphanKey({ ...base, payloadHash: 'payload-b' }));
    assert.notEqual(createOrphanKey(base), createOrphanKey({ ...base, swipeId: 0 }));
    assert.throws(() => createOrphanKey({ ...base, messageIndex: -1 }), /message index/);
});
