import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, applyOperations, forkBranch, rollbackTo, switchActiveBranch, getPersistenceRevisions, getBranchVisibleRecords, getLiveState, getLiveStateView, retrieve } from '../memory-core.js';
import { projectCharacterStates } from '../modules/character-state.js';

const add = (db, chatId, data, op = 'add_record') => {
    const result = applyOperations(db, chatId, [{ op, data }]);
    assert.equal(result[0]?.ok, true, result[0]?.error);
    return result[0];
};

const state = (proposition, extra = {}) => ({
    recordType: 'state', proposition, subjectId: '林',
    stateLayer: 'adaptive', stateKey: '对苏的态度', stateValue: proposition,
    visibility: 'author_only', truthStatus: 'confirmed', ...extra,
});

test('internal live-state view reuses indexed records while public getter returns copies', () => {
    const db = createDatabase('live-state-view-test');
    const created = add(db, db.chatId, state('林开始信任苏'));
    const indexed = db.stateIndex[created.recordId];
    const view = getLiveStateView(db, db.chatId);
    const copies = getLiveState(db, db.chatId);

    assert.equal(view[0], indexed);
    assert.equal(getLiveStateView(db, db.chatId), view);
    assert.notEqual(copies[0], indexed);
    copies[0].proposition = '外部修改';
    assert.equal(getLiveStateView(db, db.chatId)[0].proposition, '林开始信任苏');

    add(db, db.chatId, state('林开始怀疑苏', { logicalId: created.recordId }));
    assert.notEqual(getLiveStateView(db, db.chatId), view);
    assert.equal(getLiveStateView(db, db.chatId)[0].proposition, '林开始怀疑苏');
});

test('branch state index does not absorb parent writes made after a child fork', () => {
    const db = createDatabase('chat-branch-a');
    const original = add(db, db.chatId, state('林开始信任苏'));
    forkBranch(db, db.chatId, 'child', '子分支');
    add(db, db.chatId, state('林决定暂时帮助苏', { supersedes: original.recordId }), 'supersede_record');
    db.activeBranchId = 'main';
    add(db, db.chatId, state('林决定远离苏', { logicalId: 'parent-only-state' }));

    const childRecords = getBranchVisibleRecords(db, db.chatId, 'child');
    assert.equal(childRecords.some(x => x.proposition === '林决定远离苏'), false);
    const childStates = getLiveState(db, db.chatId, 'child');
    assert.deepEqual(childStates.map(x => x.proposition), ['林决定暂时帮助苏']);
    const parentStates = getLiveState(db, db.chatId, 'main');
    assert.equal(parentStates.some(x => x.proposition === '林决定远离苏'), true);
});

test('cross-type supersession on a child branch does not replace the parent state', () => {
    const db = createDatabase('chat-branch-b');
    const original = add(db, db.chatId, state('林仍信任苏'));
    forkBranch(db, db.chatId, 'child', '子分支');
    add(db, db.chatId, {
        recordType: 'event', logicalId: undefined, supersedes: original.recordId,
        proposition: '林与苏的信任关系被一场事件打破', visibility: 'author_only',
    }, 'supersede_record');

    const childStates = getLiveState(db, db.chatId, 'child');
    assert.deepEqual(childStates, []);
    db.activeBranchId = 'main';
    const parentStates = getLiveState(db, db.chatId, 'main');
    assert.equal(parentStates.length, 1);
    assert.equal(parentStates[0].recordId, original.recordId);
});

test('rollback creates a branch with the exact active-lineage projection at its target sequence', () => {
    const db = createDatabase('chat-branch-c');
    const initial = add(db, db.chatId, state('初始状态'));
    const beforeForkSequence = db.sequence;
    forkBranch(db, db.chatId, 'child', '子分支');
    add(db, db.chatId, state('子分支中的变化', { supersedes: initial.recordId }), 'supersede_record');
    const childTarget = db.sequence;
    rollbackTo(db, db.chatId, beforeForkSequence, '回到分支前');
    assert.deepEqual(getLiveState(db, db.chatId).map(x => x.proposition), ['初始状态']);

    db.activeBranchId = 'child';
    rollbackTo(db, db.chatId, childTarget, '回到子分支变化后');
    assert.deepEqual(getLiveState(db, db.chatId).map(x => x.proposition), ['子分支中的变化']);
});

