/**
 * A three-step persistence commit.
 *
 * The immutable snapshot is durable before the local projection is replaced.
 * The chat metadata pointer is written last and is the commit marker consumed
 * during recovery. Any earlier failure leaves the previous pointer authoritative.
 */
export async function commitPersistence({ writeSnapshot, writeDatabase, writeCommitPointer }) {
    if ([writeSnapshot, writeDatabase, writeCommitPointer].some(fn => typeof fn !== 'function')) {
        throw new TypeError('persistence commit requires three write functions');
    }
    let phase = 'snapshot';
    try {
        await writeSnapshot();
        phase = 'database';
        await writeDatabase();
        phase = 'commit_pointer';
        await writeCommitPointer();
        return { committed: true };
    } catch (error) {
        if (error && typeof error === 'object') {
            error.persistencePhase ??= phase;
            throw error;
        }
        const wrapped = new Error(String(error));
        wrapped.persistencePhase = phase;
        throw wrapped;
    }
}

export function needsCommittedSnapshotRestore(storedSequence, committedSequence) {
    return !Number.isInteger(storedSequence)
        || !Number.isInteger(committedSequence)
        || storedSequence !== committedSequence;
}


/**
 * Update the in-memory host metadata only for the duration of a save attempt.
 * If the host rejects persistence, restore the exact prior object contents so
 * later reads in this runtime cannot mistake an uncommitted pointer for truth.
 */
export async function writeCommitPointerSafely({ metadata, namespace, value, save }) {
    if (!metadata || typeof metadata !== 'object' || typeof save !== 'function') {
        throw new TypeError('metadata pointer write requires metadata and save callback');
    }
    const before = structuredClone(metadata);
    metadata.extensions ??= {};
    metadata.extensions[namespace] = structuredClone(value);
    try {
        await save();
        return { committed: true };
    } catch (error) {
        for (const key of Object.keys(metadata)) delete metadata[key];
        Object.assign(metadata, before);
        throw error;
    }
}
