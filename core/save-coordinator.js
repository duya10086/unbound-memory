// Coalesce persistence requests for the same live database while they are
// waiting behind earlier writes. The snapshot is cloned only when its batch
// reaches the head of the serialized queue, so all mutations included in the
// batch are captured together. Once a batch starts, later requests form a new
// batch and cannot mutate the in-flight snapshot.
export function createCoalescedSaveQueue({ cloneSnapshot, persistSnapshot, getRevisionInfo = () => ({}) }) {
    if (typeof cloneSnapshot !== 'function' || typeof persistSnapshot !== 'function') {
        throw new TypeError('save queue requires cloneSnapshot and persistSnapshot functions');
    }

    let queue = Promise.resolve();
    const pendingByDatabase = new WeakMap();

    function enqueue({ handle, chatId, db, forceBase = false }) {
        if (!db || (typeof db !== 'object' && typeof db !== 'function')) {
            return Promise.reject(new TypeError('save queue requires a database object'));
        }

        let batch = pendingByDatabase.get(db);
        if (!batch || batch.started || batch.handle !== handle || batch.chatId !== chatId) {
            batch = {
                handle,
                chatId,
                db,
                forceBase: Boolean(forceBase),
                started: false,
                waiters: [],
            };
            pendingByDatabase.set(db, batch);

            const task = queue.catch(() => {}).then(async () => {
                // Give synchronous and same-turn callers one opportunity to join
                // the pending batch before its immutable snapshot is captured.
                await Promise.resolve();
                batch.started = true;
                if (pendingByDatabase.get(db) === batch) pendingByDatabase.delete(db);
                const snapshot = cloneSnapshot(db);
                const sourceIndex = {
                    ledger: db.ledger,
                    ledgerLength: db.ledger?.length ?? 0,
                    journal: db.journal,
                    journalLength: db.journal?.length ?? 0,
                    ...getRevisionInfo(db),
                };
                return persistSnapshot({
                    handle,
                    chatId,
                    snapshot,
                    sourceIndex,
                    forceBase: batch.forceBase,
                });
            });
            queue = task;
            task.then(
                value => batch.waiters.splice(0).forEach(waiter => waiter.resolve(value)),
                error => batch.waiters.splice(0).forEach(waiter => waiter.reject(error)),
            );
        } else {
            batch.forceBase ||= Boolean(forceBase);
        }

        return new Promise((resolve, reject) => batch.waiters.push({ resolve, reject }));
    }

    return {
        enqueue,
        flush: () => queue,
    };
}
