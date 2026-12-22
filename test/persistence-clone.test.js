import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createDatabase,
    appendTurn,
    applyOperations,
    forkBranch,
    addPendingItem,
    updatePendingItem,
    cloneDatabaseForPersistence,
} from '../memory-core.js';

test('persistence snapshot detaches mutable containers while sharing append-only history nodes', () => {
    const db = createDatabase('persistence-shallow-clone');
    db.parentSession = { chatId: 'parent-chat', label: 'source' };
    db.futureExtension = { nested: { value: 1 } };
    appendTurn(db, db.chatId, { role: 'user', content: 'first turn' });
    const added = applyOperations(db, db.chatId, [{
        op: 'add_record',
        data: {
            recordType: 'event',
            proposition: '旧记录',
            visibility: 'author_only',
            truthStatus: 'confirmed',
            tags: ['immutable'],
        },
    }]);
    assert.equal(added[0].ok, true);
    addPendingItem(db, {
        pendingId: 'pending-a',
        branchId: 'main',
        status: 'needs_review',
        detail: { source: 'original' },
    });

    const detached = cloneDatabaseForPersistence(db);
    assert.notEqual(detached.branches, db.branches);
    assert.notEqual(detached.branches.main, db.branches.main);
    assert.notEqual(detached.ledger, db.ledger);
    assert.notEqual(detached.ledger[0], db.ledger[0]);
    assert.notEqual(detached.journal, db.journal);
    assert.notEqual(detached.journal[0], db.journal[0]);
    assert.notEqual(detached.records, db.records);
    assert.equal(detached.records[added[0].recordId], db.records[added[0].recordId]);
    assert.notEqual(detached.stateIndex, db.stateIndex);
    assert.notEqual(detached.pending, db.pending);
    assert.notEqual(detached.pending[0], db.pending[0]);
    assert.notEqual(detached.parentSession, db.parentSession);
    assert.notEqual(detached.futureExtension, db.futureExtension);

    appendTurn(db, db.chatId, { role: 'user', content: 'second turn' });
    const later = applyOperations(db, db.chatId, [{
        op: 'add_record',
        data: { recordType: 'event', proposition: '新记录', visibility: 'author_only' },
    }]);
    assert.equal(later[0].ok, true);
    forkBranch(db, db.chatId, 'child');
    updatePendingItem(db, 'pending-a', { status: 'resolved' });
    db.pending[0].detail.source = 'mutated-live';
    db.parentSession.label = 'mutated-live';
    db.futureExtension.nested.value = 2;

    assert.equal(detached.sequence, 2);
    assert.equal(detached.ledger.length, 1);
    assert.equal(Object.keys(detached.records).length, 1);
    assert.equal(Object.keys(detached.branches).length, 1);
    assert.equal(detached.pending[0].status, 'needs_review');
    assert.equal(detached.pending[0].detail.source, 'original');
    assert.equal(detached.parentSession.label, 'source');
    assert.equal(detached.futureExtension.nested.value, 1);
});
