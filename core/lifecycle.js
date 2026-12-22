export function createLifecycleGuard() {
    let active = false;
    let generation = 0;

    return {
        activate() {
            active = true;
            generation++;
            return generation;
        },
        deactivate() {
            active = false;
            generation++;
            return generation;
        },
        capture() {
            return generation;
        },
        isCurrent(token) {
            return active && token === generation;
        },
        get active() { return active; },
    };
}

export function createAsyncTaskTracker() {
    let activeTasks = 0;
    let waiters = [];

    function track(task) {
        activeTasks++;
        let result;
        try {
            result = typeof task === 'function' ? task() : task;
        } catch (error) {
            result = Promise.reject(error);
        }
        return Promise.resolve(result).finally(() => {
            activeTasks--;
            if (activeTasks === 0) {
                const pending = waiters;
                waiters = [];
                for (const resolve of pending) resolve();
            }
        });
    }

    function flush() {
        if (activeTasks === 0) return Promise.resolve();
        return new Promise(resolve => waiters.push(resolve));
    }

    return {
        track,
        flush,
        get activeCount() { return activeTasks; },
    };
}
