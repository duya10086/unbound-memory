import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCatalog, downloadLibraryResource } from '../resources/github-library.js';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

test('worldbook catalog entries are restricted to worldbook folders', () => {
    const catalog = validateCatalog({ resources: [
        { id: 'lore-1', type: 'worldbook', path: 'official/worldbooks/lore.json', format: 'json' },
        { id: 'lore-2', type: 'worldbook', path: 'worldbooks/lore-2.json', format: 'json' },
    ] });
    assert.equal(catalog.resources.length, 2);
    assert.throws(() => validateCatalog({ resources: [
        { id: 'bad-lore', type: 'worldbook', path: 'presets/not-a-worldbook.json' },
    ] }), /文件路径无效/);
});

test('worldbook resources download through the same verified resource pipeline', async () => {
    let requestedUrl = '';
    const payload = Buffer.from(JSON.stringify({ entries: {} })).toString('base64');
    const response = await downloadLibraryResource('owner/library', {
        type: 'worldbook',
        path: 'worldbooks/lore.json',
    }, {
        accessToken: 'test-token',
        fetchImpl: async url => {
            requestedUrl = url;
            return {
                ok: true,
                json: async () => ({ type: 'file', encoding: 'base64', content: payload }),
            };
        },
    });
    assert.match(requestedUrl, /contents\/worldbooks\/lore.json/);
    assert.deepEqual(JSON.parse(await response.text()), { entries: {} });
});

test('SillyTavern worldbook import uses native upload API and avoids overwriting an existing book', async () => {
    const appended = [];
    class FakeFormData { append(...args) { appended.push(args); } }
    const requests = [];
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        getRuntime: async () => ({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }) }),
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            if (url === '/api/worldinfo/list') {
                return { ok: true, json: async () => [{ file_id: 'Lore', name: 'Lore' }] };
            }
            if (url === '/api/worldinfo/import') {
                return { ok: true, json: async () => ({ name: appended[0][2].replace(/\.json$/i, '') }) };
            }
            throw new Error('Unexpected endpoint: ' + url);
        },
    });
    const file = {
        name: 'lore.json',
        text: async () => JSON.stringify({ entries: { 0: { uid: 0, content: 'A test world.' } } }),
    };

    const result = await adapter.importWorldbook(file, { name: 'Lore' });
    assert.match(result.name, /^Lore - 导入 /);
    assert.deepEqual(requests.map(item => item.url), ['/api/worldinfo/list', '/api/worldinfo/import']);
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers['X-CSRF-Token'], 'test');
    assert.equal(requests[1].options.method, 'POST');
    assert.equal(requests[1].options.headers['X-CSRF-Token'], 'test');
    assert.equal(appended[0][0], 'avatar');
    assert.match(appended[0][2], /^Lore - 导入 .+\.json$/);
});

test('SillyTavern worldbook import rejects invalid data before making requests', async () => {
    let requests = 0;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}) }),
        fetchImpl: async () => { requests += 1; throw new Error('must not fetch'); },
    });
    await assert.rejects(
        adapter.importWorldbook({ name: 'invalid.json', text: async () => JSON.stringify({ entries: [] }) }),
        /entries 对象/,
    );
    await assert.rejects(
        adapter.importWorldbook({ name: 'broken.json', text: async () => '{invalid' }),
        /无法解析/,
    );
    assert.equal(requests, 0);
});
