import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createDatabase,
    addPendingItem,
    updatePendingItem,
    removePendingItem,
    getBranchVisiblePending,
    getBranchVisiblePendingView,
    getPersistenceRevisions,
    forkBranch,
} from '../memory-core.js';

test('branch pending view is cached until a pending mutation occurs', () => {
    const db = createDatabase('pending-cache-test');
    addPendingItem(db, {
        pendingId: 'pending-a',
        branchId: 'main',
        status: 'needs_review',
        reason: 'source changed',
        invalidatesSources: true,
    });

    const first = getBranchVisiblePendingView(db, db.chatId, 'main');
    const second = getBranchVisiblePendingView(db, db.chatId, 'main');
    assert.equal(first, second);
    assert.equal(first.length, 1);

    updatePendingItem(db, 'pending-a', { status: 'resolved' });
    const afterUpdate = getBranchVisiblePendingView(db, db.chatId, 'main');
    assert.notEqual(afterUpdate, first);
    assert.equal(afterUpdate[0].status, 'resolved');

    addPendingItem(db, {
        pendingId: 'pending-b',
        branchId: 'main',
        status: 'needs_review',
    });
    const afterAdd = getBranchVisiblePendingView(db, db.chatId, 'main');
    assert.notEqual(afterAdd, afterUpdate);
    assert.deepEqual(afterAdd.map(item => item.pendingId), ['pending-a', 'pending-b']);

    assert.equal(removePendingItem(db, 'pending-b'), true);
    const afterRemove = getBranchVisiblePendingView(db, db.chatId, 'main');
    assert.deepEqual(afterRemove.map(item => item.pendingId), ['pending-a']);
});

test('branch pending cache preserves fork sequence visibility', () => {
    const db = createDatabase('pending-branch-test');
    addPendingItem(db, {
        pendingId: 'before-fork',
        branchId: 'main',
        invalidationSequence: 0,
        status: 'needs_review',
    });
    forkBranch(db, db.chatId, 'child');
    const inherited = getBranchVisiblePendingView(db, db.chatId, 'child');
    assert.deepEqual(inherited.map(item => item.pendingId), ['before-fork']);

    addPendingItem(db, {
        pendingId: 'parent-after-fork',
        branchId: 'main',
        invalidationSequence: db.sequence + 1,
        status: 'needs_review',
    });
    const childAfterParentWrite = getBranchVisiblePendingView(db, db.chatId, 'child');
    assert.deepEqual(childAfterParentWrite.map(item => item.pendingId), ['before-fork']);

    addPendingItem(db, {
        pendingId: 'child-local',
        branchId: 'child',
        status: 'needs_review',
    });
    const childWithLocal = getBranchVisiblePendingView(db, db.chatId, 'child');
    assert.deepEqual(childWithLocal.map(item => item.pendingId), ['before-fork', 'child-local']);
});

test('public branch pending getter returns defensive copies', () => {
    const db = createDatabase('pending-copy-test');
    addPendingItem(db, {
        pendingId: 'pending-copy',
        branchId: 'main',
        status: 'needs_review',
    });
    const copy = getBranchVisiblePending(db, db.chatId, 'main');
    copy[0].status = 'resolved';
    assert.equal(db.pending[0].status, 'needs_review');
});

test('pending mutation revision advances only through supported writes', () => {
    const db = createDatabase('pending-revision-test');
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 0 });
    addPendingItem(db, { pendingId: 'p1', branchId: 'main', status: 'needs_review' });
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 1 });
    assert.equal(updatePendingItem(db, 'missing', { status: 'resolved' }), null);
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 1 });
    updatePendingItem(db, 'p1', { status: 'resolved' });
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 2 });
    assert.equal(removePendingItem(db, 'p1'), true);
    assert.deepEqual(getPersistenceRevisions(db), { branchRevision: 0, pendingRevision: 3 });
});
