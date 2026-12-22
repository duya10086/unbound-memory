import { createProvenanceIndex, resolveProvenanceLink } from './provenance.js';

const EVENT_STATUSES = new Set(['planned', 'active', 'paused', 'resolved', 'cancelled']);

function isExpired(record, now) {
    if (!record?.expiresAt) return false;
    const expiresAt = Date.parse(record.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= now;
}

function latestEvents(records, now, index) {
    const all = Array.isArray(records) ? records : [];
    const projectionIndex = index ?? createProvenanceIndex(all);
    return [...projectionIndex.latestByLogicalId.values()].filter(record =>
        record.recordType === 'event'
        && !projectionIndex.retractedIds.has(record.recordId)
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
    const provenanceIndex = options.provenanceIndex ?? createProvenanceIndex(all);
    return latestEvents(all, now, provenanceIndex)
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
                    const sourceType = ['blocks_goal', 'advances_goal'].includes(ref.role) ? 'goal' : 'event';
                    const link = resolveProvenanceLink(ref, sourceType, provenanceIndex);
                    const source = provenanceIndex.byId.get(ref.recordId);
                    return {
                        ...link,
                        sourceType,
                        eventStatus: link.resolved && sourceType === 'event' && EVENT_STATUSES.has(source.eventStatus) ? source.eventStatus : 'unknown',
                        goalStatus: link.resolved && sourceType === 'goal' ? (source.goalStatus ?? 'unknown') : 'unknown',
                    };
                }),
            seq: record.seq ?? 0,
        }))
        .filter(event => ['planned', 'active', 'paused'].includes(event.eventStatus))
        .sort((a, b) => a.seq - b.seq);
}
