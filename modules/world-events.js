const EVENT_STATUSES = new Set(['planned', 'active', 'paused', 'resolved', 'cancelled']);

function isExpired(record, now) {
    if (!record?.expiresAt) return false;
    const expiresAt = Date.parse(record.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= now;
}

function latestEvents(records, now) {
    const all = Array.isArray(records) ? records : [];
    const retracted = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
    const latest = new Map();
    for (const record of all) {
        if (!record || record.retracted) continue;
        const key = record.logicalId ?? record.recordId;
        if (!key) continue;
        const previous = latest.get(key);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(key, record);
    }
    return [...latest.values()].filter(record =>
        record.recordType === 'event'
        && !retracted.has(record.recordId)
        && record.visibility !== 'system_only'
        && !isExpired(record, now));
}

/**
 * Project only ongoing or planned world events. Resolved/cancelled events stay
 * available in ordinary retrieval when relevant, but do not crowd current context.
 */
export function projectWorldEvents(records, options = {}) {
    const now = options.now ?? Date.now();
    const all = Array.isArray(records) ? records : [];
    const recordsById = new Map(all.filter(record => record?.recordId).map(record => [record.recordId, record]));
    const retractedIds = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
    return latestEvents(all, now)
        .map(record => ({
            recordId: record.recordId,
            logicalId: record.logicalId ?? record.recordId,
            proposition: String(record.proposition ?? ''),
            eventStatus: EVENT_STATUSES.has(record.eventStatus) ? record.eventStatus : 'unknown',
            subjectId: typeof record.subjectId === 'string' && record.subjectId.trim() ? record.subjectId.trim() : null,
            objectId: typeof record.objectId === 'string' && record.objectId.trim() ? record.objectId.trim() : null,
            location: typeof record.location === 'string' && record.location.trim() ? record.location.trim() : null,
            participants: Array.isArray(record.participants) ? record.participants.filter(x => typeof x === 'string' && x.trim()).slice(0, 12) : [],
            truthStatus: record.truthStatus ?? 'unknown',
            knowledgeStatus: record.knowledgeStatus ?? 'unknown',
            confidence: record.confidence ?? null,
            actorControl: record.actorControl ?? 'unknown',
            visibility: record.visibility ?? 'author_only',
            sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
            links: (Array.isArray(record.sourceRefs) ? record.sourceRefs : [])
                .filter(ref => ref && typeof ref.recordId === 'string' && ['caused_by', 'leads_to', 'depends_on', 'blocks', 'blocks_goal', 'advances_goal'].includes(ref.role))
                .map(ref => {
                    const source = recordsById.get(ref.recordId);
                    const sourceType = ['blocks_goal', 'advances_goal'].includes(ref.role) ? 'goal' : 'event';
                    const resolved = Boolean(source && source.recordType === sourceType && source.visibility !== 'system_only');
                    return {
                        recordId: ref.recordId,
                        role: ref.role,
                        sourceType,
                        resolved,
                        retracted: Boolean(source && (source.retracted || retractedIds.has(source.recordId))),
                        proposition: resolved ? String(source.proposition ?? '') : '',
                        eventStatus: resolved && sourceType === 'event' && EVENT_STATUSES.has(source.eventStatus) ? source.eventStatus : 'unknown',
                        goalStatus: resolved && sourceType === 'goal' ? (source.goalStatus ?? 'unknown') : 'unknown',
                    };
                }),
            seq: record.seq ?? 0,
        }))
        .filter(event => ['planned', 'active', 'paused'].includes(event.eventStatus))
        .sort((a, b) => a.seq - b.seq);
}
