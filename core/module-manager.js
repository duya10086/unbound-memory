/**
 * Small lifecycle registry for independent Unbound Toolbox modules.
 * Modules are isolated: one module failing to start does not prevent others.
 * Concurrent start/stop requests for the same module are coalesced.
 */
export function createModuleManager({ onError = console.error } = {}) {
    const modules = new Map();
    const started = new Set();
    const starting = new Map();
    const stopping = new Map();

    function register(module) {
        if (!module || typeof module.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(module.id)) {
            throw new TypeError('Module must have a stable lowercase id.');
        }
        if (modules.has(module.id)) throw new Error(`Module already registered: ${module.id}`);
        modules.set(module.id, Object.freeze({
            id: module.id,
            name: String(module.name ?? module.id),
            description: String(module.description ?? ''),
            version: String(module.version ?? '1'),
            start: typeof module.start === 'function' ? module.start : async () => {},
            stop: typeof module.stop === 'function' ? module.stop : async () => {},
            getStatus: typeof module.getStatus === 'function' ? module.getStatus : () => 'registered',
        }));
        return modules.get(module.id);
    }

    async function start(id, context) {
        const module = modules.get(id);
        if (!module) throw new Error(`Unknown module: ${id}`);
        const pendingStop = stopping.get(id);
        if (pendingStop) await pendingStop;
        if (started.has(id)) return;
        const pendingStart = starting.get(id);
        if (pendingStart) return pendingStart;

        const task = (async () => {
            try {
                await module.start(context);
                started.add(id);
            } catch (error) {
                onError(`[Unbound Toolbox] module "${id}" failed to start`, error);
                throw error;
            } finally {
                starting.delete(id);
            }
        })();
        starting.set(id, task);
        return task;
    }

    async function stop(id, context) {
        const module = modules.get(id);
        if (!module) throw new Error(`Unknown module: ${id}`);
        const pendingStart = starting.get(id);
        if (pendingStart) {
            try { await pendingStart; }
            catch { return; }
        }
        const pendingStop = stopping.get(id);
        if (pendingStop) return pendingStop;
        if (!started.has(id)) return;

        const task = (async () => {
            try {
                await module.stop(context);
            } catch (error) {
                onError(`[Unbound Toolbox] module "${id}" failed to stop`, error);
                throw error;
            } finally {
                started.delete(id);
                stopping.delete(id);
            }
        })();
        stopping.set(id, task);
        return task;
    }

    async function startAll(context) {
        const results = [];
        for (const id of modules.keys()) {
            try {
                await start(id, context);
                results.push({ id, ok: true });
            } catch (error) {
                results.push({ id, ok: false, error });
            }
        }
        return results;
    }

    async function stopAll(context) {
        for (const id of [...modules.keys()].reverse()) {
            try { await stop(id, context); }
            catch {}
        }
    }

    function list() {
        return [...modules.values()].map(module => ({
            id: module.id,
            name: module.name,
            description: module.description,
            version: module.version,
            started: started.has(module.id),
            starting: starting.has(module.id),
            stopping: stopping.has(module.id),
            status: module.getStatus(),
        }));
    }

    return { register, start, stop, startAll, stopAll, list, get: id => modules.get(id) ?? null };
}
