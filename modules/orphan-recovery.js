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
