import test from 'node:test';
import assert from 'node:assert/strict';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

test('SillyTavern updater calls the server extension update endpoint', async () => {
    let request;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf' }) }),
        fetchImpl: async (url, options) => {
            request = { url, options };
            return {
                ok: true,
                status: 200,
                json: async () => ({ shortCommitHash: 'abc1234', isUpToDate: false, remoteUrl: 'https://github.com/owner/repo' }),
            };
        },
    });
    const result = await adapter.updateExtension('unbound-memory', { global: false });
    assert.equal(request.url, '/api/extensions/update');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['X-CSRF-Token'], 'csrf');
    assert.deepEqual(JSON.parse(request.options.body), { extensionName: 'unbound-memory', global: false });
    assert.equal(result.shortCommitHash, 'abc1234');
    assert.equal(result.isUpToDate, false);
});

test('SillyTavern updater rejects unsafe extension names before making a request', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}) }),
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(adapter.updateExtension('../outside'), /扩展名称无效/);
});

test('SillyTavern updater reports server-side Git failures for ZIP fallback', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => ({ getRequestHeaders: () => ({}) }),
        fetchImpl: async () => ({
            ok: false,
            status: 500,
            text: async () => 'git pull timed out',
        }),
    });
    await assert.rejects(adapter.updateExtension('unbound-memory'), /git pull timed out/);
});
