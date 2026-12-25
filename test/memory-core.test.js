import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createDatabase,
    appendTurn,
    applyOperations,
    retrieve,
    forkBranch,
    rollbackTo,
    forkSession,
    getLiveState,
} from '../memory-core.js';
import { makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from '../snapshot-chain.js';
import { isRecordSourceCurrent, filterRecordsAfterDirtyIndex } from '../source-lifecycle.js';

function add(db, chatId, data, context = {}) {
    const result = applyOperations(db, chatId, [{ op: 'add_record', data }], context);
    assert.equal(result.length, 1);
    assert.equal(result[0].ok, true, result[0].error);
    return db.records[result[0].recordId];
}

test('database and turn ledger are isolated by stable chat ID', () => {
    const db = createDatabase('chat-a');
    appendTurn(db, 'chat-a', { role: 'user', messageIndex: 0, contentHash: 'hash-a' });
    assert.equal(db.ledger.length, 1);
    assert.equal(db.sequence, 1);
    assert.throws(() => appendTurn(db, 'chat-b', { role: 'user' }), /会话隔离/);
});

test('record validation rejects character-scoped knowledge without a subject', () => {
    const db = createDatabase('chat-a');
    const results = applyOperations(db, 'chat-a', [{
        op: 'add_record',
        data: {
            recordType: 'knowledge',
            proposition: '某人知道密道入口',
            truthStatus: 'confirmed',
            visibility: 'character_scoped',
        },
    }]);
    assert.equal(results[0].ok, false);
    assert.equal(Object.keys(db.records).length, 0);
});

test('retrieval filters author-only and character-scoped records for character audiences', () => {
    const db = createDatabase('chat-a');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '城门昨夜关闭', truthStatus: 'confirmed',
        visibility: 'reader_known', tags: ['城门'],
    });
    add(db, 'chat-a', {
        recordType: 'knowledge', proposition: '林知道密道入口', truthStatus: 'confirmed',
        visibility: 'character_scoped', subjectId: '林', tags: ['密道'],
    });
    add(db, 'chat-a', {
        recordType: 'clue', proposition: '作者知道幕后安排', truthStatus: 'confirmed',
        visibility: 'author_only', tags: ['幕后'],
    });

    const forLin = retrieve(db, 'chat-a', '', { audience: 'character', povCharacterId: '林' });
    const forChen = retrieve(db, 'chat-a', '', { audience: 'character', povCharacterId: '陈' });
    const forAuthor = retrieve(db, 'chat-a', '', { audience: 'author' });

    assert.ok(forLin.some(item => item.proposition === '林知道密道入口'));
    assert.ok(!forChen.some(item => item.proposition === '林知道密道入口'));
    assert.ok(!forLin.some(item => item.proposition === '作者知道幕后安排'));
    assert.ok(forAuthor.some(item => item.proposition === '作者知道幕后安排'));
});

test('branch retrieval inherits only records visible at its fork sequence', () => {
    const db = createDatabase('chat-a');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '主线既有事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    forkBranch(db, 'chat-a', 'branch-b', '支线');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '支线新增事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    }, { branchId: 'branch-b' });

    const main = retrieve(db, 'chat-a', '', { branchId: 'main' });
    const branch = retrieve(db, 'chat-a', '', { branchId: 'branch-b' });
    assert.ok(main.some(item => item.proposition === '主线既有事件'));
    assert.ok(!main.some(item => item.proposition === '支线新增事件'));
    assert.ok(branch.some(item => item.proposition === '主线既有事件'));
    assert.ok(branch.some(item => item.proposition === '支线新增事件'));
});

