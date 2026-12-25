import test from 'node:test';
import assert from 'node:assert/strict';
import { createSillyTavernAdapter, getSillyTavernRuntimeModuleUrl } from '../adapters/sillytavern-1.19.1.js';

const runtime = { getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf' }), mainApi: 'openai' };

test('runtime context module resolves to SillyTavern public/scripts/st-context.js', () => {
    const base = 'https://example.test/public/scripts/extensions/third-party/unbound-memory/adapters/sillytavern-1.19.1.js';
    const resolved = getSillyTavernRuntimeModuleUrl(base);
    assert.equal(resolved.href, 'https://example.test/public/scripts/st-context.js');
});

test('local preset listing uses the native manager and marks the active preset without selecting anything', async () => {
    const manager = {
        getAllPresets: () => ['Default', 'Story'],
        getPresetList: () => ({
            presets: [{ temperature: 0.7 }, { temperature: 0.9 }],
            preset_names: { Default: 0, Story: 1 },
        }),
        isKeyedApi: () => false,
        getSelectedPresetName: () => 'Default',
    };
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime,
        getPresetManagerModule: async () => ({ getPresetManager: api => api === 'openai' ? manager : null }),
        fetchImpl: async () => { throw new Error('no request expected'); },
    });
    const result = await adapter.listPresets();
    assert.equal(result.apiId, 'openai');
    assert.equal(result.selectedName, 'Default');
    assert.deepEqual(result.presets.map(item => [item.name, item.selected, item.preset?.temperature]), [
        ['Default', true, 0.7],
        ['Story', false, 0.9],
    ]);
});

test('keyed preset managers map preset names by index without mutating the host list', async () => {
    const names = ['Default', 'Advanced'];
    const presets = [{ value: 1 }, { value: 2 }];
    const manager = {
        getAllPresets: () => [...names],
        getPresetList: () => ({ presets, preset_names: names }),
        isKeyedApi: () => true,
        getSelectedPresetName: () => 'Advanced',
    };
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ ...runtime, mainApi: 'context' }),
        getPresetManagerModule: async () => ({ getPresetManager: () => manager }),
    });
    const result = await adapter.listPresets();
    result.presets[1].preset.value = 999;
    assert.equal(presets[1].value, 2);
    assert.equal(result.presets[1].selected, true);
});

test('local character listing calls the native all-characters endpoint', async () => {
    let request;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime,
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, status: 200, json: async () => [
                { name: 'Alice', avatar: 'Alice.png', description: 'desc', tags: ['a'] },
                { name: 'invalid', avatar: null },
            ] };
        },
    });
    const result = await adapter.listCharacters();
    assert.equal(request.url, '/api/characters/all');
    assert.equal(request.options.method, 'POST');
    assert.deepEqual(JSON.parse(request.options.body), {});
    assert.deepEqual(result, [{ name: 'Alice', avatar: 'Alice.png', description: 'desc', tags: ['a'] }]);
});

test('character export validates the avatar and returns the requested native export format', async () => {
    let request;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime,
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, status: 200, blob: async () => new Blob(['card']) };
        },
    });
    await assert.rejects(adapter.exportCharacter('../Alice.png'), /文件名无效/);
    const result = await adapter.exportCharacter('Alice.png', 'png');
    assert.equal(request.url, '/api/characters/export');
    assert.deepEqual(JSON.parse(request.options.body), { avatar_url: 'Alice.png', format: 'png' });
    assert.equal(result.filename, 'Alice.png');
    assert.equal(await result.blob.text(), 'card');
});


test('local resource UI exposes read-only preset and character export without destructive controls', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const ui = fs.readFileSync(path.join(root, 'modules/library-center.js'), 'utf8');
    assert.match(ui, /本地预设/);
    assert.match(ui, /本地角色卡/);
    assert.match(ui, /本地世界书/);
    assert.match(ui, /adapter\.listPresets\(\)/);
    assert.match(ui, /adapter\.listWorldbooks\(\)/);
    assert.match(ui, /adapter\.exportWorldbook/);
    assert.match(ui, /adapter\.listCharacters\(\)/);
    assert.match(ui, /await load\(\); await loadLocalResources\(\)/);
    assert.match(ui, /findResourceUpdate/);
    assert.match(ui, /导入新版副本/);
    assert.match(ui, /onResourceInstalled/);
    assert.match(ui, /MAIN_API_CHANGED/);
    assert.match(ui, /localReloadRequested/);
    assert.match(ui, /removeListener\?\./);
    assert.match(ui, /个人资源文件上传失败或结果未能确认/);
    assert.match(ui, /failure\.resourceId = id/);
    assert.match(ui, /failure\.resourcePath = path/);
    assert.match(ui, /导出 JSON/);
    assert.match(ui, /for \(const format of \['json', 'png'\]\)/);
    assert.doesNotMatch(ui, /deleteCharacter|deletePreset|overwriteLocalResource/);
});


test('installed resource tracking is persisted by the terminal settings owner', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    assert.match(entry, /installedResources: \[\]/);
    assert.match(entry, /recordInstalledResource\(settings\.installedResources, entry\)/);
});


test('local worldbook listing and export use the native SillyTavern endpoints', async () => {
    const calls = [];
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            if (url === '/api/worldinfo/list') {
                return { ok: true, status: 200, json: async () => [{ file_id: 'World A', name: 'World A' }] };
            }
            return { ok: true, status: 200, json: async () => ({ name: 'World A', entries: { 1: { content: 'entry' } } }) };
        },
    });
    assert.deepEqual(await adapter.listWorldbooks(), [{ fileId: 'World A', name: 'World A' }]);
    const exported = await adapter.exportWorldbook('World A');
    assert.equal(exported.filename, 'World A.json');
    assert.match(await exported.blob.text(), /"entries"/);
    assert.equal(calls[0].url, '/api/worldinfo/list');
    assert.equal(calls[1].url, '/api/worldinfo/get');
    assert.deepEqual(JSON.parse(calls[1].options.body), { name: 'World A' });
});

test('worldbook export rejects path-like names before calling the host', async () => {
    let calls = 0;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime,
        fetchImpl: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; },
    });
    await assert.rejects(adapter.exportWorldbook('../secret'), /文件名无效/);
    assert.equal(calls, 0);
});


test('terminal groups platform modules by creation and resource-management responsibilities', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    assert.match(entry, /title: '创作系统'/);
    assert.match(entry, /title: '资源管理'/);
    assert.match(entry, /'prompt-orchestrator', 'memory-engine'/);
    assert.match(entry, /'resource-center'/);
    assert.match(entry, /resourceCenterHandle\?\.dispose/);
});
