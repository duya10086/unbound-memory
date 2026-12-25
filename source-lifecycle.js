/**
 * Source-version guards for chat-derived memory.
 *
 * A record is only eligible for injection while every source message still
 * exists and still points at the swipe version from which the record was made.
 */
export function resolveSourceSwipeId(source, sourceSequence, sourceRevisions = []) {
    if (!source || !Number.isInteger(source.swipeId) || !Number.isInteger(source.messageIndex)
        || !Number.isInteger(sourceSequence) || !source.contentHash) return source?.swipeId ?? null;
    let swipeId = source.swipeId;
    const revisions = [...(Array.isArray(sourceRevisions) ? sourceRevisions : [])]
        .filter(item => item?.kind === 'swipe_rebase'
            && item.chatId === source.chatId
            && item.messageIndex === source.messageIndex
            && Number.isInteger(item.sequence)
            && sourceSequence <= item.sequence)
        .sort((a, b) => a.sequence - b.sequence);
    for (const revision of revisions) {
        if (revision.fromSwipeId !== swipeId
            || revision.contentHash !== source.contentHash
            || !Number.isInteger(revision.toSwipeId)) continue;
        swipeId = revision.toSwipeId;
    }
    return swipeId;
}

export function canRebaseDeletedSwipe({
    chatId, messageIndex, deletedSwipeId, capturedSwipeId, newSelectedSwipeId,
    capturedContentHash, selectedContentHash,
}) {
    if (typeof chatId !== 'string' || !chatId
        || !Number.isInteger(messageIndex)
        || !Number.isInteger(deletedSwipeId)
        || !Number.isInteger(capturedSwipeId)
        || !Number.isInteger(newSelectedSwipeId)
        || deletedSwipeId >= capturedSwipeId
        || newSelectedSwipeId !== capturedSwipeId - 1
        || !capturedContentHash || !selectedContentHash
        || capturedContentHash !== selectedContentHash) return null;
    return {
        kind: 'swipe_rebase',
        chatId,
        messageIndex,
        fromSwipeId: capturedSwipeId,
        toSwipeId: capturedSwipeId - 1,
        contentHash: capturedContentHash,
    };
}

export function isRecordSourceCurrent(record, chat, chatId, db = null) {
    const sources = [...(record?.sourceRefs ?? [])];

    // Older database versions did not attach the retract operation's source to
    // its tombstone. Recover that provenance from the immutable journal entry.
    if (record?.retracted && db && Number.isInteger(record.seq)) {
        const operation = db.journal?.find(entry =>
            entry.seq === record.seq
            && entry.operation?.op === 'retract_record'
            && entry.operation?.recordId === record.retracts);
        const source = operation?.source;
        if (Number.isInteger(source?.messageIndex)) {
            sources.push({
                chatId: source.chatId ?? chatId,
                messageIndex: source.messageIndex,
                swipeId: source.swipeId ?? null,
                contentHash: source.contentHash ?? null,
            });
        }
    }

    for (const source of sources) {
        if (source?.chatId !== chatId || !Number.isInteger(source.messageIndex)) continue;
        const message = chat?.[source.messageIndex];
        if (!message) return false;
        const selectedSwipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
        const resolvedSwipeId = resolveSourceSwipeId(source, record?.seq, db?.sourceRevisions);
        if (source.swipeId != null && resolvedSwipeId !== selectedSwipeId) return false;
    }
    return true;
}

export function filterRecordsByCurrentSources(records, chat, chatId, db = null) {
    if (!Array.isArray(records)) return [];
    return records.filter(record => isRecordSourceCurrent(record, chat, chatId, db));
}

export function filterRecordsAfterDirtyIndex(records, dirtyIndex) {
    if (!Number.isInteger(dirtyIndex)) return Array.isArray(records) ? records : [];
    return (Array.isArray(records) ? records : []).filter(record =>
        !(record?.sourceRefs ?? []).some(source =>
            Number.isInteger(source?.messageIndex) && source.messageIndex >= dirtyIndex));
}

export function getEarliestDirtyMessageIndex(pending) {
    const indices = (Array.isArray(pending) ? pending : [])
        .filter(item => item?.status !== 'resolved' && Number.isInteger(item.messageIndex))
        .map(item => item.messageIndex);
    return indices.length ? Math.min(...indices) : null;
}

