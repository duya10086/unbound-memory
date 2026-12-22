const STATE_LAYERS = new Set(['stable', 'adaptive', 'context']);
const currentProjectionCache = new WeakMap();

function isExpired(record, now) {
    if (!record.expiresAt) return false;
    const expiresAt = Date.parse(record.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= now;
}

/**
 * Project the existing state records into a character-oriented view.
 * This is a read-only projection: it does not mutate or persist the database.
 */
export function projectCharacterStates(records, options = {}) {
    const now = options.now ?? Date.now();
    const all = Array.isArray(records) ? records : [];
    if (options.currentProjection === true) {
        const cached = currentProjectionCache.get(all);
        if (cached && now < cached.validUntil) return cached.value;
    }
    let currentRecords;
    let retracted;
    if (options.currentProjection === true) {
        // getLiveStateView() already resolves branch visibility, logical versions,
        // and retractions. Avoid rebuilding those indexes for the prompt path.
        currentRecords = all;
        retracted = null;
    } else {
        retracted = new Set(all.filter(record => record?.retracted && record.retracts).map(record => record.retracts));
        const latest = new Map();
        for (const record of all) {
            if (!record || record.retracted) continue;
            const key = record.logicalId ?? record.recordId;
            if (!key) continue;
            const previous = latest.get(key);
            if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(key, record);
        }
        currentRecords = [...latest.values()];
    }

    const characters = new Map();
    for (const record of currentRecords) {
        // Supersession replaces the logical record globally, even when its type changes.
        if (record.recordType !== 'state' || (retracted?.has(record.recordId)) || record.visibility === 'system_only' || isExpired(record, now)) continue;
        const characterId = typeof record.subjectId === 'string' && record.subjectId.trim()
            ? record.subjectId.trim()
            : '未归属人物';
        if (!characters.has(characterId)) {
            characters.set(characterId, {
                characterId,
                stable: [],
                adaptive: [],
                context: [],
                unclassified: [],
            });
        }
        const layer = STATE_LAYERS.has(record.stateLayer) ? record.stateLayer : 'unclassified';
        characters.get(characterId)[layer].push({
            recordId: record.recordId,
            logicalId: record.logicalId ?? record.recordId,
            stateKey: typeof record.stateKey === 'string' && record.stateKey.trim() ? record.stateKey.trim() : '未分类状态',
            stateValue: typeof record.stateValue === 'string' && record.stateValue.trim()
                ? record.stateValue.trim()
                : String(record.proposition ?? ''),
            proposition: String(record.proposition ?? ''),
            truthStatus: record.truthStatus ?? 'unknown',
            confidence: record.confidence ?? null,
            knowledgeStatus: record.knowledgeStatus ?? 'unknown',
            actorControl: record.actorControl ?? 'unknown',
            visibility: record.visibility ?? 'author_only',
            expiresAt: record.expiresAt ?? null,
            sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
            seq: record.seq ?? 0,
        });
    }

    const projected = [...characters.values()]
        .map(character => {
            for (const layer of [...STATE_LAYERS, 'unclassified']) {
                character[layer].sort((a, b) => a.seq - b.seq);
            }
            return character;
        })
        .sort((a, b) => a.characterId.localeCompare(b.characterId, 'zh-CN'));

    if (options.currentProjection === true) {
        let validUntil = Infinity;
        for (const record of currentRecords) {
            if (!record?.expiresAt) continue;
            const expiresAt = Date.parse(record.expiresAt);
            if (Number.isFinite(expiresAt) && expiresAt > now && expiresAt < validUntil) {
                validUntil = expiresAt;
            }
        }
        currentProjectionCache.set(all, { value: projected, validUntil });
    }
    return projected;
}
