/**
 * Determine which records must be withheld after a chat source changes.
 *
 * A changed message invalidates records sourced at that message or later
 * (conservative ordering fallback). Records that explicitly depend on an
 * invalidated record are then invalidated transitively by recordId.
 *
 * This is a prompt-time projection only: persisted memories and historical
 * knowledge-transfer records are not rewritten or deleted.
 */
export function hasSourceChangesPending(pending = []) {
    return (Array.isArray(pending) ? pending : []).some(item =>
        item?.status !== 'resolved'
        && (item.invalidatesSources === true
            || /聊天记录发生.*变化/.test(String(item.reason ?? ''))
            || Array.isArray(item.detail?.eventArgsShape)));
}

export function collectInvalidatedRecordIds(records, pending = [], options = {}) {
    const all = Array.isArray(records) ? records : [];
    const activeChanges = (Array.isArray(pending) ? pending : []).filter(item =>
        item?.status !== 'resolved'
        && (item.invalidatesSources === true
            || /聊天记录发生.*变化/.test(String(item.reason ?? ''))
            || Array.isArray(item.detail?.eventArgsShape)));

    if (!activeChanges.length) return new Set();

    const dirtyIndices = activeChanges
        .map(item => item.messageIndex)
        .filter(Number.isInteger);
    const invalidateAll = dirtyIndices.length !== activeChanges.length;
    const earliestDirtyIndex = dirtyIndices.length ? Math.min(...dirtyIndices) : null;
    const chatId = options.chatId ?? null;
    const invalidated = new Set();

    if (invalidateAll) {
        // Unknown event payload: withhold every chat-sourced record, but retain
        // explicitly manual records that have no chat or record provenance.
        for (const record of all) {
            if (!record?.recordId) continue;
            const refs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
            if (refs.some(ref => {
                if (!ref || (chatId && ref.chatId && ref.chatId !== chatId)) return false;
                return Number.isInteger(ref.messageIndex) || Boolean(chatId && ref.chatId === chatId);
            })) invalidated.add(record.recordId);
        }
    }

    if (!invalidateAll) {
        for (const record of all) {
            if (!record?.recordId) continue;
            const refs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
            const directlyAffected = refs.some(ref => {
                if (!ref || !Number.isInteger(ref.messageIndex) || ref.messageIndex < earliestDirtyIndex) return false;
                if (chatId && ref.chatId && ref.chatId !== chatId) return false;
                return true;
            });
            if (directlyAffected) invalidated.add(record.recordId);
        }
    }

    // Follow explicit record-to-record provenance. This preserves epistemic
    // history while withholding conclusions whose evidence chain is under review.
    let changed = true;
    while (changed) {
        changed = false;
        for (const record of all) {
            if (!record?.recordId || invalidated.has(record.recordId)) continue;
            const refs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
            if (refs.some(ref => typeof ref?.recordId === 'string' && invalidated.has(ref.recordId))) {
                invalidated.add(record.recordId);
                changed = true;
            }
        }
    }

    return invalidated;
}

export function withoutInvalidatedRecords(records, invalidatedRecordIds) {
    const invalidated = invalidatedRecordIds instanceof Set ? invalidatedRecordIds : new Set();
    return (Array.isArray(records) ? records : []).filter(record =>
        !record?.recordId || !invalidated.has(record.recordId));
}
