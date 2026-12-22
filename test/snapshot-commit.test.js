import test from 'node:test';
import assert from 'node:assert/strict';
import {
    commitSnapshotWithRecovery,
    createPendingSnapshotCommit,
    needsSnapshotReconstruction,
    recoverPendingSnapshotCommit,
    resolvePendingSnapshotCommit,
} from '../core/snapshot-commit.js';

function deltaSnapshot(overrides = {}) {
    return {
        kind: 'delta',
        snapshotId: 'snap-next',
        chatId: 'chat-a',
        sequence: 12,
        parentSnapshotId: 'snap-parent',
        parentSequence: 0,
        depth: 3,
        activeBranchId: 'main',
        parentSession: null,
        createdAt: '2026-12-23T00:00:00.000Z',
        ...overrides,
    };
}

test('pending snapshot marker records the expected parent and materialized checkpoint', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
        materializedSnapshotId: 'snap-base',
    });
    assert.equal(marker.expectedParentSnapshotId, 'snap-parent');
    assert.equal(marker.lineage.snapshotId, 'snap-next');
    assert.equal(marker.lineage.materializedSnapshotId, 'snap-base');
    assert.equal(marker.lineage.snapshotSequence, 12);
});

test('pending snapshot marker promotes only when its expected parent is current', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot({ parentSequence: 10 }),
        expectedParentSnapshotId: 'snap-parent',
        expectedParentSequence: 10,
        materializedSnapshotId: 'snap-base',
    });
    const result = resolvePendingSnapshotCommit(marker, {
        ownerChatId: 'chat-a',
        snapshotId: 'snap-parent',
        snapshotSequence: 10,
    }, 'chat-a');
    assert.equal(result.action, 'promote');
    assert.equal(result.lineage.snapshotId, 'snap-next');
    assert.equal(result.lineage.materializedSnapshotId, 'snap-base');
});

test('already committed marker is cleanup-only and cannot roll metadata backwards', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
    });
    const lineage = { ownerChatId: 'chat-a', snapshotId: 'snap-next', snapshotSequence: 12 };
    const result = resolvePendingSnapshotCommit(marker, lineage, 'chat-a');
    assert.equal(result.action, 'clear');
    assert.equal(result.lineage, lineage);
});

test('unrelated metadata pointer is a fail-closed conflict', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
    });
    const result = resolvePendingSnapshotCommit(marker, {
        ownerChatId: 'chat-a',
        snapshotId: 'other-branch',
        snapshotSequence: 11,
    }, 'chat-a');
    assert.equal(result.action, 'conflict');
});

test('pending marker from another chat is rejected', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
    });
    assert.throws(() => resolvePendingSnapshotCommit(marker, null, 'chat-b'), /会话归属/);
});

test('snapshot reconstruction detects same-sequence metadata-only changes', () => {
    const stored = { chatId: 'chat-a', sequence: 12 };
    assert.equal(needsSnapshotReconstruction({
        snapshotId: 'snap-next',
        snapshotSequence: 12,
        materializedSnapshotId: 'snap-base',
    }, stored, 'chat-a'), true);
    assert.equal(needsSnapshotReconstruction({
        snapshotId: 'snap-next',
        snapshotSequence: 12,
        materializedSnapshotId: 'snap-next',
    }, stored, 'chat-a'), false);
    // Legacy metadata has no materialized pointer and retains sequence-only behavior.
    assert.equal(needsSnapshotReconstruction({
        snapshotId: 'legacy-snapshot',
        snapshotSequence: 12,
    }, stored, 'chat-a'), false);
});

test('delta commit writes durable snapshot and recovery marker before metadata pointer', async () => {
    const order = [];
    const marker = { snapshotId: 'snap-next', lineage: { snapshotId: 'snap-next' } };
    await commitSnapshotWithRecovery({
        snapshot: { snapshotId: 'snap-next' },
        marker,
        materialize: false,
        writeMaterialized: async () => order.push('materialized'),
        writeSnapshotAndMarker: async () => order.push('snapshot+marker'),
        commitMetadata: async () => order.push('metadata'),
        clearMarker: async () => order.push('clear-marker'),
    });
    assert.deepEqual(order, ['snapshot+marker', 'metadata', 'clear-marker']);
});

test('failed metadata commit leaves the durable recovery marker in place', async () => {
    const order = [];
    await assert.rejects(() => commitSnapshotWithRecovery({
        snapshot: { snapshotId: 'snap-next' },
        marker: { snapshotId: 'snap-next', lineage: {} },
        materialize: false,
        writeMaterialized: async () => order.push('materialized'),
        writeSnapshotAndMarker: async () => order.push('snapshot+marker'),
        commitMetadata: async () => { order.push('metadata'); throw new Error('metadata failed'); },
        clearMarker: async () => order.push('clear-marker'),
    }), /metadata failed/);
    assert.deepEqual(order, ['snapshot+marker', 'metadata']);
});

