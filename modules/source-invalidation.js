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
export function isSourceInvalidation(item) {
    return Boolean(item && (
        item.invalidatesSources === true
        || /聊天记录发生.*变化/.test(String(item.reason ?? ''))
        || Array.isArray(item.detail?.eventArgsShape)
    ));
}

/**
 * A review can be closed without making its old evidence valid again.
 * Source invalidations therefore remain active for the lifetime of the
 * pending record, regardless of its workflow status.
 */
export function hasSourceInvalidations(pending = []) {
    return (Array.isArray(pending) ? pending : []).some(isSourceInvalidation);
}

// Backward-compatible name for callers from earlier plugin builds.
export const hasSourceChangesPending = hasSourceInvalidations;

export function collectInvalidatedRecordIds(records, pending = [], options = {}) {
    const all = Array.isArray(records) ? records : [];
    // "resolved" means the review task was acknowledged, not that the
    // historical source has been restored. Never re-expose old evidence merely
    // because a user closed the pending item.
    const activeChanges = (Array.isArray(pending) ? pending : []).filter(isSourceInvalidation);

    if (!activeChanges.length) return new Set();

    const chatId = options.chatId ?? null;
    const invalidated = new Set();

    const belongsToChat = ref => {
        if (!ref) return false;
        return !(chatId && ref.chatId && ref.chatId !== chatId);
    };

    for (const change of activeChanges) {
        const legacyReason = String(change.reason ?? '');
        const inferredKind = /message_deleted/.test(legacyReason)
            ? 'unknown-delete'
            : /message_swipe_deleted/.test(legacyReason)
                ? 'swipe-deleted'
                : 'message-range';
        const kind = change.sourceChangeKind ?? inferredKind;
        const index = kind === 'unknown-delete'
            ? null
            : (Number.isInteger(change.messageIndex) ? change.messageIndex : null);
        const swipeId = Number.isInteger(change.swipeId) ? change.swipeId : null;
        const activeSwipeId = Number.isInteger(change.activeSwipeId) ? change.activeSwipeId : null;
        // New records created after the source-change event may be grounded in
        // the edited/current chat. Only invalidate pre-change direct evidence.
        // Explicit dependencies are still traversed transitively below.
        const invalidationSequence = Number.isInteger(change.invalidationSequence)
            ? change.invalidationSequence
            : null;

        for (const record of all) {
            if (!record?.recordId) continue;
            if (invalidationSequence !== null && (record.seq ?? 0) > invalidationSequence) continue;
            const refs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
            const directlyAffected = refs.some(ref => {
                if (!belongsToChat(ref)) return false;

                // Deleting a swipe affects only records derived from that exact
                // message branch, not every later message in the conversation.
                if (kind === 'swipe-deleted') {
                    return index !== null && swipeId !== null
                        && ref.messageIndex === index && ref.swipeId === swipeId;
                }

                // Selecting another swipe makes memories from the previous
                // branch stale, while preserving memories for the active branch.
                if (kind === 'swipe-selected') {
                    return index !== null && activeSwipeId !== null
                        && ref.messageIndex === index
                        && Number.isInteger(ref.swipeId)
                        && ref.swipeId !== activeSwipeId;
                }

                // MESSAGE_DELETED does not expose the deleted message index in
                // ST 1.19.1; unknown-index changes therefore fail closed.
                if (index === null) {
                    return Number.isInteger(ref.messageIndex) || Boolean(chatId && ref.chatId === chatId);
                }

                // Editing a message may invalidate later conclusions through
                // chronological dependence; retain the conservative range rule.
                return Number.isInteger(ref.messageIndex) && ref.messageIndex >= index;
            });
            if (directlyAffected) invalidated.add(record.recordId);
        }
    }

    // Build reverse provenance once, then walk outward from invalidated
    // sources. Queue traversal is O(records + sourceRefs), even for long chains.
    const dependentsBySource = new Map();
    for (const record of all) {
        if (!record?.recordId) continue;
        for (const ref of Array.isArray(record.sourceRefs) ? record.sourceRefs : []) {
            if (typeof ref?.recordId !== 'string' || !ref.recordId) continue;
            if (!dependentsBySource.has(ref.recordId)) dependentsBySource.set(ref.recordId, []);
            dependentsBySource.get(ref.recordId).push(record.recordId);
        }
    }
    const queue = [...invalidated];
    for (let cursor = 0; cursor < queue.length; cursor++) {
        const sourceId = queue[cursor];
        for (const dependentId of dependentsBySource.get(sourceId) ?? []) {
            if (invalidated.has(dependentId)) continue;
            invalidated.add(dependentId);
            queue.push(dependentId);
        }
    }

    return invalidated;
}

export function withoutInvalidatedRecords(records, invalidatedRecordIds) {
    const invalidated = invalidatedRecordIds instanceof Set ? invalidatedRecordIds : new Set();
    return (Array.isArray(records) ? records : []).filter(record =>
        !record?.recordId || !invalidated.has(record.recordId));
}


/**
 * An orphaned memory increment may be restored only when both its exact swipe
 * branch and the normalized message content still match the captured source.
 * Missing hashes fail closed; an index alone is never sufficient provenance.
 */
export function matchesCurrentSource(options = {}) {
    const {
        expectedContentHash,
        actualContentHash,
        expectedSwipeId,
        actualSwipeId,
    } = options;
    return typeof expectedContentHash === 'string'
        && expectedContentHash.length > 0
        && expectedContentHash === actualContentHash
        && Number.isInteger(expectedSwipeId)
        && Number.isInteger(actualSwipeId)
        && expectedSwipeId === actualSwipeId;
}


/**
 * Guard async assistant-message processing against edits, swipe changes,
 * message replacement, and chat switches that occur while storage is loading.
 */
export function matchesCurrentMessageSnapshot(options = {}) {
    const {
        expectedChatId,
        actualChatId,
        expectedMessage,
        actualMessage,
        expectedSwipeId,
        actualSwipeId,
        expectedCleanText,
        actualCleanText,
    } = options;
    return Boolean(expectedChatId)
        && expectedChatId === actualChatId
        && expectedMessage != null
        && expectedMessage === actualMessage
        && Number.isInteger(expectedSwipeId)
        && Number.isInteger(actualSwipeId)
        && expectedSwipeId === actualSwipeId
        && typeof expectedCleanText === 'string'
        && expectedCleanText === actualCleanText;
}
