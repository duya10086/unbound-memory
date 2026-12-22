/**
 * Build a reusable lookup for one branch-visible record revision.
 * The caller can cache this index until the memory journal changes.
 */
export function createProjectionContextIndex(branchVisibleRecords) {
    const records = Array.isArray(branchVisibleRecords) ? branchVisibleRecords : [];
    const byId = new Map();
    const byLogicalId = new Map();
    for (const record of records) {
        if (!record?.recordId) continue;
        byId.set(record.recordId, record);
        const logicalId = record.logicalId ?? record.recordId;
        if (!byLogicalId.has(logicalId)) byLogicalId.set(logicalId, []);
        byLogicalId.get(logicalId).push(record);
    }
    return { records, byId, byLogicalId };
}

/**
 * Expand a bounded retrieval result with the branch-visible records required
 * to resolve its explicit provenance links. This keeps the generic retrieval
 * section bounded while allowing specialized projections to explain historical
 * transfers, evidence, and goal/event dependencies.
 */
export function buildProjectionContextRecords(selectedRecords, branchVisibleRecords, invalidatedRecordIds = new Set()) {
    const selected = Array.isArray(selectedRecords) ? selectedRecords : [];
    const index = Array.isArray(branchVisibleRecords)
        ? createProjectionContextIndex(branchVisibleRecords)
        : branchVisibleRecords;
    const byId = index?.byId instanceof Map ? index.byId : new Map();
    const byLogicalId = index?.byLogicalId instanceof Map ? index.byLogicalId : new Map();
    const invalidated = invalidatedRecordIds instanceof Set ? invalidatedRecordIds : new Set();
    const result = new Map();

    for (const record of selected) {
        if (record?.recordId && !invalidated.has(record.recordId)) result.set(record.recordId, record);
    }

    const referencedIds = new Set();
    for (const record of result.values()) {
        for (const ref of Array.isArray(record.sourceRefs) ? record.sourceRefs : []) {
            if (typeof ref?.recordId === 'string' && ref.recordId) referencedIds.add(ref.recordId);
        }
    }
    if (!referencedIds.size) return [...result.values()];

    for (const recordId of referencedIds) {
        const referenced = byId.get(recordId);
        if (!referenced) continue;
        const logicalId = referenced.logicalId ?? referenced.recordId;
        const related = byLogicalId.get(logicalId) ?? [referenced];
        for (const record of related) {
            if (!record?.recordId || invalidated.has(record.recordId)
                || (record.retracted && invalidated.has(record.retracts))) continue;
            result.set(record.recordId, record);
        }
    }

    return [...result.values()];
}
