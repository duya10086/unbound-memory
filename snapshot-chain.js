import { rebuildStateIndex } from './memory-core.js';

const clone = value => structuredClone(value);

export function makeBaseSnapshot(db, snapshotId, createdAt = new Date().toISOString()) {
    return {
        kind: 'base', snapshotId, chatId: db.chatId, sequence: db.sequence,
        depth: 0, branchId: db.activeBranchId, createdAt, database: clone(db),
    };
}

export function makeDeltaSnapshot(db, options) {
    const { snapshotId, parentSnapshotId, parentSequence = 0, parentDepth = 0, createdAt = new Date().toISOString() } = options;
    if (!parentSnapshotId) throw new Error('delta snapshot requires parentSnapshotId');
    return {
        kind: 'delta', snapshotId, parentSnapshotId, chatId: db.chatId,
        sequence: db.sequence, depth: parentDepth + 1,
        branchId: db.activeBranchId, activeBranchId: db.activeBranchId,
        createdAt,
        ledgerAppend: db.ledger.filter(entry => entry.seq > parentSequence),
        journalAppend: db.journal.filter(entry => entry.seq > parentSequence),
        recordsUpsert: Object.values(db.records).filter(record => (record.seq ?? 0) > parentSequence),
        branches: clone(db.branches),
        pending: clone(db.pending),
        parentSession: clone(db.parentSession),
    };
}

/**
 * Replays nodes ordered newest -> oldest, ending with one full base snapshot.
 * Each delta is immutable and contains only additions since parentSequence plus
 * small replaceable projections (branches and pending review state).
 */
export function replaySnapshotChain(newestToOldest) {
    if (!Array.isArray(newestToOldest) || !newestToOldest.length) throw new Error('snapshot chain is empty');
    const base = newestToOldest.at(-1);
    if (base?.kind !== 'base' || !base.database || !base.snapshotId) throw new Error('snapshot chain has no valid base snapshot');
    const db = clone(base.database);
    let parent = base;
    for (const node of newestToOldest.slice(0, -1).reverse()) {
        if (node.kind !== 'delta' || !node.snapshotId) throw new Error('invalid snapshot node kind');
        if (node.parentSnapshotId !== parent.snapshotId) throw new Error('snapshot chain parent pointer mismatch');
        if (!Number.isInteger(node.sequence) || node.sequence < (parent.sequence ?? 0)) {
            throw new Error('snapshot chain sequence moved backwards');
        }
        if (node.chatId !== db.chatId && node.parentSession?.chatId !== db.chatId) {
            // Session forks deliberately change chatId; their delta carries parentSession.
            if (!node.parentSession?.chatId) throw new Error('snapshot chain chat identity mismatch');
        }
        db.ledger.push(...(node.ledgerAppend ?? []));
        db.journal.push(...(node.journalAppend ?? []));
        for (const record of node.recordsUpsert ?? []) db.records[record.recordId] = record;
        db.branches = clone(node.branches ?? db.branches);
        db.activeBranchId = node.activeBranchId ?? db.activeBranchId;
        db.pending = clone(node.pending ?? db.pending);
        db.sequence = node.sequence ?? db.sequence;
        db.chatId = node.chatId ?? db.chatId;
        db.parentSession = node.parentSession ?? db.parentSession;
        db.updatedAt = node.createdAt ?? db.updatedAt;
        parent = node;
    }
    rebuildStateIndex(db, db.chatId, db.activeBranchId);
    return db;
}
