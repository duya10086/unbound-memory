import { createProvenanceIndex } from './provenance.js';

const ACTIVE_KNOWLEDGE_CHANNELS = new Set(['told', 'overheard', 'read', 'shown', 'inferred']);

function isExpired(record, now) {
    if (!record?.expiresAt) return false;
    const expiresAt = Date.parse(record.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= now;
}

function activeKnowledge(records, now, index) {
    const all = Array.isArray(records) ? records : [];
    const projectionIndex = index;
    return [...projectionIndex.latestByLogicalId.values()].filter(record =>
        record.recordType === 'knowledge'
        && !projectionIndex.retractedIds.has(record.recordId)
        && record.visibility === 'character_scoped'
        && !isExpired(record, now)
        && typeof record.subjectId === 'string'
        && record.subjectId.trim());
}

/**
 * Resolve only explicit knowledge-transfer provenance. A source message reference
 * alone is not evidence that one character told another character something.
 */
export function projectKnowledgeTransfers(records, options = {}) {
    const now = options.now ?? Date.now();
    const all = Array.isArray(records) ? records : [];
    const projectionIndex = options.provenanceIndex ?? createProvenanceIndex(all);
    const recipients = activeKnowledge(all, now, projectionIndex);
    const recordsById = projectionIndex.byId;
    const retractedIds = projectionIndex.retractedIds;
    const latestLiveByLogicalId = projectionIndex.latestByLogicalId;
    const transfers = [];
    for (const recipient of recipients) {
        for (const ref of Array.isArray(recipient.sourceRefs) ? recipient.sourceRefs : []) {
            if (!ref || typeof ref.recordId !== 'string' || !ref.recordId.trim()) continue;
            const source = recordsById.get(ref.recordId);
            const fromCharacterId = typeof ref.fromCharacterId === 'string' ? ref.fromCharacterId.trim() : '';
            const channel = typeof ref.channel === 'string' ? ref.channel.trim() : '';
            if (!source || source.recordType !== 'knowledge' || source.visibility !== 'character_scoped') continue;
            if (!fromCharacterId || source.subjectId !== fromCharacterId || !ACTIVE_KNOWLEDGE_CHANNELS.has(channel)) continue;
            if (fromCharacterId === recipient.subjectId) continue;
            if (ref.toCharacterId != null && ref.toCharacterId !== recipient.subjectId) continue;
            const sourceRetracted = Boolean(source.retracted || retractedIds.has(source.recordId));
            const latestSource = latestLiveByLogicalId.get(source.logicalId ?? source.recordId) ?? source;
            transfers.push({
                sourceRecordId: source.recordId,
                sourceSuperseded: !sourceRetracted && latestSource.recordId !== source.recordId,
                sourceLatestRecordId: latestSource.recordId,
                sourceLatestRecordType: latestSource.recordType,
                sourceLatestRetracted: retractedIds.has(latestSource.recordId),
                recipientRecordId: recipient.recordId,
                fromCharacterId,
                toCharacterId: recipient.subjectId,
                channel,
                sourceTruthStatus: source.truthStatus ?? 'unknown',
                sourceRetracted,
                recipientTruthStatus: recipient.truthStatus ?? 'unknown',
                sourceKnowledgeStatus: source.knowledgeStatus ?? 'unknown',
                recipientKnowledgeStatus: recipient.knowledgeStatus ?? 'unknown',
                proposition: String(recipient.proposition ?? ''),
                sourceProposition: String(source.proposition ?? ''),
                statusDiffers: (source.truthStatus ?? 'unknown') !== (recipient.truthStatus ?? 'unknown'),
                seq: recipient.seq ?? 0,
            });
        }
    }
    return transfers.sort((a, b) => a.seq - b.seq);
}
