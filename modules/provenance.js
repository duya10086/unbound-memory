/**
 * Shared helpers for resolving explicit record-to-record provenance links.
 * Historical targets stay addressable, while later revisions and retractions
 * are surfaced without silently rewriting the original reference.
 */
export function createProvenanceIndex(records) {
    const all = Array.isArray(records) ? records : [];
    const byId = new Map(all.filter(record => record?.recordId).map(record => [record.recordId, record]));
    const retractedIds = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
    const latestByLogicalId = new Map();
    for (const record of all) {
        if (!record || record.retracted) continue;
        const logicalId = record.logicalId ?? record.recordId;
        if (!logicalId) continue;
        const previous = latestByLogicalId.get(logicalId);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latestByLogicalId.set(logicalId, record);
    }
    return { byId, retractedIds, latestByLogicalId };
}

export function resolveProvenanceLink(ref, expectedType, index) {
    const recordId = typeof ref?.recordId === 'string' ? ref.recordId : '';
    const source = recordId ? index?.byId?.get(recordId) : null;
    const resolved = Boolean(source && source.recordType === expectedType && source.visibility !== 'system_only');
    if (!resolved) {
        return {
            recordId,
            role: ref?.role ?? '',
            resolved: false,
            retracted: false,
            superseded: false,
            sourceStatus: 'unresolved',
            proposition: '',
        };
    }

    const retracted = Boolean(source.retracted || index.retractedIds?.has(source.recordId));
    const latest = index.latestByLogicalId?.get(source.logicalId ?? source.recordId) ?? source;
    const superseded = !retracted && latest.recordId !== source.recordId;
    const latestRecordRetracted = Boolean(index.retractedIds?.has(latest.recordId));
    return {
        recordId,
        role: ref?.role ?? '',
        resolved: true,
        retracted,
        superseded,
        sourceStatus: retracted ? 'retracted' : superseded ? (latestRecordRetracted ? 'superseded_retracted' : 'superseded') : 'current',
        latestRecordRetracted,
        latestRecordId: latest.recordId,
        latestRecordType: latest.recordType,
        proposition: String(source.proposition ?? ''),
        truthStatus: source.truthStatus ?? 'unknown',
        actorControl: source.actorControl ?? 'unknown',
    };
}
