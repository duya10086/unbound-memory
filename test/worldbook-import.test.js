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
    const headerOptions = [];
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        getRuntime: async () => ({ getRequestHeaders: options => {
            headerOptions.push(options ?? null);
            return { 'X-CSRF-Token': 'test' };
        } }),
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
        name: 'Lore.json',
        text: async () => JSON.stringify({ entries: { 0: { uid: 0, content: 'A test world.' } } }),
    };

    const result = await adapter.importWorldbook(file);
    assert.match(result.name, /^Lore - 导入 /);
    assert.deepEqual(requests.map(item => item.url), ['/api/worldinfo/list', '/api/worldinfo/import']);
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers['X-CSRF-Token'], 'test');
    assert.equal(requests[1].options.method, 'POST');
    assert.equal(requests[1].options.headers['X-CSRF-Token'], 'test');
    assert.deepEqual(headerOptions, [null, { omitContentType: true }]);
    assert.equal(requests[1].options.cache, 'no-cache');
    assert.equal('Content-Type' in requests[1].options.headers, false);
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


test('character import uses the host CSRF headers and leaves multipart boundary to the browser', async () => {
    const appended = [];
    const requests = [];
    let headerOptions;
    class FakeFormData { append(...args) { appended.push(args); } }
    const adapter = createSillyTavernAdapter({
        FormDataCtor: FakeFormData,
        getRuntime: async () => ({
            getRequestHeaders: options => {
                headerOptions = options;
                return { 'X-CSRF-Token': 'test-token' };
            },
        }),
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return { ok: true, status: 200, json: async () => ({ file_name: 'Imported Hero' }) };
        },
    });
    const file = { name: 'hero.png' };
    const result = await adapter.importCharacter(file);
    assert.deepEqual(result, { fileName: 'Imported Hero', format: 'png' });
    assert.deepEqual(headerOptions, { omitContentType: true });
    assert.equal(requests[0].url, '/api/characters/import');
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers['X-CSRF-Token'], 'test-token');
    assert.equal(requests[0].options.cache, 'no-cache');
    assert.equal('Content-Type' in requests[0].options.headers, false);
    assert.deepEqual(appended.map(item => item.slice(0, 2)), [
        ['avatar', file],
        ['file_type', 'png'],
    ]);
});

test('character import rejects unsupported formats without contacting the host', async () => {
    let runtimeCalls = 0;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => { runtimeCalls += 1; return { getRequestHeaders: () => ({}) }; },
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(adapter.importCharacter({ name: 'card.txt' }), /只导入 JSON 或 PNG/);
    assert.equal(runtimeCalls, 0);
});


test('private resource download rejects oversized GitHub content before base64 decoding', async () => {
    let calls = 0;
    const adapter = await import('../resources/github-library.js');
    await assert.rejects(
        adapter.downloadLibraryResource('owner/private-library', {
            type: 'worldbook',
            path: 'worldbooks/large.json',
        }, {
            accessToken: 'test-token',
            fetchImpl: async () => {
                calls += 1;
                return {
                    ok: true,
                    json: async () => ({ type: 'file', size: 20 * 1024 * 1024 + 1, encoding: 'base64', content: 'e30=' }),
                };
            },
        }),
        /超过 20 MB 下载上限/,
    );
    assert.equal(calls, 1);
});

test('private resource download checks the Git blob size before decoding fallback content', async () => {
    const urls = [];
    const adapter = await import('../resources/github-library.js');
    await assert.rejects(
        adapter.downloadLibraryResource('owner/private-library', {
            type: 'worldbook',
            path: 'worldbooks/large.json',
        }, {
            accessToken: 'test-token',
            fetchImpl: async url => {
                urls.push(url);
                if (urls.length === 1) {
                    return { ok: true, json: async () => ({ type: 'file', size: 25 * 1024 * 1024, encoding: 'none', content: '', sha: 'blob-sha' }) };
                }
                return { ok: true, json: async () => ({ size: 25 * 1024 * 1024, encoding: 'base64', content: 'e30=' }) };
            },
        }),
        /超过 20 MB 下载上限/,
    );
    assert.equal(urls.length, 1);
});
