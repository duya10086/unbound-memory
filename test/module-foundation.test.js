import test from 'node:test';
import assert from 'node:assert/strict';
import { createModuleManager } from '../core/module-manager.js';
import { parseRepositoryInput, validateCatalog, rawFileUrl } from '../resources/github-library.js';
import { parsePresetText } from '../modules/presets/parser.js';
import { parseCharacterJson } from '../modules/characters/parser.js';
import { isValidResourceVersion, repositoryApiRoot } from '../modules/library-center.js';

test('module manager isolates module startup failures', async () => {
    const errors = [];
    const manager = createModuleManager({ onError: (...args) => errors.push(args) });
    manager.register({ id: 'memory', name: 'Memory', start: async () => {} });
    manager.register({ id: 'broken', start: async () => { throw new Error('expected'); } });
    const results = await manager.startAll({});
    assert.deepEqual(results.map(item => item.ok), [true, false]);
    assert.equal(manager.list()[0].started, true);
    assert.equal(errors.length, 1);
});

test('GitHub repository input accepts owner/name and URL forms', () => {
    assert.equal(parseRepositoryInput('owner/library').fullName, 'owner/library');
    assert.equal(parseRepositoryInput('https://github.com/owner/library.git').fullName, 'owner/library');
    assert.throws(() => parseRepositoryInput('not-a-repository'), /仓库地址/);
});

test('resource catalog rejects unsafe paths and duplicate IDs', () => {
    assert.throws(() => validateCatalog({ resources: [{ id: 'x', type: 'preset', path: '../secret' }] }), /路径无效/);
    assert.throws(() => validateCatalog({ resources: [
        { id: 'x', type: 'preset', path: 'official/presets/a.json' },
        { id: 'x', type: 'character', path: 'official/characters/a.png' },
    ] }), /重复/);
});

test('raw resource URL is deterministic and encodes path segments', () => {
    assert.equal(rawFileUrl('owner/library', 'presets/my preset.json'), 'https://raw.githubusercontent.com/owner/library/main/presets/my%20preset.json');
});

test('preset parser preserves source and detects prompt and variable fields', () => {
    const parsed = parsePresetText(JSON.stringify({
        prompts: [{ name: 'main', content: 'hello' }],
        prompt_order: [],
        custom_variables: { tone: 'warm' },
    }), 'test.json');
    assert.equal(parsed.raw.prompts[0].content, 'hello');
    assert.ok(parsed.promptFields.some(field => field.key === 'prompts'));
    assert.ok(parsed.variables.some(field => field.key === 'custom_variables'));
});

test('character parser recognizes V2-style data without discarding raw fields', () => {
    const parsed = parseCharacterJson(JSON.stringify({
        spec: 'chara_card_v2',
        data: { name: 'Test', description: 'desc', personality: 'calm', extensions: { custom: true } },
    }), 'test.json');
    assert.equal(parsed.name, 'Test');
    assert.equal(parsed.spec, 'chara_card_v2');
    assert.equal(parsed.raw.data.extensions.custom, true);
});

import { registerPlatformAdapter, getPlatformAdapter, listPlatformAdapters } from '../adapters/registry.js';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

test('platform adapter registry stores independent host adapters', () => {
    const adapter = { id: 'test-host', label: 'Test Host', importCharacter() {}, importPreset() {} };
    registerPlatformAdapter(adapter);
    assert.equal(getPlatformAdapter('test-host'), adapter);
    assert.deepEqual(listPlatformAdapters(), [{ id: 'test-host', label: 'Test Host' }]);
    assert.equal(getPlatformAdapter('missing'), null);
});

test('SillyTavern character import uses the native multipart contract', async () => {
    const appended = [];
    class FakeFormData { append(...args) { appended.push(args); } }
    let request;
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, json: async () => ({ file_name: 'Imported.png' }) };
        },
    });
    const file = { name: 'card.png' };
    const result = await adapter.importCharacter(file);
    assert.equal(request.url, '/api/characters/import');
    assert.equal(request.options.method, 'POST');
    assert.deepEqual(appended.map(row => row[0]), ['avatar', 'file_type']);
    assert.equal(appended[1][1], 'png');
    assert.equal(result.fileName, 'Imported.png');
});

