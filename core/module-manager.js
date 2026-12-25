/**
 * Application module lifecycle manager.
 *
 * Guarantees:
 * - deterministic dependency-aware startup and reverse-order shutdown;
 * - missing dependencies and cycles are reported before startup;
 * - one module failing does not prevent unrelated modules from starting;
 * - lifecycle operations are serialized to avoid concurrent start/stop races;
 * - a failed stop keeps the module marked as running.
 */
export function createModuleManager({ onError = console.error } = {}) {
    const modules = new Map();
    const started = new Set();
    const enabled = new Map();
    let operationQueue = Promise.resolve();

    function report(...args) {
        try { onError(...args); } catch { /* Error reporting must not break lifecycle recovery. */ }
    }

    function enqueue(operation) {
        const result = operationQueue.then(operation, operation);
        operationQueue = result.catch(() => {});
        return result;
    }

    function register(module) {
        if (!module || typeof module.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(module.id)) {
            throw new TypeError('Module must have a stable lowercase id.');
        }
        if (modules.has(module.id)) throw new Error('Module already registered: ' + module.id);

        const dependsOn = Array.isArray(module.dependsOn) ? [...new Set(module.dependsOn)] : [];
        for (const dependency of dependsOn) {
            if (typeof dependency !== 'string' || !/^[a-z][a-z0-9-]*$/.test(dependency)) {
                throw new TypeError('Invalid dependency id for module "' + module.id + '".');
            }
            if (dependency === module.id) {
                throw new Error('Module "' + module.id + '" cannot depend on itself.');
            }
        }

        const definition = Object.freeze({
            id: module.id,
            name: String(module.name ?? module.id),
            description: String(module.description ?? ''),
            version: String(module.version ?? '1'),
            dependsOn: Object.freeze(dependsOn),
            start: typeof module.start === 'function' ? module.start : async () => {},
            stop: typeof module.stop === 'function' ? module.stop : async () => {},
            getStatus: typeof module.getStatus === 'function' ? module.getStatus : () => 'registered',
        });
        modules.set(module.id, definition);
        enabled.set(module.id, module.enabled !== false);
        return definition;
    }

    /**
     * Return a stable topological ordering. Registration order breaks ties,
     * so startup remains predictable without requiring a separate priority.
     */
    function resolveOrder() {
        const order = [];
        const visiting = new Set();
        const visited = new Set();
        const path = [];

        function visit(id) {
            if (visited.has(id)) return;
            if (visiting.has(id)) {
                const start = path.indexOf(id);
                const cycle = [...path.slice(start), id].join(' -> ');
                throw new Error('Module dependency cycle detected: ' + cycle);
            }

            const module = modules.get(id);
            if (!module) {
                const owner = path[path.length - 1];
                throw new Error('Unknown dependency "' + id + '"' + (owner ? ' required by "' + owner + '"' : '') + '.');
            }

            visiting.add(id);
            path.push(id);
            for (const dependency of module.dependsOn) visit(dependency);
            path.pop();
            visiting.delete(id);
            visited.add(id);
            order.push(id);
        }

        for (const id of modules.keys()) visit(id);
        return order;
    }

    async function startOne(id, context, dependencyChain = []) {
        const module = modules.get(id);
        if (!module) throw new Error('Unknown module: ' + id);
        if (!enabled.get(id)) {
            throw new Error('Module "' + id + '" is disabled' + (dependencyChain.length ? ' but is required by "' + dependencyChain[dependencyChain.length - 1] + '"' : '') + '.');
        }
        if (started.has(id)) return { id, started: true, alreadyStarted: true };

        if (dependencyChain.includes(id)) {
            throw new Error('Module dependency cycle detected: ' + [...dependencyChain, id].join(' -> '));
        }

        for (const dependency of module.dependsOn) {
            await startOne(dependency, context, [...dependencyChain, id]);
        }

        try {
            await module.start(context);
            started.add(id);
            return { id, started: true };
        } catch (error) {
            report('[Unbound Toolbox] module "' + id + '" failed to start', error);
            throw error;
        }
    }

    async function startWithRollback(id, context) {
        const startedBefore = new Set(started);
        try {
            return await startOne(id, context);
        } catch (error) {
            // Directly enabling a module may have started its dependencies first.
            // Roll back only dependencies started by this attempt, in reverse order;
            // modules that were already running before the attempt remain untouched.
            const newlyStarted = [...started].filter(moduleId => !startedBefore.has(moduleId));
            for (const moduleId of newlyStarted.reverse()) {
                try { await stopOne(moduleId, context); }
                catch (rollbackError) {
                    report('[Unbound Toolbox] failed to roll back dependency "' + moduleId + '" after startup failure', rollbackError);
                }
            }
            throw error;
        }
    }

    async function stopOne(id, context) {
        const module = modules.get(id);
        if (!module) throw new Error('Unknown module: ' + id);
        if (!started.has(id)) return { id, stopped: true, alreadyStopped: true };

        const dependents = [...modules.values()]
            .filter(item => item.dependsOn.includes(id) && started.has(item.id))
            .map(item => item.id);
        if (dependents.length) {
            throw new Error('Cannot stop "' + id + '" while dependent modules are running: ' + dependents.join(', '));
        }

        try {
            await module.stop(context);
            started.delete(id);
            return { id, stopped: true };
        } catch (error) {
            // A failed teardown may leave resources active; keep the running flag.
            report('[Unbound Toolbox] module "' + id + '" failed to stop', error);
            throw error;
        }
    }

    async function startAllInternal(context) {
        const order = resolveOrder();
        const results = [];
        const outcomes = new Map();
        for (const id of order) {
            if (!enabled.get(id)) {
                const result = { id, ok: true, skipped: true };
                results.push(result);
                outcomes.set(id, result);
                continue;
            }

            const module = modules.get(id);
            const blockedBy = module.dependsOn.find(dependency =>
                !enabled.get(dependency) || outcomes.get(dependency)?.ok === false
            );
            if (blockedBy) {
                const error = new Error(
                    'Dependency "' + blockedBy + '" is unavailable; cannot start "' + id + '".'
                );
                const result = { id, ok: false, error };
                results.push(result);
                outcomes.set(id, result);
                continue;
            }

            try {
                await startOne(id, context);
                const result = { id, ok: true };
                results.push(result);
                outcomes.set(id, result);
            } catch (error) {
                const result = { id, ok: false, error };
                results.push(result);
                outcomes.set(id, result);
            }
        }
        return results;
    }

    async function stopAllInternal(context) {
        // If a graph is incomplete, still make a best-effort reverse registration
        // shutdown rather than abandoning already-running modules.
        let order;
        try {
            order = resolveOrder();
        } catch (error) {
            report('[Unbound Toolbox] dependency graph invalid during shutdown; using reverse registration order', error);
            order = [...modules.keys()];
        }

        const results = [];
        for (const id of order.reverse()) {
            if (!started.has(id)) continue;
            try {
                results.push(await stopOne(id, context));
            } catch (error) {
                results.push({ id, stopped: false, error });
            }
        }
        return results;
    }

    function start(id, context) {
        return enqueue(async () => {
            // Validate the complete graph before changing runtime state.
            resolveOrder();
            return startWithRollback(id, context);
        });
    }

    function stop(id, context) {
        return enqueue(() => stopOne(id, context));
    }

    function startAll(context) {
        return enqueue(() => startAllInternal(context));
    }

    function stopAll(context) {
        return enqueue(() => stopAllInternal(context));
    }

    function setEnabled(id, value, context) {
        return enqueue(async () => {
            if (!modules.has(id)) throw new Error('Unknown module: ' + id);
            const next = Boolean(value);
            if (enabled.get(id) === next) {
                return next ? startWithRollback(id, context) : stopOne(id, context);
            }

            if (next) {
                enabled.set(id, true);
                try {
                    resolveOrder();
                    return await startWithRollback(id, context);
                } catch (error) {
                    enabled.set(id, false);
                    throw error;
                }
            }

            await stopOne(id, context);
            enabled.set(id, false);
            return { id, enabled: false, stopped: true };
        });
    }

    function list() {
        return [...modules.values()].map(module => {
            let status;
            try { status = module.getStatus(); }
            catch (error) { status = 'status-error: ' + (error?.message ?? String(error)); }
            return {
                id: module.id,
                name: module.name,
                description: module.description,
                version: module.version,
                enabled: enabled.get(module.id) === true,
                started: started.has(module.id),
                status,
                dependsOn: [...module.dependsOn],
            };
        });
    }

    return Object.freeze({
        register,
        start,
        stop,
        startAll,
        stopAll,
        setEnabled,
        list,
        get: id => modules.get(id) ?? null,
        isEnabled: id => enabled.get(id) === true,
        isStarted: id => started.has(id),
    });
}
