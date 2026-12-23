/**
 * Application module lifecycle manager.
 * Modules are isolated: one module failing to start does not block the others.
 */
export function createModuleManager({ onError = console.error } = {}) {
    const modules = new Map();
    const started = new Set();
    const enabled = new Map();

    function register(module) {
        if (!module || typeof module.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(module.id)) {
            throw new TypeError('Module must have a stable lowercase id.');
        }
        if (modules.has(module.id)) throw new Error('Module already registered: ' + module.id);
        const dependsOn = Array.isArray(module.dependsOn) ? [...new Set(module.dependsOn)] : [];
        modules.set(module.id, Object.freeze({
            id: module.id,
            name: String(module.name ?? module.id),
            description: String(module.description ?? ''),
            version: String(module.version ?? '1'),
            dependsOn,
            start: typeof module.start === 'function' ? module.start : async () => {},
            stop: typeof module.stop === 'function' ? module.stop : async () => {},
            getStatus: typeof module.getStatus === 'function' ? module.getStatus : () => 'registered'
        }));
        enabled.set(module.id, module.enabled !== false);
        return modules.get(module.id);
    }

    async function start(id, context) {
        const module = modules.get(id);
        if (!module) throw new Error('Unknown module: ' + id);
        if (!enabled.get(id)) return { id, started: false, disabled: true };
        if (started.has(id)) return { id, started: true, alreadyStarted: true };
        for (const dependency of module.dependsOn) {
            if (!modules.has(dependency)) throw new Error('Unknown dependency "' + dependency + '" required by "' + id + '".');
            if (!started.has(dependency)) throw new Error('Dependency "' + dependency + '" is not running; cannot start "' + id + '".');
        }
        try {
            await module.start(context);
            started.add(id);
            return { id, started: true };
        } catch (error) {
            onError('[Unbound Toolbox] module "' + id + '" failed to start', error);
            throw error;
        }
    }

    async function stop(id, context) {
        const module = modules.get(id);
        if (!module) throw new Error('Unknown module: ' + id);
        if (!started.has(id)) return { id, stopped: true, alreadyStopped: true };
        const dependents = [...modules.values()].filter(item => item.dependsOn.includes(id) && started.has(item.id));
        if (dependents.length) throw new Error('Cannot stop "' + id + '" while dependent modules are running: ' + dependents.map(item => item.id).join(', '));
        try {
            await module.stop(context);
        } catch (error) {
            onError('[Unbound Toolbox] module "' + id + '" failed to stop', error);
            throw error;
        } finally {
            started.delete(id);
        }
        return { id, stopped: true };
    }

    async function setEnabled(id, value, context) {
        if (!modules.has(id)) throw new Error('Unknown module: ' + id);
        const next = Boolean(value);
        if (enabled.get(id) === next) return next ? start(id, context) : stop(id, context);
        if (next) {
            enabled.set(id, true);
            try { return await start(id, context); }
            catch (error) { enabled.set(id, false); throw error; }
        }
        await stop(id, context);
        enabled.set(id, false);
        return { id, enabled: false, stopped: true };
    }

    async function startAll(context) {
        const results = [];
        for (const id of modules.keys()) {
            if (!enabled.get(id)) {
                results.push({ id, ok: true, skipped: true });
                continue;
            }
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
            if (!started.has(id)) continue;
            try { await stop(id, context); }
            catch (error) { onError('[Unbound Toolbox] module "' + id + '" failed to stop', error); }
        }
    }

    function list() {
        return [...modules.values()].map(module => ({
            id: module.id,
            name: module.name,
            description: module.description,
            version: module.version,
            enabled: enabled.get(module.id) === true,
            started: started.has(module.id),
            status: module.getStatus(),
            dependsOn: [...module.dependsOn]
        }));
    }

    return {
        register, start, stop, startAll, stopAll, setEnabled, list,
        get: id => modules.get(id) ?? null,
        isEnabled: id => enabled.get(id) === true,
        isStarted: id => started.has(id)
    };
}