test('a retraction on one branch does not retract the same record in its sibling', () => {
    const db = createDatabase('chat-branch-d');
    const original = add(db, db.chatId, state('林信任苏'));
    forkBranch(db, db.chatId, 'branch-a', '分支 A');
    const retracted = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: original.recordId }]);
    assert.equal(retracted[0]?.ok, true);
    forkBranch(db, db.chatId, 'branch-a-child', '分支 A 子分支');
    db.activeBranchId = 'main';
    forkBranch(db, db.chatId, 'branch-b', '分支 B');
    assert.equal(getLiveState(db, db.chatId).length, 1);
    db.activeBranchId = 'branch-a-child';
    assert.deepEqual(getLiveState(db, db.chatId), []);
});
test('an add_record of another type using a live state logical ID refreshes the state index', () => {
    const db = createDatabase('chat-branch-e');
    const original = add(db, db.chatId, state('林暂时信任苏'));
    assert.equal(getLiveState(db, db.chatId).length, 1);
    add(db, db.chatId, {
        recordType: 'event', logicalId: original.recordId,
        proposition: '这条逻辑记录现在描述一场事件', visibility: 'author_only',
    });
    assert.deepEqual(getLiveState(db, db.chatId), []);
});


test('ordinary cross-type updates change only the affected live-state index entry', () => {
    const db = createDatabase('incremental-state-index-a');
    const original = add(db, db.chatId, state('林暂时信任苏'));
    assert.equal(getLiveState(db, db.chatId).length, 1);

    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(target) {
            enumerations++;
            return Reflect.ownKeys(target);
        },
    });
    add(db, db.chatId, {
        recordType: 'event',
        logicalId: original.recordId,
        proposition: '这条逻辑记录现在描述一场事件',
        visibility: 'author_only',
    });
    assert.equal(enumerations, 0);
    assert.deepEqual(getLiveState(db, db.chatId), []);
});

test('superseding a state performs one lifecycle scan and no second state-index rebuild scan', () => {
    const db = createDatabase('incremental-state-index-b');
    const original = add(db, db.chatId, state('林仍信任苏'));
    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(target) {
            enumerations++;
            return Reflect.ownKeys(target);
        },
    });

    add(db, db.chatId, {
        recordType: 'event',
        supersedes: original.recordId,
        proposition: '林与苏的信任关系被事件打破',
        visibility: 'author_only',
    }, 'supersede_record');

    assert.equal(enumerations, 1);
    assert.deepEqual(getLiveState(db, db.chatId), []);
});

test('incremental state projection handles stale and same-batch retractions', () => {
    const db = createDatabase('incremental-state-index-c');
    const first = add(db, db.chatId, state('初始状态', { logicalId: 'shared-state' }));
    const latest = add(db, db.chatId, state('最新状态', { logicalId: 'shared-state', supersedes: first.recordId }), 'supersede_record');
    const staleRetraction = applyOperations(db, db.chatId, [
        { op: 'retract_record', recordId: first.recordId },
    ]);
    assert.equal(staleRetraction[0].ok, true);
    assert.deepEqual(getLiveState(db, db.chatId).map(item => item.recordId), [latest.recordId]);

    const sameBatch = applyOperations(db, db.chatId, [
        { op: 'add_record', data: state('同批新增后撤销', { recordId: 'transient-state', logicalId: 'same-batch-state' }) },
        { op: 'retract_record', recordId: 'transient-state' },
    ]);
    assert.equal(sameBatch[0].ok, true);
    assert.equal(sameBatch[1].ok, true);
    assert.equal(getLiveState(db, db.chatId).some(item => item.recordId === 'transient-state'), false);
});

