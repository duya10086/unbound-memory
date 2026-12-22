import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, applyOperations, forkBranch, rollbackTo, getBranchVisibleRecords, getLiveState } from '../memory-core.js';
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
