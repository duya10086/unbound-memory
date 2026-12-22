/**
 * Helpers for retry-safe recovery of orphaned memory increments.
 * Stable operation IDs make re-applying an orphan idempotent if persistence
 * succeeds but updating the orphan file fails.
 */
export function prepareOrphanOperations(orphanKey, operations) {
    if (typeof orphanKey !== 'string' || !orphanKey) throw new TypeError('orphan key is required');
    if (!Array.isArray(operations)) throw new TypeError('orphan operations must be an array');
    return operations.map((operation, index) => ({
        ...structuredClone(operation),
        opId: operation?.opId ?? `orphan:${orphanKey}:${index}`,
    }));
}

export function getFailedOrphanOperations(operations, results) {
    if (!Array.isArray(operations) || !Array.isArray(results)) throw new TypeError('operations and results must be arrays');
    return operations.filter((operation, index) => results[index]?.ok !== true);
}

/**
 * Derive an orphan storage key from the exact captured payload. Repeated host
 * events for the same message/swipe/payload update one entry instead of
 * creating duplicate recovery cards; different payloads remain independent.
 */
export function createOrphanKey({ chatKey, messageIndex, swipeId, payloadHash } = {}) {
    if (typeof chatKey !== 'string' || !chatKey) throw new TypeError('chat key is required');
    if (!Number.isInteger(messageIndex) || messageIndex < 0) throw new TypeError('message index is required');
    if (!Number.isInteger(swipeId) || swipeId < 0) throw new TypeError('swipe ID is required');
    if (typeof payloadHash !== 'string' || !payloadHash) throw new TypeError('payload hash is required');
    return `orphan-${chatKey}-${messageIndex}-${swipeId}-${payloadHash}`;
}
