import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createSillyTavernAdapter,
    SILLYTAVERN_PRESET_API_IDS,
} from '../adapters/sillytavern-1.19.1.js';

class FakeFormData {
    fields = [];
    append(...args) { this.fields.push(args); }
}

function response(payload, ok = true, status = 200) {
    return {
        ok,
        status,
        async json() { return payload; },
    };
}

function makeRuntime(main_api = 'openai') {
    return {
        main_api,
        getRequestHeaders(options) {
            return options?.omitContentType
                ? { 'X-CSRF-Token': 'csrf-token' }
                : { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-token' };
        },
    };
}

test('character import sends the host CSRF token and leaves multipart boundary to fetch', async () => {
    const calls = [];
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        getRuntime: async () => makeRuntime(),
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return response({ file_name: 'Imported.png' });
        },
    });
    const file = { name: 'Imported.png' };
    const result = await adapter.importCharacter(file);

    assert.deepEqual(result, { fileName: 'Imported.png', format: 'png' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/characters/import');
    assert.equal(calls[0].options.method, 'POST');
    assert.deepEqual(calls[0].options.headers, { 'X-CSRF-Token': 'csrf-token' });
    assert.ok(calls[0].options.body instanceof FakeFormData);
    assert.deepEqual(calls[0].options.body.fields, [
        ['avatar', file, 'Imported.png'],
        ['file_type', 'png'],
    ]);
});

test('character import rejects unsupported formats before making a request', async () => {
    let requested = false;
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        getRuntime: async () => makeRuntime(),
        fetchImpl: async () => { requested = true; return response({}); },
    });
    await assert.rejects(adapter.importCharacter({ name: 'preset.txt' }), /只导入 JSON 或 PNG/);
    assert.equal(requested, false);
});

test('preset import uses the current supported API ID and JSON CSRF headers', async () => {
    const calls = [];
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => makeRuntime('openai'),
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            const body = JSON.parse(options.body);
            return response({ name: body.name });
        },
    });
    const result = await adapter.importPreset({
        name: 'story.json',
        async text() { return JSON.stringify({ temperature: 0.8, top_p: 0.9 }); },
    }, { name: 'Story preset' });

    assert.equal(result.apiId, 'openai');
    assert.match(result.name, /^Story preset - 导入 /);
    assert.equal(calls[0].url, '/api/presets/save');
    assert.deepEqual(calls[0].options.headers, {
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'csrf-token',
    });
    assert.deepEqual(JSON.parse(calls[0].options.body).preset, { temperature: 0.8, top_p: 0.9 });
});

test('preset import refuses API IDs that the SillyTavern 1.19.1 endpoint cannot save', async () => {
    let requested = false;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => makeRuntime('makersuite'),
        fetchImpl: async () => { requested = true; return response({}); },
    });
    await assert.rejects(adapter.importPreset({
        name: 'gemini.json',
        async text() { return JSON.stringify({ temperature: 0.7 }); },
    }), /makersuite.*不支持/);
    assert.equal(requested, false);
});

test('supported preset API IDs match the native save endpoint switch cases', () => {
    assert.deepEqual([...SILLYTAVERN_PRESET_API_IDS].sort(), [
        'context', 'instruct', 'kobold', 'koboldhorde', 'novel',
        'openai', 'reasoning', 'sysprompt', 'textgenerationwebui',
    ]);
});
