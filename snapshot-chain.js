import { rebuildStateIndex } from './memory-core.js';

const clone = value => structuredClone(value);

export function makeBaseSnapshot(db, snapshotId, createdAt = new Date().toISOString(), options = {}) {
    return {
        kind: 'base', snapshotId, chatId: db.chatId, sequence: db.sequence,
        depth: 0, branchId: db.activeBranchId, createdAt,
        // The normal public path owns its data. The persistence path may pass
        // an already detached save-queue snapshot and avoid cloning it twice.
        database: options.databaseIsDetached ? db : clone(db),
    };
}

const sequenceArrayCache = new WeakMap();

function isMonotonicSequenceArray(array, length) {
    let cached = sequenceArrayCache.get(array);
    if (cached?.invalid) return false;
    if (cached && cached.checkedLength > length) {
        sequenceArrayCache.set(array, { invalid: true, valid: false, checkedLength: length });
        return false;
    }
    if (cached?.checkedLength > 0
        && (array[cached.checkedLength - 1] !== cached.lastEntry
            || array[cached.checkedLength - 1]?.seq !== cached.lastSequence)) {
        sequenceArrayCache.set(array, { invalid: true, valid: false, checkedLength: length });
        return false;
    }
    let previous = cached?.lastSequence ?? 0;
    let start = cached?.checkedLength ?? 0;
    if (!cached) {
        previous = 0;
        start = 0;
    }
    for (let index = start; index < length; index++) {
        const sequence = array[index]?.seq;
        if (!Number.isSafeInteger(sequence) || sequence <= previous) {
            sequenceArrayCache.set(array, { invalid: true, valid: false, checkedLength: length });
            return false;
        }
        previous = sequence;
    }
    sequenceArrayCache.set(array, {
        valid: true,
        checkedLength: length,
        lastSequence: previous,
        lastEntry: length > 0 ? array[length - 1] : null,
    });
    return true;
}

function firstSequenceAfter(array, length, sequence) {
    let low = 0;
    let high = length;
    while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (array[middle].seq <= sequence) low = middle + 1;
        else high = middle;
    }
    return low;
}

function appendTail(snapshotArray, sourceArray, sourceLength, parentSequence) {
    if (!sourceArray || !Number.isSafeInteger(sourceLength) || sourceLength < 0
        || sourceLength !== snapshotArray.length || sourceArray.length < sourceLength
        || !isMonotonicSequenceArray(sourceArray, sourceLength)) {
        return snapshotArray.filter(entry => entry.seq > parentSequence);
    }
    const start = firstSequenceAfter(sourceArray, sourceLength, parentSequence);
    return snapshotArray.slice(start);
}

function recordsForDelta(db, journalAppend, parentSequence) {
    const recordIds = [];
    let needsLegacyFallback = false;
    for (const entry of journalAppend) {
        const operation = entry?.operation;
        if (!operation || typeof operation.op !== 'string') continue;
        let recordId = null;
        if (operation.op === 'add_record' || operation.op === 'supersede_record'
            || operation.op === 'append_archive') {
            recordId = operation.data?.recordId ?? null;
            if (!recordId) needsLegacyFallback = true;
        } else if (operation.op === 'retract_record') {
            // Older journal entries predate tombstoneRecordId; use the safe
            // full scan for those deltas so historical data remains complete.
            recordId = operation.tombstoneRecordId ?? null;
            if (!recordId) needsLegacyFallback = true;
        } else if (!['add_record', 'supersede_record', 'append_archive'].includes(operation.op)) {
            needsLegacyFallback = true;
        }
        if (recordId) {
            if (!db.records[recordId] || (db.records[recordId].seq ?? 0) <= parentSequence) {
                needsLegacyFallback = true;
            } else {
                recordIds.push(recordId);
            }
        }
    }
    if (needsLegacyFallback) {
        return Object.values(db.records).filter(record => (record.seq ?? 0) > parentSequence);
    }
    return recordIds.map(recordId => db.records[recordId]);
}