test('record lifecycle rejects mutations of records outside the active branch lineage', () => {
    const db = createDatabase('chat-record-lifecycle-a');
    forkBranch(db, db.chatId, 'branch-a', '分支 A');
    const created = add(db, db.chatId, {
        recordType: 'relation', proposition: '只存在于分支 A 的关系',
        subjectId: '林', objectId: '苏', visibility: 'author_only',
    });
    db.activeBranchId = 'main';
    forkBranch(db, db.chatId, 'branch-b', '分支 B');
    const supersede = applyOperations(db, db.chatId, [{
        op: 'supersede_record',
        data: { recordType: 'relation', supersedes: created.recordId, proposition: '跨分支修改', subjectId: '林', objectId: '苏' },
    }]);
    const retract = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: created.recordId }]);
    assert.equal(supersede[0].ok, false);
    assert.match(supersede[0].error, /outside the active branch lineage/);
    assert.equal(retract[0].ok, false);
    assert.match(retract[0].error, /outside the active branch lineage/);
    assert.equal(db.records[created.recordId].proposition, '只存在于分支 A 的关系');
});

test('record lifecycle rejects superseding a stale logical version', () => {
    const db = createDatabase('chat-record-lifecycle-b');
    const first = add(db, db.chatId, state('初始状态'));
    const second = add(db, db.chatId, state('更新状态', { supersedes: first.recordId }), 'supersede_record');
    const stale = applyOperations(db, db.chatId, [{
        op: 'supersede_record',
        data: { ...state('从旧版本错误回滚'), supersedes: first.recordId },
    }]);
    assert.equal(stale[0].ok, false);
    assert.match(stale[0].error, /stale or retracted/);
    assert.equal(getLiveState(db, db.chatId)[0].recordId, second.recordId);
});

test('record lifecycle prevents record ID reuse from overwriting provenance history', () => {
    const db = createDatabase('chat-record-lifecycle-c');
    const first = add(db, db.chatId, { recordType: 'event', recordId: 'stable-id', proposition: '原始事件' });
    const duplicate = applyOperations(db, db.chatId, [{
        op: 'add_record',
        data: { recordType: 'event', recordId: 'stable-id', proposition: '覆盖后的事件' },
    }]);
    assert.equal(first.ok, true);
    assert.equal(duplicate[0].ok, false);
    assert.match(duplicate[0].error, /record ID already exists/);
    assert.equal(db.records['stable-id'].proposition, '原始事件');
});

test('record lifecycle keeps operation ID retries idempotent before record ID collision checks', () => {
    const db = createDatabase('chat-record-lifecycle-d');
    const operation = {
        op: 'add_record', opId: 'stable-op',
        data: { recordType: 'event', recordId: 'stable-id', proposition: '唯一事件' },
    };
    const first = applyOperations(db, db.chatId, [operation]);
    const retry = applyOperations(db, db.chatId, [operation]);
    assert.equal(first[0].ok, true);
    assert.equal(retry[0].ok, true);
    assert.equal(retry[0].duplicate, true);
    assert.equal(Object.keys(db.records).length, 1);
});

test('record lifecycle rejects duplicate retraction in the same branch lineage', () => {
    const db = createDatabase('chat-record-lifecycle-e');
    const record = add(db, db.chatId, state('待撤销状态'));
    const first = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: record.recordId }]);
    const second = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: record.recordId }]);
    assert.equal(first[0].ok, true);
    assert.equal(second[0].ok, false);
    assert.match(second[0].error, /already retracted/);
});


test('operation ID lookup remains idempotent within a batch without rescanning the journal per operation', () => {
    const db = createDatabase('chat-operation-index');
    const first = {
        op: 'add_record', opId: 'same-operation',
        data: { recordType: 'event', recordId: 'first-record', proposition: '首次写入' },
    };
    const duplicate = {
        op: 'add_record', opId: 'same-operation',
        data: { recordType: 'event', recordId: 'duplicate-record', proposition: '重复写入不应落库' },
    };
    const results = applyOperations(db, db.chatId, [first, duplicate]);
    assert.equal(results[0].ok, true);
    assert.equal(results[1].ok, true);
    assert.equal(results[1].duplicate, true);
    assert.equal(db.journal.length, 1);
    assert.ok(db.records['first-record']);
    assert.equal(db.records['duplicate-record'], undefined);
});


