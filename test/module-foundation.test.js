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

test('preset parser strips the JSON extension from the fallback display name', () => {
    const parsed = parsePresetText(JSON.stringify({ temperature: 0.7 }), 'my-preset.json');
    assert.equal(parsed.name, 'my-preset');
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
        getRuntime: async () => ({ getRequestHeaders: options => options?.omitContentType ? { 'X-CSRF-Token': 'test' } : { 'X-CSRF-Token': 'test' } }),
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, json: async () => ({ file_name: 'Imported.png' }) };
        },
    });
    const file = { name: 'card.png' };
    const result = await adapter.importCharacter(file);
    assert.equal(request.url, '/api/characters/import');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test');
    assert.equal(request.options.cache, 'no-cache');
    assert.deepEqual(appended.map(row => row[0]), ['avatar', 'file_type']);
    assert.equal(appended[1][1], 'png');
    assert.equal(result.fileName, 'Imported.png');
});

function makePresetManager({ names = ['Default'], selected = 'Default', keyed = false } = {}) {
    const options = names.map(name => ({ value: name, textContent: name, selected: name === selected }));
    const select = [{
        options,
        append(option) { this.options.push(option); },
        ownerDocument: { createElement: () => ({ value: '', textContent: '', selected: false }) },
    }];
    const presets = [];
    const presetNames = keyed ? [] : {};
    return {
        select,
        saved: [],
        getAllPresets: () => options.map(option => option.textContent),
        getPresetList: () => ({ presets, preset_names: presetNames }),
        isKeyedApi: () => keyed,
        getSelectedPresetName: () => options.find(option => option.selected)?.textContent ?? '',
        async savePreset(name, preset, options) { this.saved.push({ name, preset, options }); },
    };
}

function makePresetFile(value, name = 'test.json') {
    return { name, text: async () => typeof value === 'string' ? value : JSON.stringify(value) };
}

test('preset importer uses native manager without selecting imported preset', async () => {
    const manager = makePresetManager({ names: ['Default', 'Story'] });
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'openai' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => manager }),
        fetchImpl: async () => { throw new Error('direct endpoint must not be used'); },
    });
    const result = await adapter.importPreset(makePresetFile({ prompts: [{ name: 'system', content: 'test' }] }), { name: 'Story.json' });
    assert.equal(result.apiId, 'openai');
    assert.match(result.name, /^Story - 导入 /);
    assert.equal(manager.saved.length, 1);
    assert.deepEqual(manager.saved[0].options, { skipUpdate: true });
    assert.equal(manager.getSelectedPresetName(), 'Default');
    assert.equal(manager.select[0].options.at(-1).textContent, result.name);
    assert.equal(manager.select[0].options.at(-1).selected, false);
});

test('preset importer resolves name collisions without overwriting existing presets', async () => {
    const manager = makePresetManager({ names: ['Default', 'Imported - 导入 2026-12-25T00-00-00-000Z'] });
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'openai' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => manager }),
    });
    const result = await adapter.importPreset(makePresetFile({ prompts: [] }), { name: 'Imported' });
    assert.match(result.name, /^Imported - 导入 /);
    assert.notEqual(result.name, manager.getAllPresets()[1]);
    assert.equal(manager.saved.length, 1);
});

test('NovelAI imported preset uses the same converted shape in the in-memory list', async () => {
    const manager = makePresetManager({ names: ['Default'] });
    const source = { presetVersion: 3, parameters: { temperature: 0.7 } };
    const converted = { temperature: 0.7, max_context: 8000 };
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'novel' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => manager }),
        getNovelSettingsModule: async () => ({ convertNovelPreset: value => value.presetVersion === 3 ? converted : value }),
    });
    await adapter.importPreset(makePresetFile(source), { name: 'Novel' });
    assert.deepEqual(manager.saved[0].preset, source);
    assert.deepEqual(manager.getPresetList().presets[0], converted);
});

test('preset importer rejects unsupported API types before saving', async () => {
    let called = false;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'unknown' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => { called = true; return null; } }),
    });
    await assert.rejects(adapter.importPreset(makePresetFile({ prompts: [] })), /不支持/);
    assert.equal(called, false);
});

test('preset importer rejects invalid JSON and non-object payloads', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'openai' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => makePresetManager() }),
    });
    await assert.rejects(adapter.importPreset(makePresetFile('{')), /无法解析/);
    await assert.rejects(adapter.importPreset(makePresetFile('[]')), /必须是 JSON 对象/);
});

test('resource upload validates semantic versions and normalizes GitHub repository URLs', () => {
    assert.equal(isValidResourceVersion('1.0.0'), true);
    assert.equal(isValidResourceVersion('2.3.4-beta.1'), true);
    assert.equal(isValidResourceVersion('v1.0.0'), false);
    assert.equal(isValidResourceVersion('1.0'), false);
    assert.equal(repositoryApiRoot('https://github.com/duya10086/u-assets-7f3c2'), 'https://api.github.com/repos/duya10086/u-assets-7f3c2');
    assert.equal(repositoryApiRoot('duya10086/u-assets-7f3c2'), 'https://api.github.com/repos/duya10086/u-assets-7f3c2');
});