test('base checkpoint materializes the full database before publishing its snapshot', async () => {
    const order = [];
    await commitSnapshotWithRecovery({
        snapshot: { snapshotId: 'snap-base' },
        marker: { snapshotId: 'snap-base', lineage: {} },
        materialize: true,
        writeMaterialized: async () => order.push('materialized'),
        writeSnapshotAndMarker: async () => order.push('snapshot+marker'),
        commitMetadata: async () => order.push('metadata'),
        clearMarker: async () => { throw new Error('cleanup interrupted'); },
    });
    assert.deepEqual(order, ['materialized', 'snapshot+marker', 'metadata']);
});

test('failed delta snapshot transaction falls back to durable materialized database', async () => {
    const order = [];
    await assert.rejects(() => commitSnapshotWithRecovery({
        snapshot: { snapshotId: 'snap-next' },
        marker: { snapshotId: 'snap-next', lineage: {} },
        materialize: false,
        writeMaterialized: async () => order.push('materialized-fallback'),
        writeSnapshotAndMarker: async () => { order.push('snapshot+marker'); throw new Error('quota'); },
        commitMetadata: async () => order.push('metadata'),
        clearMarker: async () => order.push('clear-marker'),
        fallbackMaterializeOnFailure: true,
    }), /quota/);
    assert.deepEqual(order, ['snapshot+marker', 'materialized-fallback']);
});

test('pending snapshot markers reject invalid node kinds, depths, and missing delta parents', () => {
    assert.throws(() => createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot({ kind: 'unknown' }),
        expectedParentSnapshotId: 'snap-parent',
    }), /metadata is invalid/);
    assert.throws(() => createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot({ depth: 0 }),
        expectedParentSnapshotId: 'snap-parent',
    }), /metadata is invalid/);
    assert.throws(() => createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: null,
    }), /parent relationship/);
});

test('recovery promotes a durable marker after a simulated metadata-write crash', async () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot({ parentSequence: 10 }),
        expectedParentSnapshotId: 'snap-parent',
        expectedParentSequence: 10,
        materializedSnapshotId: 'snap-base',
    });
    const order = [];
    const result = await recoverPendingSnapshotCommit({
        marker,
        lineage: { ownerChatId: 'chat-a', snapshotId: 'snap-parent', snapshotSequence: 10 },
        chatId: 'chat-a',
        readSnapshot: async id => {
            order.push('read-snapshot');
            return { snapshotId: id, chatId: 'chat-a', sequence: 12, parentSnapshotId: 'snap-parent', parentSequence: 10, kind: 'delta', depth: 3 };
        },
        reconstructSnapshot: async () => {
            order.push('reconstruct');
            return { chatId: 'chat-a', sequence: 12, records: {} };
        },
        commitMetadata: async value => {
            order.push('metadata');
            assert.equal(value.snapshotId, 'snap-next');
        },
        clearMarker: async () => order.push('clear'),
        isAncestor: async () => false,
    });
    assert.equal(result.action, 'promote');
    assert.equal(result.database.sequence, 12);
    assert.deepEqual(order, ['read-snapshot', 'reconstruct', 'metadata', 'clear']);
});

test('recovery refuses a missing or mismatched snapshot without advancing metadata', async () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
    });
    let committed = false;
    await assert.rejects(() => recoverPendingSnapshotCommit({
        marker,
        lineage: { ownerChatId: 'chat-a', snapshotId: 'snap-parent' },
        chatId: 'chat-a',
        readSnapshot: async () => null,
        reconstructSnapshot: async () => { throw new Error('must not reconstruct'); },
        commitMetadata: async () => { committed = true; },
        clearMarker: async () => {},
        isAncestor: async () => false,
    }), /缺失或会话\/序列校验失败/);
    assert.equal(committed, false);
});

test('recovery clears an obsolete marker only when it is an ancestor of current metadata', async () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
    });
    let cleared = false;
    const result = await recoverPendingSnapshotCommit({
        marker,
        lineage: { ownerChatId: 'chat-a', snapshotId: 'snap-descendant' },
        chatId: 'chat-a',
        readSnapshot: async () => { throw new Error('must not read'); },
        reconstructSnapshot: async () => { throw new Error('must not reconstruct'); },
        commitMetadata: async () => { throw new Error('must not commit'); },
        clearMarker: async () => { cleared = true; },
        isAncestor: async (ancestor, descendant) => ancestor === 'snap-next' && descendant === 'snap-descendant',
    });
    assert.equal(result.action, 'stale');
    assert.equal(cleared, true);
});

test('WAL recovery rejects a parent pointer whose recorded sequence disagrees', () => {
    const marker = createPendingSnapshotCommit({
        chatId: 'chat-a',
        snapshot: deltaSnapshot({ parentSequence: 10 }),
        expectedParentSnapshotId: 'snap-parent',
        expectedParentSequence: 10,
    });
    const result = resolvePendingSnapshotCommit(marker, {
        ownerChatId: 'chat-a',
        snapshotId: 'snap-parent',
        snapshotSequence: 9,
    }, 'chat-a');
    assert.equal(result.action, 'conflict');
});
