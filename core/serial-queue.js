/**
 * Serialize asynchronous mutations while allowing the queue to recover after
 * a failed task. Each task starts only after the previous task settles.
 */
export function createSerialQueue() {
    let tail = Promise.resolve();
    function enqueue(task) {
        if (typeof task !== 'function') throw new TypeError('queue task must be a function');
        const current = tail.catch(() => {}).then(task);
        tail = current;
        return current;
    }
    enqueue.flush = () => tail.catch(() => {});
    return enqueue;
}