test('branch record view cache advances incrementally after ordinary appends', () => {
    const db = createDatabase('chat-branch-view-cache');
    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(target) {
            enumerations++;
            return Reflect.ownKeys(target);
        },
    });
    assert.deepEqual(getBranchVisibleRecords(db, db.chatId), []);
    enumerations = 0;
    const created = add(db, db.chatId, {
        recordType: 'event', proposition: '缓存建立后新增的事件', visibility: 'reader_known',
    });
    const visible = getBranchVisibleRecords(db, db.chatId);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].recordId, created.recordId);
    assert.equal(enumerations, 0, 'a warm cache should not enumerate the complete record set after an append');
});

test('branch record view cache incrementally tracks supersession, retraction, and archives', () => {
    const db = createDatabase('chat-branch-view-lifecycle');
    const first = add(db, db.chatId, {
        recordType: 'event', logicalId: 'shared', proposition: '初始事件', visibility: 'reader_known',
    });
    let enumerations = 0;
    db.records = new Proxy(db.records, {
        ownKeys(target) {
            enumerations++;
            return Reflect.ownKeys(target);
        },
    });
    assert.equal(getBranchVisibleRecords(db, db.chatId).length, 1);
    enumerations = 0;
    const second = add(db, db.chatId, {
        recordType: 'relation', logicalId: 'shared', supersedes: first.recordId,
        proposition: '修订后的关系', visibility: 'reader_known',
    }, 'supersede_record');
    assert.equal(getBranchVisibleRecords(db, db.chatId).length, 2);
    const latest = retrieve(db, db.chatId, '', { topK: 20 });
    assert.equal(latest.some(record => record.recordId === second.recordId), true);
    assert.equal(latest.some(record => record.recordId === first.recordId), false);

    const retracted = applyOperations(db, db.chatId, [{ op: 'retract_record', recordId: second.recordId }]);
    assert.equal(retracted[0].ok, true);
    const afterRetraction = getBranchVisibleRecords(db, db.chatId);
    assert.equal(afterRetraction.length, 3);
    assert.equal(afterRetraction.some(record => record.retracted && record.retracts === second.recordId), true);

    const archive = applyOperations(db, db.chatId, [{ op: 'append_archive', data: { proposition: '归档片段' } }]);
    assert.equal(archive[0].ok, true);
    assert.equal(getBranchVisibleRecords(db, db.chatId).length, 4);
    assert.equal(enumerations, 0, 'a warm branch cache should cover the full lifecycle batch without enumerating all records');
});

test('branch record cache does not advance for writes on a different branch', () => {
    const db = createDatabase('chat-branch-view-isolation');
    add(db, db.chatId, { recordType: 'event', proposition: '父分支事件', visibility: 'reader_known' });
    const parentView = getBranchVisibleRecords(db, db.chatId);
    forkBranch(db, db.chatId, 'child-cache', '子分支');
    add(db, db.chatId, { recordType: 'event', proposition: '子分支事件', visibility: 'reader_known' });
    db.activeBranchId = 'main';
    const parentAfter = getBranchVisibleRecords(db, db.chatId);
    assert.deepEqual(parentAfter.map(record => record.proposition), ['父分支事件']);
    assert.deepEqual(parentAfter.map(record => record.recordId), parentView.map(record => record.recordId));
});