test('module manager supports dependency order and enable/disable lifecycle', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({ id: 'terminal', start: async () => calls.push('terminal:start'), stop: async () => calls.push('terminal:stop') });
    manager.register({ id: 'prompt', dependsOn: ['terminal'], start: async () => calls.push('prompt:start'), stop: async () => calls.push('prompt:stop') });
    await manager.startAll({});
    assert.deepEqual(calls, ['terminal:start', 'prompt:start']);
    await assert.rejects(manager.setEnabled('terminal', false, {}), /dependent modules/);
    await manager.setEnabled('prompt', false, {});
    await manager.setEnabled('terminal', false, {});
    assert.deepEqual(calls.slice(-2), ['prompt:stop', 'terminal:stop']);
    assert.equal(manager.list().find(item => item.id === 'prompt').enabled, false);
});

test('disabled modules are skipped during startup and can be enabled later', async () => {
    let starts = 0;
    const manager = createModuleManager();
    manager.register({ id: 'optional', enabled: false, start: async () => { starts += 1; } });
    const results = await manager.startAll({});
    assert.deepEqual(results, [{ id: 'optional', ok: true, skipped: true }]);
    assert.equal(starts, 0);
    await manager.setEnabled('optional', true, {});
    assert.equal(starts, 1);
    assert.equal(manager.isStarted('optional'), true);
});


import { readBoundedResourceBlob } from '../resources/download-limits.js';

test('resource downloads reject oversized content-length before reading the body', async () => {
    let read = false;
    const response = {
        headers: { get: name => name === 'content-length' ? String(21 * 1024 * 1024) : null },
        blob: async () => { read = true; return new Blob(['x']); },
    };
    await assert.rejects(readBoundedResourceBlob(response), /20 MB 下载上限/);
    assert.equal(read, false);
});

test('resource downloads also enforce the size limit when content-length is absent or inaccurate', async () => {
    const tooLarge = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]);
    await assert.rejects(readBoundedResourceBlob({
        headers: { get: () => null },
        blob: async () => tooLarge,
    }), /20 MB 下载上限/);
    await assert.rejects(readBoundedResourceBlob({
        headers: { get: () => '1' },
        blob: async () => tooLarge,
    }), /20 MB 下载上限/);
    const accepted = await readBoundedResourceBlob({
        headers: { get: () => null },
        blob: async () => new Blob(['small']),
    });
    assert.equal(await accepted.text(), 'small');
});


test('failed direct module startup rolls back dependencies started by that attempt', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({
        id: 'storage',
        start: async () => calls.push('storage:start'),
        stop: async () => calls.push('storage:stop'),
    });
    manager.register({
        id: 'workspace',
        enabled: false,
        dependsOn: ['storage'],
        start: async () => { calls.push('workspace:start'); throw new Error('workspace failed'); },
    });
    await assert.rejects(manager.setEnabled('workspace', true, {}), /workspace failed/);
    assert.deepEqual(calls, ['storage:start', 'workspace:start', 'storage:stop']);
    assert.equal(manager.isStarted('storage'), false);
    assert.equal(manager.isEnabled('workspace'), false);
});

test('failed module startup does not stop dependencies that were already running', async () => {
    const calls = [];
    const manager = createModuleManager();
    manager.register({
        id: 'storage',
        start: async () => calls.push('storage:start'),
        stop: async () => calls.push('storage:stop'),
    });
    manager.register({
        id: 'workspace',
        enabled: false,
        dependsOn: ['storage'],
        start: async () => { throw new Error('workspace failed'); },
    });
    await manager.start('storage', {});
    await assert.rejects(manager.setEnabled('workspace', true, {}), /workspace failed/);
    assert.deepEqual(calls, ['storage:start']);
    assert.equal(manager.isStarted('storage'), true);
});


test('streaming resource downloads stop reading as soon as the byte limit is exceeded', async () => {
    let cancelled = false;
    let reads = 0;
    const response = {
        headers: { get: () => null },
        body: {
            getReader: () => ({
                async read() {
                    reads += 1;
                    return { done: false, value: new Uint8Array(12 * 1024 * 1024) };
                },
                async cancel() { cancelled = true; },
                releaseLock() {},
            }),
        },
        blob: async () => { throw new Error('stream path should be used'); },
    };
    await assert.rejects(readBoundedResourceBlob(response), /20 MB 下载上限/);
    assert.equal(cancelled, true);
    assert.equal(reads, 2);
});


test('resource catalogs enforce item and metadata size limits', () => {
    assert.throws(() => validateCatalog({
        resources: Array.from({ length: 10_001 }, (_, index) => ({
            id: 'item-' + index, type: 'preset', path: 'presets/' + index + '.json',
        })),
    }), /10,000 项上限/);
    assert.throws(() => validateCatalog({
        resources: [{ id: 'oversized', type: 'preset', path: 'presets/a.json', preview: 'x'.repeat(4001) }],
    }), /元数据长度无效/);
});


test('NovelAI preset converter failure happens before any host preset is saved', async () => {
    const manager = makePresetManager({ names: ['Default'] });
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'novel' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => manager }),
        getNovelSettingsModule: async () => { throw new Error('converter unavailable'); },
    });
    await assert.rejects(adapter.importPreset(makePresetFile({ presetVersion: 3 }), { name: 'Novel' }), /converter unavailable/);
    assert.equal(manager.saved.length, 0);
});


test('resource upload version validation follows the same SemVer rules as catalog/update checks', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const ui = fs.readFileSync(path.join(root, 'modules/library-center.js'), 'utf8');
    assert.match(ui, /return compareVersions\(value, value\) === 0/);
});
