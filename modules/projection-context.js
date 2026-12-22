/**
 * Expand a bounded retrieval result with the branch-visible records required
 * to resolve its explicit provenance links. This keeps the generic retrieval
 * section bounded while allowing specialized projections to explain historical
 * transfers, evidence, and goal/event dependencies.
 */
export function buildProjectionContextRecords(selectedRecords, branchVisibleRecords, invalidatedRecordIds = new Set()) {
    const selected = Array.isArray(selectedRecords) ? selectedRecords : [];
    const visible = Array.isArray(branchVisibleRecords) ? branchVisibleRecords : [];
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

    const referencedLogicalIds = new Set();
    for (const record of visible) {
        if (record?.recordId && referencedIds.has(record.recordId)) {
            const logicalId = record.logicalId ?? record.recordId;
            if (logicalId) referencedLogicalIds.add(logicalId);
        }
    }

    for (const record of visible) {
        if (!record?.recordId || invalidated.has(record.recordId)
            || (record.retracted && invalidated.has(record.retracts))) continue;
        const logicalId = record.logicalId ?? record.recordId;
        if (referencedIds.has(record.recordId) || referencedLogicalIds.has(logicalId)) {
            result.set(record.recordId, record);
        }
    }

    return [...result.values()];
}
