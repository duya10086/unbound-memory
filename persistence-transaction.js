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