export function hasCapturedSourceTurn(db, { role = 'assistant', messageIndex, swipeId, contentHash }) {
    return (db?.ledger ?? []).some(turn => {
        const resolvedSwipeId = resolveSourceSwipeId({
            chatId: db?.chatId, messageIndex: turn.messageIndex,
            swipeId: turn.swipeId, contentHash: turn.contentHash,
        }, turn.seq, db?.sourceRevisions);
        return turn.role === role
            && turn.messageIndex === messageIndex
            && resolvedSwipeId === swipeId
            && turn.contentHash === contentHash
            && String(turn.source ?? '').startsWith('chat_message_reference');
    });
}

/**
 * Check one journal source against the live chat. A dirty boundary invalidates
 * every source at or after the edited/deleted turn; swipe checks additionally
 * catch alternate generations even when no edit event was emitted.
 */
export function isSourceRefCurrent(source, chat, chatId, dirtyIndex = null, contentHashes = null, sourceSequence = null, sourceRevisions = []) {
    if (!source || typeof source !== 'object') return true;
    if (source.chatId != null && source.chatId !== chatId) return true;
    if (!Number.isInteger(source.messageIndex)) return true;
    if (Number.isInteger(dirtyIndex) && source.messageIndex >= dirtyIndex) return false;
    const message = chat?.[source.messageIndex];
    if (!message) return false;
    const selectedSwipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const resolvedSwipeId = resolveSourceSwipeId(source, sourceSequence, sourceRevisions);
    if (source.swipeId != null && resolvedSwipeId !== selectedSwipeId) return false;
    if (Object.prototype.hasOwnProperty.call(source, 'contentHash') && contentHashes?.has?.(source.messageIndex)) {
        const currentHash = contentHashes.get(source.messageIndex);
        if (!source.contentHash || !currentHash || source.contentHash !== currentHash) return false;
    }
    return true;
}

/**
 * Rebuild the materialized record projection from the immutable operation
 * journal. Invalid source turns and operations depending on invalid records are
 * omitted from the projection, while the journal itself remains untouched.
 *
 * This is deterministic local replay: it never calls a model or rewrites chat.
 */
