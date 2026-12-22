import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, applyOperations, forkBranch, retrieve } from '../memory-core.js';

function add(db, chatId, data) {
    const result = applyOperations(db, chatId, [{ op: 'add_record', data }]);
    assert.equal(result[0].ok, true);
    return result[0].recordId;
}

test('retrieval preserves keyword ranking and refreshes cached tokens after edits', () => {
    const db = createDatabase('retrieval-test');
    const first = add(db, 'retrieval-test', { recordType: 'event', proposition: '林月在旧城救了主角', visibility: 'reader_known' });
    const second = add(db, 'retrieval-test', { recordType: 'event', proposition: '顾客在市场买了苹果', visibility: 'reader_known' });
    assert.equal(retrieve(db, 'retrieval-test', '旧城救人')[0].recordId, first);
    db.records[second].proposition = '林月在旧城遇见顾客';
    const updated = retrieve(db, 'retrieval-test', '旧城遇见');
    assert.equal(updated[0].recordId, second);
});

test('bounded top-K retrieval preserves stable ordering for equal scores', () => {
    const db = createDatabase('stable-topk-test');
    const first = add(db, 'stable-topk-test', {
        recordType: 'event', proposition: '共同关键词 第一条记录', visibility: 'reader_known',
    });
    const second = add(db, 'stable-topk-test', {
        recordType: 'event', proposition: '共同关键词 第二条记录', visibility: 'reader_known',
    });
    db.records[first].createdAt = '2026-12-01T00:00:00.000Z';
    db.records[second].createdAt = '2026-12-01T00:00:00.000Z';

    const one = retrieve(db, 'stable-topk-test', '共同关键词', { topK: 1 });
    assert.deepEqual(one.map(record => record.recordId), [first]);
    const two = retrieve(db, 'stable-topk-test', '共同关键词', { topK: 2 });
    assert.deepEqual(two.map(record => record.recordId), [first, second]);
});

test('retrieval respects branch fork sequence and does not leak later parent records', () => {
    const db = createDatabase('branch-test');
    const beforeFork = add(db, 'branch-test', { recordType: 'event', proposition: '主线之前发生的旧城事件', visibility: 'reader_known' });
    forkBranch(db, 'branch-test', 'alternate');
    const branchOnly = add(db, 'branch-test', { recordType: 'event', proposition: '支线发生的月湖事件', visibility: 'reader_known' });
    db.activeBranchId = 'main';
    const mainResults = retrieve(db, 'branch-test', '', { branchId: 'main', topK: 20 });
    const ids = new Set(mainResults.map(x => x.recordId));
    assert.equal(ids.has(beforeFork), true);
    assert.equal(ids.has(branchOnly), false);
    const branchResults = retrieve(db, 'branch-test', '', { branchId: 'alternate', topK: 20 });
    assert.equal(branchResults.some(x => x.recordId === branchOnly), true);
});

test('retrieval continues to enforce character-scoped visibility', () => {
    const db = createDatabase('visibility-test');
    const scoped = add(db, 'visibility-test', { recordType: 'knowledge', proposition: '密信内容是北门今晚换防', visibility: 'character_scoped', subjectId: 'character-a' });
    const hidden = retrieve(db, 'visibility-test', '密信 北门', { audience: 'character', povCharacterId: 'character-b' });
    assert.equal(hidden.some(x => x.recordId === scoped), false);
    const visible = retrieve(db, 'visibility-test', '密信 北门', { audience: 'character', povCharacterId: 'character-a' });
    assert.equal(visible.some(x => x.recordId === scoped), true);
});

test('legacy records without seq use journal sequence for fork visibility', () => {
    const db = createDatabase('legacy-sequence-test');
    const beforeFork = add(db, 'legacy-sequence-test', {
        recordType: 'event', proposition: '分支创建前的旧城事件', visibility: 'reader_known',
    });
    delete db.records[beforeFork].seq;

    forkBranch(db, 'legacy-sequence-test', 'alternate');
    db.activeBranchId = 'main';
    const afterFork = add(db, 'legacy-sequence-test', {
        recordType: 'event', proposition: '分支创建后的新港事件', visibility: 'reader_known',
    });
    delete db.records[afterFork].seq;

    const branchResults = retrieve(db, 'legacy-sequence-test', '', {
        branchId: 'alternate', topK: 20,
    });
    const ids = new Set(branchResults.map(record => record.recordId));
    assert.equal(ids.has(beforeFork), true);
    assert.equal(ids.has(afterFork), false);
});


test('cached token frequencies preserve repeated-token weights and detect in-place tag edits', () => {
    const db = createDatabase('token-frequency-cache');
    const repeated = add(db, 'token-frequency-cache', {
        recordType: 'event', proposition: '火火火山', tags: ['旧城'], visibility: 'reader_known',
    });
    const single = add(db, 'token-frequency-cache', {
        recordType: 'event', proposition: '火火山', visibility: 'reader_known',
    });
    const ranked = retrieve(db, 'token-frequency-cache', '火火', { topK: 2 });
    assert.equal(ranked[0].recordId, repeated);
    assert.ok(ranked[0].retrievalScore > ranked[1].retrievalScore);

    assert.equal(retrieve(db, 'token-frequency-cache', '旧城')[0].recordId, repeated);
    db.records[repeated].tags.push('新港');
    assert.equal(retrieve(db, 'token-frequency-cache', '新港')[0].recordId, repeated);
});