test('SillyTavern preset import saves under a new name and uses native headers', async () => {
    let request;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ main_api: 'openai', getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }) }),
        fetchImpl: async (url, options) => {
            request = { url, options };
            const body = JSON.parse(options.body);
            return { ok: true, json: async () => ({ name: body.name }) };
        },
    });
    const file = { name: 'preset.json', text: async () => JSON.stringify({ temperature: 0.7 }) };
    const result = await adapter.importPreset(file, { name: 'My Preset' });
    const body = JSON.parse(request.options.body);
    assert.equal(request.url, '/api/presets/save');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test');
    assert.equal(body.apiId, 'openai');
    assert.equal(body.preset.temperature, 0.7);
    assert.match(body.name, /^My Preset - 导入 /);
    assert.equal(result.name, body.name);
});

test('SillyTavern preset import rejects unsupported API ids', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ main_api: 'unsupported', getRequestHeaders: () => ({}) }),
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    const file = { name: 'preset.json', text: async () => '{}' };
    await assert.rejects(adapter.importPreset(file), /不支持/);
});


test('resource upload validates semantic versions and normalizes GitHub repository URLs', () => {
    assert.equal(isValidResourceVersion('1.0.0'), true);
    assert.equal(isValidResourceVersion('2.3.4-beta.1'), true);
    assert.equal(isValidResourceVersion('v1.0.0'), false);
    assert.equal(isValidResourceVersion('1.0'), false);
    assert.equal(repositoryApiRoot('https://github.com/duya10086/u-assets-7f3c2'), 'https://api.github.com/repos/duya10086/u-assets-7f3c2');
    assert.equal(repositoryApiRoot('duya10086/u-assets-7f3c2'), 'https://api.github.com/repos/duya10086/u-assets-7f3c2');
});


test('module manager starts independent modules with shared context and stops in reverse order', async () => {
    const manager = createModuleManager();
    const calls = [];
    manager.register({
        id: 'memory-engine',
        start: async context => calls.push(['start-memory', context.session]),
        stop: async context => calls.push(['stop-memory', context.session]),
    });
    manager.register({
        id: 'resource-center',
        start: async context => calls.push(['start-resource', context.root]),
        stop: async context => calls.push(['stop-resource', context.root]),
    });
    const context = { session: 'chat-a', root: 'panel-root' };
    const results = await manager.startAll(context);
    assert.deepEqual(results.map(result => result.ok), [true, true]);
    assert.deepEqual(calls, [['start-memory', 'chat-a'], ['start-resource', 'panel-root']]);
    await manager.stopAll(context);
    assert.deepEqual(calls.slice(2), [['stop-resource', 'panel-root'], ['stop-memory', 'chat-a']]);
    assert.equal(manager.list().some(module => module.started), false);
});


test('SillyTavern character import reports HTTP and host-level failures', async () => {
    class FakeFormData { append() {} }
    const httpFailure = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        fetchImpl: async () => ({ ok: false, status: 500 }),
    });
    await assert.rejects(httpFailure.importCharacter({ name: 'card.png' }), /HTTP 500/);

    const hostFailure = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        fetchImpl: async () => ({ ok: true, json: async () => ({ error: 'invalid card' }) }),
    });
    await assert.rejects(hostFailure.importCharacter({ name: 'card.png' }), /未能完成角色卡导入/);
});