export function rebuildRecordProjection(db, {
    chat = [],
    chatId = db?.chatId,
    dirtyIndex = null,
    contentHashes = null,
} = {}) {
    if (!db || db.chatId !== chatId) throw new Error('会话隔离校验失败：不能重建其他会话的记忆投影');

    const entries = [...(db.journal ?? [])].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const producedIds = new Set();
    const tombstoneBySeq = new Map();
    for (const record of Object.values(db.records ?? {})) {
        if (record?.retracted && Number.isInteger(record.seq)) tombstoneBySeq.set(record.seq, record);
    }
    for (const entry of entries) {
        const op = entry.operation ?? {};
        if (['add_record', 'supersede_record', 'append_archive'].includes(op.op) && op.data?.recordId) {
            producedIds.add(op.data.recordId);
        } else if (op.op === 'retract_record') {
            const tombstone = tombstoneBySeq.get(entry.seq);
            if (tombstone) producedIds.add(tombstone.recordId);
        }
    }

    const records = {};
    const invalidRecordIds = new Set();
    const invalidJournalSequences = [];
    const validSource = (source, sourceSequence) =>
        isSourceRefCurrent(source, chat, chatId, dirtyIndex, contentHashes, sourceSequence, db.sourceRevisions);
    const validSources = (value, sourceSequence) => {
        const sources = [
            ...(Array.isArray(value?.sourceRefs) ? value.sourceRefs : []),
            ...(Array.isArray(value?.dependencies) ? value.dependencies : []),
            ...(Array.isArray(value?.sourceDependencies) ? value.sourceDependencies : []),
        ];
        return sources.every(source => validSource(source, sourceSequence));
    };

    // Preserve records from pre-journal database formats, subject to the same
    // source checks. New journal-owned records are rebuilt below.
    for (const [recordId, record] of Object.entries(db.records ?? {})) {
        if (producedIds.has(recordId)) continue;
        if (validSources(record, record.seq)) records[recordId] = record;
        else invalidRecordIds.add(recordId);
    }

    for (const entry of entries) {
        const op = entry.operation ?? {};
        const operationSourceIndices = [
            entry.source?.messageIndex,
            ...(Array.isArray(entry.source?.dependencies) ? entry.source.dependencies : []).map(source => source?.messageIndex),
            ...(Array.isArray(op.data?.sourceRefs) ? op.data.sourceRefs : []).map(source => source?.messageIndex),
            ...(Array.isArray(op.data?.sourceDependencies) ? op.data.sourceDependencies : []).map(source => source?.messageIndex),
        ].filter(Number.isInteger);
        const invalidatedByRevision = (db.sourceRevisions ?? []).some(revision =>
            revision.kind !== 'swipe_rebase'
            && Number.isInteger(revision?.messageIndex)
            && Number.isInteger(revision?.sequence)
            && Number.isInteger(entry.seq)
            && entry.seq <= revision.sequence
            && operationSourceIndices.some(index => index >= revision.messageIndex));
        const operationSourceValid = !invalidatedByRevision
            && validSource(entry.source, entry.seq)
            && validSources(entry.source, entry.seq)
            && validSources(op.data, entry.seq);
        const dependencies = [
            ...(op.op === 'retract_record' ? [op.recordId] : []),
            ...(op.op === 'supersede_record' ? [op.data?.supersedes] : []),
            ...(Array.isArray(op.data?.dependsOnRecordIds) ? op.data.dependsOnRecordIds : []),
        ].filter(Boolean);
        const dependencyInvalid = dependencies.some(recordId =>
            invalidRecordIds.has(recordId) || !records[recordId]);
        let outputRecordId = null;
        let outputRecord = null;

        if (['add_record', 'supersede_record', 'append_archive'].includes(op.op)) {
            outputRecordId = op.data?.recordId ?? null;
            outputRecord = outputRecordId ? (db.records?.[outputRecordId] ?? op.data) : null;
        } else if (op.op === 'retract_record') {
            outputRecord = tombstoneBySeq.get(entry.seq) ?? null;
            outputRecordId = outputRecord?.recordId ?? null;
        }

        if (!operationSourceValid || dependencyInvalid || !validSources(outputRecord, entry.seq)) {
            invalidJournalSequences.push(entry.seq);
            if (outputRecordId) invalidRecordIds.add(outputRecordId);
            continue;
        }
        if (outputRecordId && outputRecord) records[outputRecordId] = outputRecord;
    }

    return {
        records,
        invalidRecordIds: [...invalidRecordIds],
        invalidJournalSequences,
        retainedRecordCount: Object.keys(records).length,
        invalidatedRecordCount: invalidRecordIds.size,
    };
}

/**
 * Keep the newest revision marker for each chat index. A later revision at the
 * same index subsumes earlier markers because its sequence boundary is newer.
 */
export function appendSourceRevision(db, revision) {
    if (!db || !Number.isInteger(revision?.messageIndex) || !Number.isInteger(revision?.sequence)) {
        throw new TypeError('source revision requires an integer messageIndex and sequence');
    }
    const revisions = Array.isArray(db.sourceRevisions) ? db.sourceRevisions : [];
    const kind = revision.kind ?? 'source_change';
    const sameKind = item => item.messageIndex === revision.messageIndex
        && (item.kind ?? 'source_change') === kind;
    if (kind === 'swipe_rebase') {
        const duplicate = revisions.find(item => sameKind(item)
            && item.sequence === revision.sequence
            && item.fromSwipeId === revision.fromSwipeId
            && item.toSwipeId === revision.toSwipeId);
        if (duplicate) return duplicate;
        db.sourceRevisions = [...revisions, { ...revision }]
            .sort((a, b) => a.sequence - b.sequence || a.messageIndex - b.messageIndex);
        return db.sourceRevisions.find(item => sameKind(item) && item.sequence === revision.sequence);
    }
    const previous = revisions.find(sameKind);
    if (previous && previous.sequence > revision.sequence) return previous;
    db.sourceRevisions = [
        ...revisions.filter(item => !sameKind(item)),
        { ...revision },
    ].sort((a, b) => a.messageIndex - b.messageIndex || a.sequence - b.sequence);
    return db.sourceRevisions.find(sameKind);
}


/**
 * A deleted swipe can be ignored only when it was strictly after the version
 * previously captured by memory. Deleting the captured version, or one before
 * it (which shifts its numeric index), must trigger source reconciliation.
 */
export function isUnselectedSwipeDeletion(deletedSwipeId, capturedSwipeId) {
    return Number.isInteger(deletedSwipeId)
        && Number.isInteger(capturedSwipeId)
        && deletedSwipeId > capturedSwipeId;
}
