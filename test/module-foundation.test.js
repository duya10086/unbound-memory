import test from 'node:test';
import assert from 'node:assert/strict';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

function makeManager({ names = ['Default'], selected = 'Default', keyed = false } = {}) {
    const options = names.map(name => ({ value: name, textContent: name, selected: name === selected }));
    const select = [{
        options,
        append(option) { this.options.push(option); },
        ownerDocument: { createElement: () => ({ value: '', textContent: '', selected: false }) },
    }];
    const presets = [];
    const presetNames = keyed ? [] : {};
    const manager = {
        select,
        saved: [],
        getAllPresets: () => options.map(option => option.textContent),
        getPresetList: () => ({ presets, preset_names: presetNames }),
        isKeyedApi: () => keyed,
        getSelectedPresetName: () => options.find(option => option.selected)?.textContent ?? '',
        async savePreset(name, preset, options) { this.saved.push({ name, preset, options }); },
    };
    return manager;
}

function makeFile(value, name = 'test.json') {
    return { name, text: async () => typeof value === 'string' ? value : JSON.stringify(value) };
}

test('preset parser and adapter use native manager without selecting imported preset', async () => {
    const manager = makeManager({ names: ['Default', 'Story'] });
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({
            getRequestHeaders: () => ({}),
            main_api: 'openai',
            getPresetManager: () => manager,
        }),
        fetchImpl: async () => { throw new Error('direct endpoint must not be used'); },
    });
    const result = await adapter.importPreset(makeFile({ prompts: [{ name: 'system', content: 'test' }] }), { name: 'Story.json' });
    assert.equal(result.apiId, 'openai');
    assert.match(result.name, /^Story - 导入 /);
    assert.equal(manager.saved.length, 1);
    assert.deepEqual(manager.saved[0].options, { skipUpdate: true });
    assert.equal(manager.getSelectedPresetName(), 'Default');
    assert.equal(manager.select[0].options.at(-1).textContent, result.name);
    assert.equal(manager.select[0].options.at(-1).selected, false);
});

test('preset importer resolves name collisions without overwriting existing presets', async () => {
    const manager = makeManager({ names: ['Default', 'Imported - 导入 2026-12-25T00-00-00-000Z'] });
    const fixedDate = Date;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'openai', getPresetManager: () => manager }),
    });
    const result = await adapter.importPreset(makeFile({ prompts: [] }), { name: 'Imported' });
    assert.match(result.name, /^Imported - 导入 /);
    assert.notEqual(result.name, manager.getAllPresets()[1]);
    assert.equal(manager.saved.length, 1);
});

test('preset importer rejects unsupported API types before saving', async () => {
    let saved = false;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'unknown', getPresetManager: () => { saved = true; } }),
    });
    await assert.rejects(adapter.importPreset(makeFile({ prompts: [] })), /不支持/);
    assert.equal(saved, false);
});

test('preset importer rejects invalid JSON and non-object payloads', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}), main_api: 'openai', getPresetManager: () => makeManager() }),
    });
    await assert.rejects(adapter.importPreset(makeFile('{')), /无法解析/);
    await assert.rejects(adapter.importPreset(makeFile('[]')), /必须是 JSON 对象/);
});
