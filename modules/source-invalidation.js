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
    const scopeFor = ref => chatId && ref?.chatId && ref.chatId !== chatId ? null : (chatId ?? ref?.chatId ?? '*');
    const cutoffFor = change => Number.isSafeInteger(change.invalidationSequence)
        ? change.invalidationSequence
        : Number.POSITIVE_INFINITY;
    const maxInto = (map, key, cutoff) => {
        const previous = map.get(key);
        if (previous == null || cutoff > previous) map.set(key, cutoff);
    };

    // Index source-change markers once. For chronological edits, the condition
    // is a two-dimensional dominance query (record sequence <= marker sequence,
    // message index >= marker index). Sorting thresholds and storing prefix-max
    // sequence cutoffs reduces it to one binary search per source reference.
    const rangeMarkersByScope = new Map();
    const unknownCutoffByScope = new Map();
    const deletedSwipeCutoffs = new Map();
    const selectedSwipeCutoffs = new Map();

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
        const cutoff = cutoffFor(change);
        const scope = chatId ?? '*';

        if (kind === 'swipe-deleted') {
            if (index !== null && Number.isInteger(change.swipeId)) {
                maxInto(deletedSwipeCutoffs, `${scope}\u0000${index}\u0000${change.swipeId}`, cutoff);
            }
        } else if (kind === 'swipe-selected') {
            if (index !== null && Number.isInteger(change.activeSwipeId)) {
                const key = `${scope}\u0000${index}`;
                let activeCutoffs = selectedSwipeCutoffs.get(key);
                if (!activeCutoffs) selectedSwipeCutoffs.set(key, activeCutoffs = new Map());
                maxInto(activeCutoffs, change.activeSwipeId, cutoff);
            }
        } else if (index === null) {
            maxInto(unknownCutoffByScope, scope, cutoff);
        } else {
            let markers = rangeMarkersByScope.get(scope);
            if (!markers) rangeMarkersByScope.set(scope, markers = []);
            markers.push({ index, cutoff });
        }
    }

    const rangeIndexes = new Map();
    for (const [scope, markers] of rangeMarkersByScope) {
        markers.sort((a, b) => a.index - b.index);
        let maxCutoff = Number.NEGATIVE_INFINITY;
        const indexes = [];
        const prefixCutoffs = [];
        for (const marker of markers) {
            maxCutoff = Math.max(maxCutoff, marker.cutoff);
            indexes.push(marker.index);
            prefixCutoffs.push(maxCutoff);
        }
        rangeIndexes.set(scope, { indexes, prefixCutoffs });
    }

    const hasRangeInvalidation = (scope, messageIndex, recordSequence) => {
        const view = rangeIndexes.get(scope) ?? (scope !== '*' ? rangeIndexes.get('*') : null);
        if (!view || !Number.isInteger(messageIndex)) return false;
        let low = 0;
        let high = view.indexes.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (view.indexes[middle] <= messageIndex) low = middle + 1;
            else high = middle;
        }
        return low > 0 && view.prefixCutoffs[low - 1] >= recordSequence;
    };

    for (const record of all) {
        if (!record?.recordId) continue;
        const recordSequence = Number.isSafeInteger(record.seq) ? record.seq : 0;
        const refs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
        const directlyAffected = refs.some(ref => {
            if (!ref) return false;
            const scope = scopeFor(ref);
            if (scope == null) return false;
            const unknownCutoff = unknownCutoffByScope.get(scope) ?? unknownCutoffByScope.get('*');
            if (unknownCutoff != null && recordSequence <= unknownCutoff
                && (Number.isInteger(ref.messageIndex) || Boolean(chatId && ref.chatId === chatId))) return true;

            if (Number.isInteger(ref.messageIndex)) {
                if (hasRangeInvalidation(scope, ref.messageIndex, recordSequence)) return true;
                const deletedKey = `${scope}\u0000${ref.messageIndex}\u0000${ref.swipeId}`;
                const deletedCutoff = deletedSwipeCutoffs.get(deletedKey) ?? deletedSwipeCutoffs.get(`*\u0000${ref.messageIndex}\u0000${ref.swipeId}`);
                if (Number.isInteger(ref.swipeId) && deletedCutoff != null && recordSequence <= deletedCutoff) return true;

                const selectedKey = `${scope}\u0000${ref.messageIndex}`;
                const activeCutoffs = selectedSwipeCutoffs.get(selectedKey) ?? selectedSwipeCutoffs.get(`*\u0000${ref.messageIndex}`);
                if (Number.isInteger(ref.swipeId) && activeCutoffs) {
                    for (const [activeSwipeId, cutoff] of activeCutoffs) {
                        if (ref.swipeId !== activeSwipeId && recordSequence <= cutoff) return true;
                    }
                }
            }
            return false;
        });
        if (directlyAffected) invalidated.add(record.recordId);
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

const invalidatedRecordViewCache = new WeakMap();

export function withoutInvalidatedRecords(records, invalidatedRecordIds) {
    const list = Array.isArray(records) ? records : [];
    const invalidated = invalidatedRecordIds instanceof Set ? invalidatedRecordIds : new Set();
    let byInvalidation = invalidatedRecordViewCache.get(list);
    if (!byInvalidation) {
        byInvalidation = new WeakMap();
        invalidatedRecordViewCache.set(list, byInvalidation);
    }
    const cached = byInvalidation.get(invalidated);
    if (cached) return cached;
    const filtered = list.filter(record => !record?.recordId || !invalidated.has(record.recordId));
    byInvalidation.set(invalidated, filtered);
    return filtered;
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