test('batch lifecycle index tracks successive supersessions and retractions incrementally', () => {
    const db = createDatabase('chat-batch-lifecycle');
    const original = add(db, db.chatId, {
        recordType: 'event', logicalId: 'shared-logical', proposition: '原始版本',
        visibility: 'reader_known', truthStatus: 'confirmed',
    });
    const batch = applyOperations(db, db.chatId, [
        { op: 'supersede_record', data: {
            recordId: 'second-version', recordType: 'event', logicalId: 'shared-logical',
            supersedes: original.recordId, proposition: '第二版本',
            visibility: 'reader_known', truthStatus: 'confirmed',
        } },
        { op: 'supersede_record', data: {
            recordId: 'third-version', recordType: 'relation', logicalId: 'shared-logical',
            supersedes: 'second-version', proposition: '第三版本',
            visibility: 'reader_known', truthStatus: 'confirmed',
        } },
    ]);
    assert.equal(batch[0].ok, true);
    assert.equal(batch[1].ok, true);
    assert.equal(batch[1].recordId, 'third-version');

    const retracts = applyOperations(db, db.chatId, [
        { op: 'retract_record', recordId: 'third-version' },
        { op: 'retract_record', recordId: 'third-version' },
    ]);
    assert.equal(retracts[0].ok, true);
    assert.equal(retracts[1].ok, false);
    assert.match(retracts[1].error, /already retracted/);

    const replacement = add(db, db.chatId, {
        recordType: 'event', logicalId: 'shared-logical', proposition: '撤销后重新建立的版本',
        visibility: 'reader_known', truthStatus: 'confirmed',
    });
    const afterRetraction = applyOperations(db, db.chatId, [{
        op: 'supersede_record', data: {
            recordType: 'event', logicalId: 'shared-logical', supersedes: replacement.recordId,
            proposition: '重新修正的版本', visibility: 'reader_known', truthStatus: 'confirmed',
        },
    }]);
    assert.equal(afterRetraction[0].ok, true);
});

test('deep branch visibility uses ancestry cutoffs without leaking later ancestor writes', () => {
    const db = createDatabase('deep-branch-path');
    const root = add(db, db.chatId, {
        recordType: 'event', proposition: '根分支初始事件', visibility: 'author_only',
    });
    const depth = 80;
    for (let index = 1; index <= depth; index++) {
        forkBranch(db, db.chatId, `deep-${index}`, `深层分支 ${index}`);
        add(db, db.chatId, {
            recordType: 'event', proposition: `深层事件 ${index}`, visibility: 'author_only',
        });
    }

    db.activeBranchId = 'deep-40';
    add(db, db.chatId, {
        recordType: 'event', proposition: '分叉后才写入的祖先事件', visibility: 'author_only',
    });

    const visible = getBranchVisibleRecords(db, db.chatId, `deep-${depth}`);
    assert.ok(visible.some(record => record.recordId === root.recordId));
    assert.ok(visible.some(record => record.proposition === `深层事件 ${depth}`));
    assert.equal(visible.some(record => record.proposition === '分叉后才写入的祖先事件'), false);
});


test('branch projection skips full journal scans unless legacy records need sequence fallback', () => {
    const modern = createDatabase('modern-record-sequence');
    add(modern, modern.chatId, {
        recordType: 'event', proposition: '现代记录带有序列号', visibility: 'reader_known',
    });
    let modernJournalIterations = 0;
    modern.journal = new Proxy(modern.journal, {
        get(target, property, receiver) {
            if (property === Symbol.iterator) modernJournalIterations++;
            return Reflect.get(target, property, receiver);
        },
    });
    assert.equal(getBranchVisibleRecords(modern, modern.chatId).length, 1);
    assert.equal(modernJournalIterations, 0);

    const legacy = createDatabase('legacy-record-sequence');
    const created = add(legacy, legacy.chatId, {
        recordType: 'event', proposition: '旧记录需要日志序列回退', visibility: 'reader_known',
    });
    delete legacy.records[created.recordId].seq;
    let legacyJournalIterations = 0;
    legacy.journal = new Proxy(legacy.journal, {
        get(target, property, receiver) {
            if (property === Symbol.iterator) legacyJournalIterations++;
            return Reflect.get(target, property, receiver);
        },
    });
    assert.equal(getBranchVisibleRecords(legacy, legacy.chatId).length, 1);
    assert.equal(legacyJournalIterations, 1);
});

test('branch tree and active branch changes advance a runtime persistence revision', () => {
    const db = createDatabase('branch-revision-test');
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 0 });
    forkBranch(db, db.chatId, 'child');
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 1, pendingRevision: 0 });
    switchActiveBranch(db, db.chatId, 'main');
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 2, pendingRevision: 0 });
    switchActiveBranch(db, db.chatId, 'main');
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 2, pendingRevision: 0 });
    rollbackTo(db, db.chatId, 0);
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 3, pendingRevision: 0 });
});