export function makeDeltaSnapshot(db, options, sourceIndex = null) {
    const { snapshotId, parentSnapshotId, parentSequence = 0, parentDepth = 0, createdAt = new Date().toISOString() } = options;
    if (!parentSnapshotId) throw new Error('delta snapshot requires parentSnapshotId');
    const ledgerAppend = appendTail(db.ledger, sourceIndex?.ledger, sourceIndex?.ledgerLength, parentSequence);
    const journalAppend = appendTail(db.journal, sourceIndex?.journal, sourceIndex?.journalLength, parentSequence);
    return {
        kind: 'delta', snapshotId, parentSnapshotId, chatId: db.chatId,
        sequence: db.sequence, depth: parentDepth + 1,
        parentSequence,
        branchId: db.activeBranchId, activeBranchId: db.activeBranchId,
        createdAt,
        ledgerAppend,
        journalAppend,
        recordsUpsert: recordsForDelta(db, journalAppend, parentSequence),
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
export function assertSnapshotStorageIdentity(snapshot, expectedSnapshotId) {
    if (!snapshot || snapshot.snapshotId !== expectedSnapshotId) {
        throw new Error('继承快照 ID 与存储键不匹配');
    }
    return snapshot;
}

export function replaySnapshotChain(newestToOldest) {
    if (!Array.isArray(newestToOldest) || !newestToOldest.length) throw new Error('snapshot chain is empty');
    const ids = new Set();
    for (let index = 0; index < newestToOldest.length; index++) {
        const node = newestToOldest[index];
        if (!node || typeof node.snapshotId !== 'string' || !node.snapshotId) throw new Error('snapshot ID is missing');
        if (ids.has(node.snapshotId)) throw new Error('snapshot chain contains a cycle or duplicate node');
        ids.add(node.snapshotId);
        if (!Number.isSafeInteger(node.sequence) || node.sequence < 0) throw new Error('invalid snapshot sequence');
        if (index < newestToOldest.length - 1) {
            const parent = newestToOldest[index + 1];
            if (node.kind !== 'delta' || !node.parentSnapshotId) throw new Error('invalid snapshot node kind');
            if (node.parentSnapshotId !== parent?.snapshotId) throw new Error('snapshot parent pointer mismatch');
            if (node.chatId !== parent.chatId) throw new Error('snapshot chain chat identity mismatch');
            if (node.sequence < parent.sequence) throw new Error('snapshot sequence moved backwards');
            if (node.parentSequence != null && node.parentSequence !== parent.sequence) throw new Error('snapshot parent sequence mismatch');
            const parentSequence = node.parentSequence ?? parent.sequence;
            for (const entry of [...(node.ledgerAppend ?? []), ...(node.journalAppend ?? [])]) {
                if (!Number.isSafeInteger(entry?.seq) || entry.seq <= parentSequence || entry.seq > node.sequence) {
                    throw new Error('snapshot append entry is outside its sequence range');
                }
            }
            for (const record of node.recordsUpsert ?? []) {
                if (!record?.recordId || record.chatId !== node.chatId ||
                    !Number.isSafeInteger(record.seq) || record.seq <= parentSequence || record.seq > node.sequence) {
                    throw new Error('snapshot record is outside its identity or sequence range');
                }
            }
        } else if (node.kind !== 'base' || !node.database) {
            throw new Error('snapshot chain has no base snapshot');
        }
    }
    const base = newestToOldest.at(-1);
    const db = clone(base.database);
    const seenOperationSequences = new Set();
    for (const entry of [...(db.ledger ?? []), ...(db.journal ?? [])]) {
        if (!Number.isSafeInteger(entry?.seq) || seenOperationSequences.has(entry.seq)) {
            throw new Error('base snapshot contains duplicate or invalid operation sequences');
        }
        seenOperationSequences.add(entry.seq);
    }
    if (base.chatId !== db.chatId || base.sequence !== db.sequence ||
        (base.branchId && base.branchId !== db.activeBranchId)) {
        throw new Error('base snapshot metadata does not match its database');
    }
    for (const node of newestToOldest.slice(0, -1).reverse()) {
        const appendedEntries = [...(node.ledgerAppend ?? []), ...(node.journalAppend ?? [])];
        for (const entry of appendedEntries) {
            if (seenOperationSequences.has(entry.seq)) throw new Error('snapshot chain contains duplicate operation sequences');
            seenOperationSequences.add(entry.seq);
        }
        db.ledger.push(...(node.ledgerAppend ?? []));
        db.journal.push(...(node.journalAppend ?? []));
        for (const record of node.recordsUpsert ?? []) db.records[record.recordId] = record;
        db.branches = clone(node.branches ?? db.branches);
        db.activeBranchId = node.activeBranchId ?? db.activeBranchId;
        db.pending = clone(node.pending ?? db.pending);
        db.sequence = node.sequence;
        db.updatedAt = node.createdAt ?? db.updatedAt;
    }
    if (!db.branches?.[db.activeBranchId]) throw new Error('restored snapshot points to an unknown active branch');
    rebuildStateIndex(db, db.chatId, db.activeBranchId);
    return db;
}
