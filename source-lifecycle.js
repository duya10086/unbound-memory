/**
 * Source-version guards for chat-derived memory.
 *
 * A record is only eligible for injection while every source message still
 * exists and still points at the swipe version from which the record was made.
 */
export function isRecordSourceCurrent(record, chat, chatId) {
    for (const source of record?.sourceRefs ?? []) {
        if (source?.chatId !== chatId || !Number.isInteger(source.messageIndex)) continue;
        const message = chat?.[source.messageIndex];
        if (!message) return false;
        const selectedSwipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
        if (source.swipeId != null && source.swipeId !== selectedSwipeId) return false;
    }
    return true;
}

export function filterRecordsByCurrentSources(records, chat, chatId) {
    if (!Array.isArray(records)) return [];
    return records.filter(record => isRecordSourceCurrent(record, chat, chatId));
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

export function hasCapturedSourceTurn(db, { messageIndex, swipeId, contentHash }) {
    return (db?.ledger ?? []).some(turn =>
        turn.role === 'assistant'
        && turn.messageIndex === messageIndex
        && turn.swipeId === swipeId
        && turn.contentHash === contentHash
        && String(turn.source ?? '').startsWith('chat_message_reference:'));
}
