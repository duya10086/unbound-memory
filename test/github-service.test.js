import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubService } from '../core/github-service.js';

test('GitHub service attaches a per-request token without retaining it', async () => {
    let captured;
    const service = createGitHubService({
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });
    await service.json('https://api.github.com/repos/example/project', { accessToken: 'temporary-secret' });
    assert.equal(captured.options.headers.Authorization, 'Bearer temporary-secret');
    assert.equal(service.token, undefined);
    assert.equal(JSON.stringify(service).includes('temporary-secret'), false);
});

test('GitHub service rejects non-HTTPS and non-GitHub hosts', async () => {
    const service = createGitHubService({ fetchImpl: async () => { throw new Error('must not fetch'); } });
    await assert.rejects(service.fetch('http://api.github.com/repos/a/b'), /HTTPS/);
    await assert.rejects(service.fetch('https://example.com/file'), /approved GitHub hosts/);
});

test('GitHub service JSON-encodes object bodies and applies API headers', async () => {
    let captured;
    const service = createGitHubService({
        fetchImpl: async (url, options) => {
            captured = options;
            return { ok: true, status: 200, json: async () => ({ saved: true }) };
        }
    });
    await service.json('https://api.github.com/repos/a/b/contents/file', {
        method: 'PUT',
        body: { message: 'save', content: 'e30=' },
        accessToken: 'one-time',
    });
    assert.equal(captured.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(captured.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(captured.body), { message: 'save', content: 'e30=' });
});

test('archive URL is generated only for a repository and branch', () => {
    const service = createGitHubService({ fetchImpl: async () => {} });
    assert.equal(service.archiveUrl('owner/repo', 'main'), 'https://api.github.com/repos/owner/repo/zipball/main');
    assert.throws(() => service.archiveUrl('https://evil.example/repo'), /仓库地址无效/);
});


test('personal tokens are never forwarded to raw content hosts', async () => {
    let captured;
    const service = createGitHubService({
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return { ok: true, status: 200, text: async () => 'file' };
        }
    });
    await service.fetch('https://raw.githubusercontent.com/owner/repo/main/file.json', { accessToken: 'must-not-leak' });
    assert.equal(captured.options.headers.Authorization, undefined);
});


test('caller-supplied Authorization headers are stripped from raw content hosts', async () => {
    let captured;
    const service = createGitHubService({
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return { ok: true, status: 200, text: async () => 'ok' };
        },
    });
    await service.fetch('https://raw.githubusercontent.com/owner/repo/main/file.json', {
        headers: { Authorization: 'Bearer should-not-leak', authorization: 'also-should-not-leak' },
    });
    assert.equal(captured.options.headers.Authorization, undefined);
    assert.equal(captured.options.headers.authorization, undefined);
});


test('archive URL remains on the authenticated API host accepted by the shared transport', async () => {
    let requested;
    const service = createGitHubService({
        fetchImpl: async url => {
            requested = url;
            return { ok: true, status: 200, blob: async () => new Blob(['zip']) };
        },
    });
    const url = service.archiveUrl('owner/repo', 'feature/update');
    await service.fetch(url, { accessToken: 'read-only-token' });
    assert.equal(requested, 'https://api.github.com/repos/owner/repo/zipball/feature%2Fupdate');
});
