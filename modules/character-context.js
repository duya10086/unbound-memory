function isExpired(record, now) {
    if (!record?.expiresAt) return false;
    const expiresAt = Date.parse(record.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= now;
}

function latestRecords(records, recordType, now) {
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
    // Supersession changes the logical record, not just its projection category.
    // Select the latest version globally before filtering to this projection.
    return [...latest.values()].filter(record =>
        record.recordType === recordType
        && !retracted.has(record.recordId)
        && record.visibility !== 'system_only'
        && !isExpired(record, now));
}

/**
 * Project directional relationship records. A -> B and B -> A remain
 * independent; this function never invents a reciprocal relationship.
 */
export function projectCharacterRelations(records, options = {}) {
    const now = options.now ?? Date.now();
    const all = Array.isArray(records) ? records : [];
    const recordsById = new Map(all.filter(record => record?.recordId).map(record => [record.recordId, record]));
    const retractedIds = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
    return latestRecords(all, 'relation', now)
        .filter(record => typeof record.subjectId === 'string' && record.subjectId.trim()
            && typeof record.objectId === 'string' && record.objectId.trim())
        .map(record => ({
            recordId: record.recordId,
            logicalId: record.logicalId ?? record.recordId,
            fromCharacterId: record.subjectId.trim(),
            toCharacterId: record.objectId.trim(),
            proposition: String(record.proposition ?? ''),
            truthStatus: record.truthStatus ?? 'unknown',
            knowledgeStatus: record.knowledgeStatus ?? 'unknown',
            actorControl: record.actorControl ?? 'unknown',
            visibility: record.visibility ?? 'author_only',
            confidence: record.confidence ?? null,
            sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
            evidence: (Array.isArray(record.sourceRefs) ? record.sourceRefs : [])
                .filter(ref => ref && typeof ref.recordId === 'string' && ['caused_by', 'evidence'].includes(ref.role))
                .map(ref => {
                    const source = recordsById.get(ref.recordId);
                    const resolved = Boolean(source && source.recordType === 'event' && source.visibility !== 'system_only');
                    return {
                        recordId: ref.recordId,
                        role: ref.role,
                        resolved,
                        retracted: Boolean(source && (source.retracted || retractedIds.has(source.recordId))),
                        proposition: resolved ? String(source.proposition ?? '') : '',
                        truthStatus: resolved ? (source.truthStatus ?? 'unknown') : 'unknown',
                        actorControl: resolved ? (source.actorControl ?? 'unknown') : 'unknown',
                    };
                }),
            seq: record.seq ?? 0,
        }))
        .sort((a, b) => a.seq - b.seq);
}

/**
 * Project knowledge by the character who holds it (subjectId), not by the
 * person or event the knowledge is about (objectId). Rumors and guesses keep
 * their epistemic labels and are never promoted to facts.
 */
export function projectCharacterKnowledge(records, options = {}) {
    const now = options.now ?? Date.now();
    const characters = new Map();
    const latest = latestRecords(records, 'knowledge', now);
    for (const record of latest) {
        const knower = typeof record.subjectId === 'string' && record.subjectId.trim()
            ? record.subjectId.trim()
            : null;
        if (!knower || record.visibility !== 'character_scoped') continue;
        if (!characters.has(knower)) characters.set(knower, { characterId: knower, knownItems: [] });
        characters.get(knower).knownItems.push({
            recordId: record.recordId,
            logicalId: record.logicalId ?? record.recordId,
            about: typeof record.objectId === 'string' && record.objectId.trim() ? record.objectId.trim() : null,
            proposition: String(record.proposition ?? ''),
            truthStatus: record.truthStatus ?? 'unknown',
            knowledgeStatus: record.knowledgeStatus ?? 'unknown',
            actorControl: record.actorControl ?? 'unknown',
            visibility: record.visibility ?? 'character_scoped',
            confidence: record.confidence ?? null,
            sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
            seq: record.seq ?? 0,
        });
    }
    return [...characters.values()]
        .map(character => {
            character.knownItems.sort((a, b) => a.seq - b.seq);
            return character;
        })
        .sort((a, b) => a.characterId.localeCompare(b.characterId, 'zh-CN'));
}

const GOAL_STATUSES = new Set(['active', 'blocked', 'paused', 'completed', 'abandoned']);

export function projectCharacterGoals(records, options = {}) {
    const now = options.now ?? Date.now();
    const all = Array.isArray(records) ? records : [];
    const recordsById = new Map(all.filter(record => record?.recordId).map(record => [record.recordId, record]));
    const retractedIds = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
    const characters = new Map();
    for (const record of latestRecords(all, 'goal', now)) {
        const owner = typeof record.subjectId === 'string' && record.subjectId.trim()
            ? record.subjectId.trim()
            : null;
        if (!owner) continue;
        const goalStatus = GOAL_STATUSES.has(record.goalStatus) ? record.goalStatus : 'unknown';
        // Closed goals remain available as ordinary historical retrieval records,
        // but do not occupy the current-goal prompt section.
        if (goalStatus === 'completed' || goalStatus === 'abandoned') continue;
        if (!characters.has(owner)) characters.set(owner, { characterId: owner, goals: [] });
        characters.get(owner).goals.push({
            recordId: record.recordId,
            logicalId: record.logicalId ?? record.recordId,
            target: typeof record.objectId === 'string' && record.objectId.trim() ? record.objectId.trim() : null,
            proposition: String(record.proposition ?? ''),
            goalStatus,
            truthStatus: record.truthStatus ?? 'unknown',
            knowledgeStatus: record.knowledgeStatus ?? 'unknown',
            confidence: record.confidence ?? null,
            actorControl: record.actorControl ?? 'unknown',
            visibility: record.visibility ?? 'author_only',
            sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
            links: (Array.isArray(record.sourceRefs) ? record.sourceRefs : [])
                .filter(ref => ref && typeof ref.recordId === 'string'
                    && ['conflicts_with', 'supports', 'depends_on', 'blocks'].includes(ref.role))
                .map(ref => {
                    const source = recordsById.get(ref.recordId);
                    const resolved = Boolean(source && source.recordType === 'goal' && source.visibility !== 'system_only');
                    return {
                        recordId: ref.recordId,
                        role: ref.role,
                        resolved,
                        retracted: Boolean(source && (source.retracted || retractedIds.has(source.recordId))),
                        goalStatus: resolved && GOAL_STATUSES.has(source.goalStatus) ? source.goalStatus : 'unknown',
                        proposition: resolved ? String(source.proposition ?? '') : '',
                    };
                }),
            seq: record.seq ?? 0,
        });
    }
    return [...characters.values()]
        .map(character => {
            character.goals.sort((a, b) => a.seq - b.seq);
            return character;
        })
        .sort((a, b) => a.characterId.localeCompare(b.characterId, 'zh-CN'));
}
