import { rebuildStateIndex, validateDatabaseForImport } from './memory-core.js';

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
    const captured = Array.isArray(snapshotArray) && Number.isSafeInteger(sourceLength) && sourceLength >= 0
        ? snapshotArray.slice(0, sourceLength)
        : [];
    if (!Array.isArray(snapshotArray) || !sourceArray
        || !Number.isSafeInteger(sourceLength) || sourceLength < 0
        || snapshotArray.length < sourceLength || sourceArray.length < sourceLength
        || !isMonotonicSequenceArray(sourceArray, sourceLength)) {
        return captured.filter(entry => entry.seq > parentSequence);
    }
    const start = firstSequenceAfter(sourceArray, sourceLength, parentSequence);
    return captured.slice(start);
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
        } else {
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
        return Object.values(db.records).filter(record =>
            (record.seq ?? 0) > parentSequence && (record.seq ?? 0) <= db.sequence);
    }
    return recordIds.map(recordId => db.records[recordId]);
}

export function makeDeltaSnapshot(db, options, sourceIndex = null) {
    const {
        snapshotId, parentSnapshotId, parentSequence = 0, parentDepth = 0,
        createdAt = new Date().toISOString(), snapshotDataIsDetached = false,
        includeBranches = true, includePending = true, includeParentSession = true,
    } = options;
    if (!parentSnapshotId) throw new Error('delta snapshot requires parentSnapshotId');
    const ledgerAppend = appendTail(db.ledger, sourceIndex?.ledger, sourceIndex?.ledgerLength, parentSequence);
    const journalAppend = appendTail(db.journal, sourceIndex?.journal, sourceIndex?.journalLength, parentSequence);
    const snapshot = {
        kind: 'delta', snapshotId, parentSnapshotId, chatId: db.chatId,
        sequence: db.sequence, depth: parentDepth + 1,
        parentSequence,
        branchId: db.activeBranchId, activeBranchId: db.activeBranchId,
        createdAt,
        ledgerAppend,
        journalAppend,
        recordsUpsert: recordsForDelta(db, journalAppend, parentSequence),
    };
    // Replaceable projections are included only when their runtime revision
    // changes. Older snapshots without these fields continue replaying by
    // inheriting the previous node's value.
    if (includeBranches) snapshot.branches = snapshotDataIsDetached ? db.branches : clone(db.branches);
    if (includePending) snapshot.pending = snapshotDataIsDetached ? db.pending : clone(db.pending);
    if (includeParentSession) snapshot.parentSession = snapshotDataIsDetached ? db.parentSession : clone(db.parentSession);
    return snapshot;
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

function validateSnapshotEntries(entries, maxSequence, label, minExclusive = 0) {
    if (!Array.isArray(entries)) throw new Error(`${label} is not an array`);
    let previousSequence = minExclusive;
    for (const entry of entries) {
        if (!Number.isSafeInteger(entry?.seq) || entry.seq <= minExclusive || entry.seq > maxSequence) {
            throw new Error(`${label} contains an entry outside its sequence range`);
        }
        if (entry.seq <= previousSequence) {
            throw new Error(`${label} sequence order is not strictly increasing`);
        }
        previousSequence = entry.seq;
    }
}

function assertNoSequenceOverlap(ledger, journal) {
    let ledgerIndex = 0;
    let journalIndex = 0;
    while (ledgerIndex < ledger.length && journalIndex < journal.length) {
        const ledgerSequence = ledger[ledgerIndex].seq;
        const journalSequence = journal[journalIndex].seq;
        if (ledgerSequence === journalSequence) {
            throw new Error('snapshot chain contains duplicate operation sequences');
        }
        if (ledgerSequence < journalSequence) ledgerIndex++;
        else journalIndex++;
    }
}

function validateBaseSnapshot(base) {
    const db = base.database;
    if (!db || typeof db !== 'object' || Array.isArray(db)
        || typeof db.chatId !== 'string' || !db.chatId
        || !Number.isSafeInteger(db.sequence) || db.sequence < 0
        || !Array.isArray(db.ledger) || !Array.isArray(db.journal)
        || !db.records || typeof db.records !== 'object' || Array.isArray(db.records)) {
        throw new Error('base snapshot database structure is invalid');
    }
    if (base.chatId !== db.chatId || base.sequence !== db.sequence
        || (base.branchId && base.branchId !== db.activeBranchId)) {
        throw new Error('base snapshot metadata does not match its database');
    }
    validateSnapshotEntries(db.ledger, db.sequence, 'base ledger');
    validateSnapshotEntries(db.journal, db.sequence, 'base journal');
    assertNoSequenceOverlap(db.ledger, db.journal);
    validateDatabaseForImport(db);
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
            if (!Array.isArray(node.ledgerAppend) || !Array.isArray(node.journalAppend)
                || !Array.isArray(node.recordsUpsert)) {
                throw new Error('delta snapshot append structures are invalid');
            }
            const recordIds = new Set();
            for (const record of node.recordsUpsert) {
                if (!record?.recordId || record.chatId !== node.chatId ||
                    !Number.isSafeInteger(record.seq) || record.seq <= parentSequence || record.seq > node.sequence) {
                    throw new Error('snapshot record is outside its identity or sequence range');
                }
                if (recordIds.has(record.recordId)) throw new Error('delta snapshot contains duplicate record IDs');
                recordIds.add(record.recordId);
            }
            if (node.branches != null && (!node.branches || typeof node.branches !== 'object' || Array.isArray(node.branches))) {
                throw new Error('delta snapshot branch structure is invalid');
            }
            if (node.pending != null && !Array.isArray(node.pending)) {
                throw new Error('delta snapshot pending structure is invalid');
            }
        } else if (node.kind !== 'base' || !node.database) {
            throw new Error('snapshot chain has no base snapshot');
        }
    }

    const base = newestToOldest.at(-1);
    const db = clone(base.database);
    validateBaseSnapshot(base);
    for (let index = newestToOldest.length - 2; index >= 0; index--) {
        const node = newestToOldest[index];
        const parentSequence = node.parentSequence ?? newestToOldest[index + 1].sequence;
        validateSnapshotEntries(node.ledgerAppend, node.sequence, 'delta ledger', parentSequence);
        validateSnapshotEntries(node.journalAppend, node.sequence, 'delta journal', parentSequence);
        assertNoSequenceOverlap(node.ledgerAppend, node.journalAppend);
        db.ledger.push(...node.ledgerAppend);
        db.journal.push(...node.journalAppend);
        for (const record of node.recordsUpsert) {
            if (Object.hasOwn(db.records, record.recordId)) {
                throw new Error('snapshot chain contains duplicate record IDs');
            }
            Object.defineProperty(db.records, record.recordId, {
                value: record, enumerable: true, configurable: true, writable: true,
            });
        }
        if (node.branches != null) db.branches = clone(node.branches);
        db.activeBranchId = node.activeBranchId ?? db.activeBranchId;
        if (node.pending != null) db.pending = clone(node.pending);
        db.parentSession = clone(node.parentSession ?? db.parentSession);
        db.sequence = node.sequence;
        db.updatedAt = node.createdAt ?? db.updatedAt;
    }
    if (!db.branches?.[db.activeBranchId]) throw new Error('restored snapshot points to an unknown active branch');
    validateDatabaseForImport(db);
    rebuildStateIndex(db, db.chatId, db.activeBranchId);
    return db;
}
