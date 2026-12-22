import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createPendingSnapshotCommit,
    needsSnapshotReconstruction,
    resolvePendingSnapshotCommit,
} from '../core/snapshot-commit.js';

function deltaSnapshot(overrides = {}) {
    return {
        kind: 'delta',
        snapshotId: 'snap-next',
        chatId: 'chat-a',
        sequence: 12,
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
        snapshot: deltaSnapshot(),
        expectedParentSnapshotId: 'snap-parent',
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