test('supersede keeps a logical record lineage and retrieval selects the newer version', () => {
    const db = createDatabase('chat-a');
    const original = add(db, 'chat-a', {
        recordType: 'state', logicalId: 'door-state', proposition: '门是开着的',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const result = applyOperations(db, 'chat-a', [{
        op: 'supersede_record',
        data: {
            supersedes: original.recordId,
            recordType: 'state',
            proposition: '门已经锁上',
            truthStatus: 'confirmed',
            visibility: 'reader_known',
        },
    }]);
    assert.equal(result[0].ok, true);
    const records = retrieve(db, 'chat-a', '', { audience: 'author' });
    assert.equal(records.filter(item => item.logicalId === 'door-state').length, 1);
    assert.equal(records.find(item => item.logicalId === 'door-state').proposition, '门已经锁上');
});

test('retraction hides the target record in the active branch', () => {
    const db = createDatabase('chat-a');
    const record = add(db, 'chat-a', {
        recordType: 'event', proposition: '错误事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const result = applyOperations(db, 'chat-a', [{ op: 'retract_record', recordId: record.recordId }]);
    assert.equal(result[0].ok, true);
    assert.ok(!retrieve(db, 'chat-a', '', { audience: 'author' }).some(item => item.recordId === record.recordId));
});

test('a retraction from an obsolete swipe cannot hide current records or live state', () => {
    const db = createDatabase('chat-a');
    const state = add(db, 'chat-a', {
        recordType: 'state',
        logicalId: 'door-state',
        proposition: '门仍然开着',
        truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const result = applyOperations(db, 'chat-a', [{
        op: 'retract_record',
        recordId: state.recordId,
    }], {
        source: { chatId: 'chat-a', messageIndex: 5, swipeId: 0, contentHash: 'old-swipe-hash' },
    });
    assert.equal(result[0].ok, true);
    // Simulate an older tombstone that predates sourceRefs on retract operations.
    const tombstone = Object.values(db.records).find(record => record.retracted && record.retracts === state.recordId);
    tombstone.sourceRefs = [];

    const chat = [...Array.from({ length: 5 }, () => ({ mes: 'prior' })), { mes: 'selected', swipe_id: 1 }];
    const isCurrent = record => isRecordSourceCurrent(record, chat, 'chat-a', db);
    const retrieved = retrieve(db, 'chat-a', '', { audience: 'author', isSourceValid: isCurrent });
    assert.ok(retrieved.some(record => record.recordId === state.recordId));
    const liveState = getLiveState(db, 'chat-a', db.activeBranchId, { isSourceValid: isCurrent });
    assert.ok(liveState.some(record => record.recordId === state.recordId));

    const oldSwipeView = retrieve(db, 'chat-a', '', {
        audience: 'author',
        isSourceValid: record => isRecordSourceCurrent(record, [...Array.from({ length: 5 }, () => ({ mes: 'prior' })), { mes: 'old', swipe_id: 0 }], 'chat-a', db),
    });
    assert.ok(!oldSwipeView.some(record => record.recordId === state.recordId));
});


test('a dirty retraction source cannot hide a still-valid earlier state record', () => {
    const db = createDatabase('chat-a');
    const state = add(db, 'chat-a', {
        recordType: 'state',
        logicalId: 'door-state',
        proposition: '门仍然开着',
        truthStatus: 'confirmed',
        visibility: 'reader_known',
    }, {
        source: { chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'state-hash' },
    });
    const result = applyOperations(db, 'chat-a', [{
        op: 'retract_record',
        recordId: state.recordId,
    }], {
        source: { chatId: 'chat-a', messageIndex: 3, swipeId: 0, contentHash: 'retract-hash' },
    });
    assert.equal(result[0].ok, true);
    const chat = Array.from({ length: 4 }, (_, index) => ({ mes: 'message ' + index, swipe_id: 0 }));
    const isValid = record =>
        isRecordSourceCurrent(record, chat, 'chat-a', db)
        && filterRecordsAfterDirtyIndex([record], 3).length > 0;

    const retrieved = retrieve(db, 'chat-a', '', { audience: 'author', isSourceValid: isValid });
    assert.ok(retrieved.some(record => record.recordId === state.recordId));
    const live = getLiveState(db, 'chat-a', db.activeBranchId, { isSourceValid: isValid });
    assert.ok(live.some(record => record.recordId === state.recordId));
});

test('rollback creates a new branch without deleting the previous timeline', () => {
    const db = createDatabase('chat-a');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '早期事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const beforeLaterEvent = db.sequence;
    add(db, 'chat-a', {
        recordType: 'event', proposition: '后续事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const oldBranch = db.activeBranchId;
    const rolled = rollbackTo(db, 'chat-a', beforeLaterEvent);
    assert.notEqual(rolled.id, oldBranch);
    const visible = retrieve(db, 'chat-a', '', { branchId: rolled.id });
    assert.ok(visible.some(item => item.proposition === '早期事件'));
    assert.ok(!visible.some(item => item.proposition === '后续事件'));
    assert.ok(retrieve(db, 'chat-a', '', { branchId: oldBranch }).some(item => item.proposition === '后续事件'));
});

test('forked sessions have independent chat identity and copied content', () => {
    const source = createDatabase('source-chat');
    add(source, 'source-chat', {
        recordType: 'event', proposition: '继承的事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const child = forkSession(source, 'source-chat', 'child-chat');
    assert.equal(child.chatId, 'child-chat');
    assert.equal(source.chatId, 'source-chat');
    assert.ok(retrieve(child, 'child-chat', '', { audience: 'author' }).some(item => item.proposition === '继承的事件'));
    assert.throws(() => retrieve(child, 'source-chat', ''), /会话隔离/);
});

test('state index returns the latest visible state record', () => {
    const db = createDatabase('chat-a');
    add(db, 'chat-a', {
        recordType: 'state', logicalId: 'health', proposition: '状态：受伤',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    add(db, 'chat-a', {
        recordType: 'state', logicalId: 'health', proposition: '状态：恢复',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const states = getLiveState(db, 'chat-a');
    assert.equal(states.length, 1);
    assert.equal(states[0].proposition, '状态：恢复');
});

test('base and delta snapshots replay to an equivalent logical database', () => {
    const db = createDatabase('chat-a');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '快照前事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const base = makeBaseSnapshot(db, 'base-1');
    appendTurn(db, 'chat-a', { role: 'assistant', messageIndex: 1, swipeId: 0, contentHash: 'h1' });
    add(db, 'chat-a', {
        recordType: 'event', proposition: '快照后事件', truthStatus: 'confirmed',
        visibility: 'reader_known',
    });
    const delta = makeDeltaSnapshot(db, {
        snapshotId: 'delta-1',
        parentSnapshotId: 'base-1',
        parentSequence: base.sequence,
        parentDepth: base.depth,
    });
    const restored = replaySnapshotChain([delta, base]);
    assert.equal(restored.chatId, db.chatId);
    assert.equal(restored.sequence, db.sequence);
    assert.deepEqual(
        retrieve(restored, 'chat-a', '', { audience: 'author' }).map(item => item.proposition).sort(),
        retrieve(db, 'chat-a', '', { audience: 'author' }).map(item => item.proposition).sort(),
    );
    assert.deepEqual(restored.ledger.map(item => item.contentHash), db.ledger.map(item => item.contentHash));
});


test('entity expansion retrieves related memories after a direct contextual match', async () => {
    const db = createDatabase('chat-a');
    const { retrieveWithEntityExpansion } = await import('../memory-core.js');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '林在码头遇见陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    const promise = add(db, 'chat-a', {
        recordType: 'goal', proposition: '林一直想找到失散多年的姐姐',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林',
    });
    add(db, 'chat-a', {
        recordType: 'relation', proposition: '林曾经救过陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    add(db, 'chat-a', {
        recordType: 'relation', proposition: '林后来因误会疏远陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    add(db, 'chat-a', {
        recordType: 'relation', proposition: '赵答应替朋友保管一封信',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '赵', objectId: '信',
    });

    const results = retrieveWithEntityExpansion(db, 'chat-a', '码头', { audience: 'author', topK: 8 });
    assert.ok(results.some(item => item.proposition === '林在码头遇见陈'));
    assert.ok(results.some(item => item.recordId === promise.recordId));
    assert.ok(results.some(item => item.proposition === '林曾经救过陈'));
    assert.ok(results.some(item => item.proposition === '林后来因误会疏远陈'));
    assert.ok(!results.some(item => item.proposition === '赵答应替朋友保管一封信'));
});

test('recent unrelated records do not enter keyword-based retrieval on recency alone', () => {
    const db = createDatabase('chat-a');
    const relevant = add(db, 'chat-a', {
        recordType: 'relation', proposition: '林正在寻找失踪的同伴',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const unrelated = add(db, 'chat-a', {
        recordType: 'event', proposition: '林今天买了一把新雨伞',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    db.records[relevant.recordId].createdAt = '2020-01-01T00:00:00.000Z';
    db.records[unrelated.recordId].createdAt = new Date().toISOString();

    const results = retrieve(db, 'chat-a', '寻找失踪的同伴', { audience: 'author' });
    assert.ok(results.some(item => item.recordId === relevant.recordId));
    assert.ok(!results.some(item => item.recordId === unrelated.recordId));
});


test('entity expansion reserves durable goals and relationship history amid many ordinary events', async () => {
    const db = createDatabase('chat-a');
    const { retrieveWithEntityExpansion } = await import('../memory-core.js');

    for (let index = 0; index < 36; index++) {
        add(db, 'chat-a', {
            recordType: 'event',
            proposition: `林在码头处理了第 ${index} 件杂事`,
            truthStatus: 'confirmed',
            visibility: 'reader_known',
            subjectId: '林',
            objectId: '码头',
        });
    }
    const goal = add(db, 'chat-a', {
        recordType: 'goal',
        proposition: '林长期想找到失散多年的姐姐',
        truthStatus: 'confirmed',
        visibility: 'reader_known',
        subjectId: '林',
    });
    const relationA = add(db, 'chat-a', {
        recordType: 'relation',
        proposition: '林曾经救过陈',
        truthStatus: 'confirmed',
        visibility: 'reader_known',
        subjectId: '林',
        objectId: '陈',
    });
    const relationB = add(db, 'chat-a', {
        recordType: 'relation',
        proposition: '林后来因误会疏远陈',
        truthStatus: 'confirmed',
        visibility: 'reader_known',
        subjectId: '林',
        objectId: '陈',
    });

    const results = retrieveWithEntityExpansion(db, 'chat-a', '林在码头', {
        audience: 'author',
        topK: 12,
    });
    const ids = new Set(results.map(record => record.recordId));
    assert.ok(ids.has(goal.recordId), 'a related long-term goal should retain a slot');
    assert.ok(ids.has(relationA.recordId), 'earlier relationship history should remain available');
    assert.ok(ids.has(relationB.recordId), 'later relationship history should remain available');
    assert.ok(results.length <= 12);
});

test('durable memory reservations never pull records belonging only to unrelated entities', async () => {
    const db = createDatabase('chat-a');
    const { retrieveWithEntityExpansion } = await import('../memory-core.js');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '林在码头遇见陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    const unrelatedGoal = add(db, 'chat-a', {
        recordType: 'goal', proposition: '赵想成为城主',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '赵',
    });

    const results = retrieveWithEntityExpansion(db, 'chat-a', '码头', {
        audience: 'author',
        topK: 8,
    });
    assert.ok(!results.some(record => record.recordId === unrelatedGoal.recordId));
});


test('latest user turn outweighs older scene context while context resolves short follow-ups', () => {
    const db = createDatabase('chat-a');
    const warehouse = add(db, 'chat-a', {
        recordType: 'event', proposition: '林在仓库找到了陈留下的账本',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '账本',
    });
    const coffee = add(db, 'chat-a', {
        recordType: 'event', proposition: '林今天在家买了咖啡和面包',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '咖啡',
    });

    const primaryFirst = retrieve(db, 'chat-a', '仓库', {
        audience: 'author',
        contextQuery: '林今天在家买了咖啡和面包',
        topK: 2,
    });
    assert.equal(primaryFirst[0].recordId, warehouse.recordId);

    const shortFollowUp = retrieve(db, 'chat-a', '他答应了吗', {
        audience: 'author',
        contextQuery: '林在仓库找到了陈留下的账本',
        topK: 2,
    });
    assert.ok(shortFollowUp.some(record => record.recordId === warehouse.recordId));
    assert.ok(!shortFollowUp.some(record => record.recordId === coffee.recordId));
});


test('clues resurface when scene wording connects to them, not merely by character ownership', async () => {
    const db = createDatabase('chat-a');
    const { retrieveWithEntityExpansion } = await import('../memory-core.js');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '林带着旧钥匙走向北塔',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '旧钥匙',
    });
    const relevantClue = add(db, 'chat-a', {
        recordType: 'clue', proposition: '旧钥匙能够打开北塔地下密室',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '北塔',
    });
    const dormantClue = add(db, 'chat-a', {
        recordType: 'clue', proposition: '林小时候曾在南城弄丢一只木哨',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '木哨',
    });

    const results = retrieveWithEntityExpansion(db, 'chat-a', '林带着旧钥匙走向北塔', {
        audience: 'author',
        topK: 8,
    });
    assert.ok(results.some(record => record.recordId === relevantClue.recordId));
    assert.ok(!results.some(record => record.recordId === dormantClue.recordId));

    const unrelatedScene = retrieveWithEntityExpansion(db, 'chat-a', '林在家买咖啡', {
        audience: 'author',
        topK: 8,
    });
    assert.ok(!unrelatedScene.some(record => record.recordType === 'clue'));
});


test('relationship history prefers the character pair present in the active scene', async () => {
    const db = createDatabase('chat-a');
    const { retrieveWithEntityExpansion } = await import('../memory-core.js');
    add(db, 'chat-a', {
        recordType: 'event', proposition: '林在饭馆遇见陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    const relevant = add(db, 'chat-a', {
        recordType: 'relation', proposition: '林曾经救过陈',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '陈',
    });
    const unrelated = add(db, 'chat-a', {
        recordType: 'relation', proposition: '林与赵因旧账长期不和',
        truthStatus: 'confirmed', visibility: 'reader_known',
        subjectId: '林', objectId: '赵',
    });

    const results = retrieveWithEntityExpansion(db, 'chat-a', '饭馆', {
        audience: 'author',
        topK: 8,
    });
    assert.ok(results.some(record => record.recordId === relevant.recordId));
    assert.ok(!results.some(record => record.recordId === unrelated.recordId));
});


import { validateDatabaseForImport } from '../memory-core.js';

test('import validator accepts a complete database and normalizes legacy optional arrays', () => {
    const db = createDatabase('source-chat');
    const checked = validateDatabaseForImport({ ...db, pending: undefined, snapshots: undefined, sourceRevisions: undefined });
    assert.equal(checked.chatId, 'source-chat');
    assert.deepEqual(checked.pending, []);
    assert.deepEqual(checked.snapshots, []);
    assert.deepEqual(checked.sourceRevisions, []);
});

test('import validator rejects missing branches, invalid branch cycles and inconsistent records', () => {
    const db = createDatabase('source-chat');
    assert.throws(() => validateDatabaseForImport({ ...db, branches: {} }), /分支数量/);
    const cyclic = structuredClone(db);
    cyclic.branches.main.parentId = 'main';
    assert.throws(() => validateDatabaseForImport(cyclic), /循环/);
    const invalid = structuredClone(db);
    invalid.records.bad = { recordId: 'bad', recordType: 'unknown', proposition: 'x', branchId: 'main' };
    assert.throws(() => validateDatabaseForImport(invalid), /无效记录/);
});

test('import validator rejects future sequence references and oversized collections', () => {
    const db = createDatabase('source-chat');
    db.sequence = 1;
    db.ledger.push({ seq: 2, role: 'assistant', branchId: 'main' });
    assert.throws(() => validateDatabaseForImport(db), /场记/);
    assert.throws(() => validateDatabaseForImport(createDatabase('source-chat'), { maxBranches: 0 }), /分支数量/);
});


import { replaceDatabaseWithImport } from '../memory-core.js';

test('import replacement supports same-chat backups and preserves current database identity', async () => {
    const current = createDatabase('same-chat');
    add(current, 'same-chat', {
        recordType: 'event', proposition: 'old', truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const backup = createDatabase('same-chat');
    add(backup, 'same-chat', {
        recordType: 'event', proposition: 'restored', truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const reference = current;
    const result = await replaceDatabaseWithImport(current, backup, 'same-chat', async () => {});
    assert.equal(current, reference);
    assert.equal(result.inherited, false);
    assert.ok(Object.values(current.records).some(record => record.proposition === 'restored'));
    assert.ok(!Object.values(current.records).some(record => record.proposition === 'old'));
});

test('import replacement forks a different source session and rolls back on persistence failure', async () => {
    const current = createDatabase('target-chat');
    add(current, 'target-chat', {
        recordType: 'event', proposition: 'preserve me', truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const backup = createDatabase('source-chat');
    add(backup, 'source-chat', {
        recordType: 'event', proposition: 'import me', truthStatus: 'confirmed', visibility: 'reader_known',
    });
    const before = structuredClone(current);
    await assert.rejects(
        replaceDatabaseWithImport(current, backup, 'target-chat', async () => { throw new Error('quota exceeded'); }),
        /quota exceeded/
    );
    assert.deepEqual(current, before);
    const result = await replaceDatabaseWithImport(current, backup, 'target-chat', async () => {});
    assert.equal(result.inherited, true);
    assert.equal(current.chatId, 'target-chat');
    assert.equal(current.parentSession.chatId, 'source-chat');
    assert.ok(Object.values(current.records).some(record => record.proposition === 'import me'));
});

test('import validator accepts a populated journal and rejects invalid operation entries', () => {
    const db = createDatabase('source-chat');
    appendTurn(db, 'source-chat', { role: 'user', content: 'hello' });
    add(db, 'source-chat', {
        recordType: 'event', proposition: 'a valid event', truthStatus: 'confirmed', visibility: 'reader_known',
    });
    assert.doesNotThrow(() => validateDatabaseForImport(db));
    const invalid = structuredClone(db);
    invalid.journal[0].seq = invalid.sequence + 1;
    assert.throws(() => validateDatabaseForImport(invalid), /操作日志/);
});


test('import replacement rebuilds derived state indexes instead of trusting backup projections', async () => {
    const current = createDatabase('same-chat');
    const backup = createDatabase('same-chat');
    add(backup, 'same-chat', {
        recordType: 'state', logicalId: 'door', proposition: '门已关闭',
        truthStatus: 'confirmed', visibility: 'reader_known',
    });
    backup.stateIndex = { forged: { proposition: 'stale projection' } };
    await replaceDatabaseWithImport(current, backup, 'same-chat', async () => {});
    assert.equal(current.stateIndex.door.proposition, '门已关闭');
    assert.equal(current.stateIndex.forged, undefined);
});

test('import validator rejects invalid journal branches and character knowledge without an owner', () => {
    const db = createDatabase('source-chat');
    add(db, 'source-chat', {
        recordType: 'knowledge', proposition: '某人知道秘密',
        truthStatus: 'confirmed', visibility: 'character_scoped', subjectId: '林',
    });
    const badJournal = structuredClone(db);
    badJournal.journal[0].branchId = 'missing';
    assert.throws(() => validateDatabaseForImport(badJournal), /操作日志/);
    const badKnowledge = structuredClone(db);
    const record = Object.values(badKnowledge.records)[0];
    delete record.subjectId;
    assert.throws(() => validateDatabaseForImport(badKnowledge), /认知主体/);
});
