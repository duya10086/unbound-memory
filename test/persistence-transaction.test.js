import test from 'node:test';
import assert from 'node:assert/strict';
import { commitPersistence, needsCommittedSnapshotRestore } from '../persistence-transaction.js';

test('persistence commit writes snapshot, database, and commit pointer in order', async () => {
    const order = [];
    const result = await commitPersistence({
        writeSnapshot: async () => order.push('snapshot'),
        writeDatabase: async () => order.push('database'),
        writeCommitPointer: async () => order.push('pointer'),
    });
    assert.deepEqual(order, ['snapshot', 'database', 'pointer']);
    assert.deepEqual(result, { committed: true });
});

test('a database write failure never advances the commit pointer', async () => {
    const order = [];
    await assert.rejects(commitPersistence({
        writeSnapshot: async () => order.push('snapshot'),
        writeDatabase: async () => { order.push('database'); throw new Error('quota exceeded'); },
        writeCommitPointer: async () => order.push('pointer'),
    }), error => error.persistencePhase === 'database' && /quota exceeded/.test(error.message));
    assert.deepEqual(order, ['snapshot', 'database']);
});

test('a commit pointer failure leaves the prior pointer authoritative for recovery', async () => {
    const order = [];
    await assert.rejects(commitPersistence({
        writeSnapshot: async () => order.push('snapshot'),
        writeDatabase: async () => order.push('database'),
        writeCommitPointer: async () => { order.push('pointer'); throw new Error('metadata unavailable'); },
    }), error => error.persistencePhase === 'commit_pointer');
    assert.deepEqual(order, ['snapshot', 'database', 'pointer']);
    assert.equal(needsCommittedSnapshotRestore(12, 9), true);
});

test('recovery accepts only the exact committed sequence', () => {
    assert.equal(needsCommittedSnapshotRestore(9, 9), false);
    assert.equal(needsCommittedSnapshotRestore(10, 9), true);
    assert.equal(needsCommittedSnapshotRestore(8, 9), true);
    assert.equal(needsCommittedSnapshotRestore(null, 9), true);
});
