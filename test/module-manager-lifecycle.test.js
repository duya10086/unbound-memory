import test from 'node:test';
import assert from 'node:assert/strict';
import { createModuleManager } from '../core/module-manager.js';

test('start resolves dependencies even when dependents were registered first', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({ id: 'feature', dependsOn: ['service'], start: async () => calls.push('feature:start') });
    manager.register({ id: 'service', start: async () => calls.push('service:start') });

    await manager.start('feature', {});
    assert.deepEqual(calls, ['service:start', 'feature:start']);
    assert.equal(manager.isStarted('service'), true);
    assert.equal(manager.isStarted('feature'), true);
});

test('startAll uses stable topological order and stopAll uses reverse dependency order', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({ id: 'leaf', dependsOn: ['middle'], start: async () => calls.push('leaf:start'), stop: async () => calls.push('leaf:stop') });
    manager.register({ id: 'middle', dependsOn: ['root'], start: async () => calls.push('middle:start'), stop: async () => calls.push('middle:stop') });
    manager.register({ id: 'root', start: async () => calls.push('root:start'), stop: async () => calls.push('root:stop') });
    await manager.startAll({});
    assert.deepEqual(calls, ['root:start', 'middle:start', 'leaf:start']);

    await manager.stopAll({});
    assert.deepEqual(calls.slice(3), ['leaf:stop', 'middle:stop', 'root:stop']);
    assert.equal(manager.list().some(item => item.started), false);
});

test('missing dependencies and cycles fail before any module starts', async () => {
    let starts = 0;
    const missing = createModuleManager();
    missing.register({ id: 'feature', dependsOn: ['absent'], start: async () => { starts += 1; } });
    await assert.rejects(missing.startAll({}), /Unknown dependency "absent"/);
    assert.equal(starts, 0);

    const cyclic = createModuleManager();
    cyclic.register({ id: 'alpha', dependsOn: ['beta'], start: async () => { starts += 1; } });
    cyclic.register({ id: 'beta', dependsOn: ['alpha'], start: async () => { starts += 1; } });
    await assert.rejects(cyclic.start('alpha', {}), /dependency cycle/i);
    assert.equal(starts, 0);
});

test('disabled dependencies prevent dependent startup and can be enabled later', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({ id: 'service', enabled: false, start: async () => calls.push('service:start') });
    manager.register({ id: 'feature', dependsOn: ['service'], start: async () => calls.push('feature:start') });

    await assert.rejects(manager.start('feature', {}), /disabled/);
    assert.deepEqual(calls, []);
    await manager.setEnabled('service', true, {});
    await manager.start('feature', {});
    assert.deepEqual(calls, ['service:start', 'feature:start']);
});

test('failed stop retains running state and blocks dependency shutdown', async () => {
    const errors = [];
    const manager = createModuleManager({ onError: (...args) => errors.push(args) });
    manager.register({ id: 'service', stop: async () => { throw new Error('teardown failed'); } });
    manager.register({ id: 'feature', dependsOn: ['service'] });
    await manager.startAll({});

    await assert.rejects(manager.stop('service', {}), /dependent modules/);
    await manager.stop('feature', {});
    await assert.rejects(manager.stop('service', {}), /teardown failed/);
    assert.equal(manager.isStarted('service'), true);
    assert.equal(errors.length, 1);
});

test('concurrent lifecycle calls are serialized and do not double-start a module', async () => {
    let starts = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const manager = createModuleManager();
    manager.register({ id: 'service', start: async () => { starts += 1; await gate; } });

    const first = manager.start('service', {});
    const second = manager.start('service', {});
    await Promise.resolve();
    release();
    const results = await Promise.all([first, second]);

    assert.equal(starts, 1);
    assert.equal(results[1].alreadyStarted, true);
});

test('status callback failures do not break module listing', () => {
    const manager = createModuleManager();
    manager.register({ id: 'service', getStatus: () => { throw new Error('status unavailable'); } });
    assert.match(manager.list()[0].status, /status-error: status unavailable/);
});

test('startAll does not retry a dependency that already failed in the same pass', async () => {
    let dependencyAttempts = 0;
    let dependentStarts = 0;
    const manager = createModuleManager();
    manager.register({
        id: 'service',
        start: async () => { dependencyAttempts += 1; throw new Error('service unavailable'); },
    });
    manager.register({
        id: 'feature',
        dependsOn: ['service'],
        start: async () => { dependentStarts += 1; },
    });

    const results = await manager.startAll({});
    assert.deepEqual(results.map(item => item.ok), [false, false]);
    assert.equal(dependencyAttempts, 1);
    assert.equal(dependentStarts, 0);
});
