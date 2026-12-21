import test from 'node:test';
import assert from 'node:assert/strict';
import { createModuleManager } from '../core/module-manager.js';
import { parseRepositoryInput, validateCatalog, rawFileUrl } from '../resources/github-library.js';
import { parsePresetText } from '../modules/presets/parser.js';
import { parseCharacterJson } from '../modules/characters/parser.js';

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