test('SillyTavern preset import validates JSON and runtime before sending requests', async () => {
    let runtimeCalls = 0;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => {
            runtimeCalls++;
            return { main_api: 'openai', getRequestHeaders: () => ({}) };
        },
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(
        adapter.importPreset({ name: 'broken.json', text: async () => '{bad' }),
        /无法解析/,
    );
    assert.equal(runtimeCalls, 0);

    const missingHeaders = createSillyTavernAdapter({
        getRuntime: async () => ({ main_api: 'openai' }),
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(
        missingHeaders.importPreset({ name: 'preset.json', text: async () => '{}' }),
        /无法读取 SillyTavern 请求头/,
    );
});

test('SillyTavern preset import rejects HTTP errors and malformed success responses', async () => {
    const httpFailure = createSillyTavernAdapter({
        getRuntime: async () => ({ main_api: 'openai', getRequestHeaders: () => ({}) }),
        fetchImpl: async () => ({ ok: false, status: 500 }),
    });
    await assert.rejects(
        httpFailure.importPreset({ name: 'preset.json', text: async () => '{}' }),
        /HTTP 500/,
    );

    const malformedSuccess = createSillyTavernAdapter({
        getRuntime: async () => ({ main_api: 'openai', getRequestHeaders: () => ({}) }),
        fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    });
    await assert.rejects(
        malformedSuccess.importPreset({ name: 'preset.json', text: async () => '{}' }),
        /未返回已保存的预设名称/,
    );
});


test('module manager can stop one module without stopping its peers', async () => {
    const manager = createModuleManager();
    const calls = [];
    manager.register({ id: 'memory-engine', start: async () => calls.push('start-memory'), stop: async () => calls.push('stop-memory') });
    manager.register({ id: 'resource-center', start: async () => calls.push('start-resource'), stop: async () => calls.push('stop-resource') });
    await manager.startAll({});
    await manager.stop('resource-center', {});
    assert.deepEqual(calls, ['start-memory', 'start-resource', 'stop-resource']);
    assert.deepEqual(manager.list().map(module => [module.id, module.started]), [
        ['memory-engine', true],
        ['resource-center', false],
    ]);
    await manager.stop('resource-center', {});
    assert.deepEqual(calls, ['start-memory', 'start-resource', 'stop-resource']);
    await assert.rejects(manager.stop('missing', {}), /Unknown module/);
});


test('module manager coalesces concurrent starts for the same module', async () => {
    const manager = createModuleManager();
    let releaseStart;
    let startCalls = 0;
    manager.register({
        id: 'resource-center',
        start: () => {
            startCalls++;
            return new Promise(resolve => { releaseStart = resolve; });
        },
    });
    const first = manager.start('resource-center', {});
    const second = manager.start('resource-center', {});
    assert.equal(manager.list()[0].starting, true);
    await Promise.resolve();
    assert.equal(startCalls, 1);
    releaseStart();
    await Promise.all([first, second]);
    assert.equal(manager.list()[0].started, true);
});

test('module stop waits for an in-flight start and stopAll includes starting modules', async () => {
    const manager = createModuleManager();
    const calls = [];
    let releaseStart;
    manager.register({
        id: 'memory-engine',
        start: () => {
            calls.push('start');
            return new Promise(resolve => { releaseStart = resolve; });
        },
        stop: async () => calls.push('stop'),
    });
    const start = manager.start('memory-engine', {});
    const stopAll = manager.stopAll({});
    await Promise.resolve();
    assert.deepEqual(calls, ['start']);
    releaseStart();
    await Promise.all([start, stopAll]);
    assert.deepEqual(calls, ['start', 'stop']);
    assert.equal(manager.list()[0].started, false);
});

test('module manager coalesces concurrent stops for the same module', async () => {
    const manager = createModuleManager();
    let releaseStop;
    let stopCalls = 0;
    manager.register({
        id: 'resource-center',
        start: async () => {},
        stop: () => {
            stopCalls++;
            return new Promise(resolve => { releaseStop = resolve; });
        },
    });
    await manager.start('resource-center', {});
    const first = manager.stop('resource-center', {});
    const second = manager.stop('resource-center', {});
    assert.equal(manager.list()[0].stopping, true);
    await Promise.resolve();
    assert.equal(stopCalls, 1);
    releaseStop();
    await Promise.all([first, second]);
    assert.equal(manager.list()[0].started, false);
});


test('module manager clears in-flight locks when hooks throw synchronously', async () => {
    const manager = createModuleManager({ onError: () => {} });
    manager.register({ id: 'memory-engine', start: () => { throw new Error('sync start'); } });
    await assert.rejects(manager.start('memory-engine', {}), /sync start/);
    assert.equal(manager.list()[0].starting, false);
    assert.equal(manager.list()[0].started, false);

    const stopping = createModuleManager({ onError: () => {} });
    stopping.register({
        id: 'resource-center',
        start: async () => {},
        stop: () => { throw new Error('sync stop'); },
    });
    await stopping.start('resource-center', {});
    await assert.rejects(stopping.stop('resource-center', {}), /sync stop/);
    assert.equal(stopping.list()[0].stopping, false);
    assert.equal(stopping.list()[0].started, false);
});
