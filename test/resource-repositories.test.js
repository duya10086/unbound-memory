import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRepositoryInput, validateCatalog, fetchLibraryCatalog, downloadLibraryResource, githubResponseError, clearLibraryCatalogCache } from '../resources/github-library.js';

test('catalog accepts the separate personal upload layout', () => {
  const result = validateCatalog({ resources: [
    { id: 'preset-1', type: 'preset', path: 'presets/preset-1.json' },
    { id: 'card-1', type: 'character', path: 'character-cards/card-1.png' },
    { id: 'script-1', type: 'script', path: 'scripts/script-1.js' },
    { id: 'official-1', type: 'character', path: 'official/characters/official-1.png' },
  ] });
  assert.equal(result.resources.length, 4);
});

test('catalog rejects path traversal and mismatched resource folders', () => {
  assert.throws(() => validateCatalog({ resources: [
    { id: 'bad-1', type: 'preset', path: '../secrets.json' },
  ] }), /文件路径无效/);
  assert.throws(() => validateCatalog({ resources: [
    { id: 'bad-2', type: 'character', path: 'presets/not-a-card.json' },
  ] }), /文件路径无效/);
});

test('private catalog reads send the token only to the configured repository API', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({
        type: 'file',
        content: Buffer.from(JSON.stringify({ resources: [
          { id: 'mine-1', type: 'preset', path: 'presets/mine-1.json' },
        ] })).toString('base64'),
      }),
    };
  };
  const result = await fetchLibraryCatalog('duya10086/unbound-uploads', {
    accessToken: 'test-token',
    fetchImpl,
  });
  assert.equal(result.repository.fullName, 'duya10086/unbound-uploads');
  assert.equal(result.catalog.resources[0].id, 'mine-1');
  assert.match(request.url, /repos\/duya10086\/unbound-uploads\/contents\/catalog.json/);
  assert.equal(request.options.headers.Authorization, 'Bearer test-token');
});

test('private file downloads use the authenticated contents API', async () => {
  let request;
  const payload = Buffer.from('private preset').toString('base64');
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({ type: 'file', encoding: 'base64', content: payload }),
    };
  };
  const response = await downloadLibraryResource('duya10086/unbound-uploads', {
    type: 'preset',
    path: 'presets/example.json',
  }, { accessToken: 'test-token', fetchImpl });
  assert.equal(await response.text(), 'private preset');
  assert.match(request.url, /contents\/presets\/example.json/);
  assert.equal(request.options.headers.Authorization, 'Bearer test-token');
});

test('repository parsing accepts canonical GitHub URLs', () => {
  assert.equal(parseRepositoryInput('https://github.com/duya10086/unbound-uploads').fullName, 'duya10086/unbound-uploads');
});


test('script resources are downloadable data and must live under scripts/', async () => {
  assert.throws(() => validateCatalog({ resources: [
    { id: 'bad-script', type: 'script', path: 'presets/not-a-script.json' },
  ] }), /文件路径无效/);
  let request;
  const payload = Buffer.from('export const value = 1;').toString('base64');
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return { ok: true, status: 200, json: async () => ({ type: 'file', encoding: 'base64', content: payload }) };
  };
  const response = await downloadLibraryResource('duya10086/unbound-uploads', {
    type: 'script',
    path: 'scripts/helper.js',
  }, { accessToken: 'test-token', fetchImpl });
  assert.equal(await response.text(), 'export const value = 1;');
  assert.match(request.url, /contents\/scripts\/helper.js/);
});


test('GitHub 403 without exhausted rate quota is reported as access denial, not rate limit', () => {
  const error = githubResponseError({ status: 403, headers: { get: name => name === 'x-ratelimit-remaining' ? '42' : '' } }, { message: 'Resource not accessible by integration' });
  assert.match(error.message, /拒绝访问/);
  assert.match(error.message, /不是已确认的 API 限流/);
});

test('GitHub primary rate limit includes the reset estimate', () => {
  const reset = String(Math.floor(Date.now() / 1000) + 120);
  const error = githubResponseError({ status: 403, headers: { get: name => name === 'x-ratelimit-remaining' ? '0' : name === 'x-ratelimit-reset' ? reset : '' } }, { message: 'API rate limit exceeded' });
  assert.match(error.message, /主限流/);
  assert.match(error.message, /预计/);
});

test('GitHub secondary rate limit and Retry-After are distinguished', () => {
  const error = githubResponseError({ status: 403, headers: { get: name => name === 'retry-after' ? '45' : '' } }, { message: 'You have exceeded a secondary rate limit.' });
  assert.match(error.message, /次级限流/);
  assert.match(error.message, /45 秒/);
});

test('GitHub 429 is classified as rate limiting', () => {
  const error = githubResponseError({ status: 429, headers: { get: () => '' } }, { message: 'Too many requests' });
  assert.match(error.message, /限流/);
});

test('catalog requests are cached and can be invalidated', async () => {
  clearLibraryCatalogCache();
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/octocat\/example\/main\/catalog\.json$/);
    return { ok: true, status: 200, text: async () => JSON.stringify({ resources: [] }) };
  };
  await fetchLibraryCatalog('octocat/example', { fetchImpl, cacheTtlMs: 60_000 });
  await fetchLibraryCatalog('octocat/example', { fetchImpl, cacheTtlMs: 60_000 });
  assert.equal(calls, 1);
  clearLibraryCatalogCache('octocat/example');
  await fetchLibraryCatalog('octocat/example', { fetchImpl, cacheTtlMs: 60_000 });
  assert.equal(calls, 2);
  clearLibraryCatalogCache();
});


test('public catalog reads use raw GitHub content instead of the REST API', async () => {
  clearLibraryCatalogCache();
  let requestedUrl = '';
  const fetchImpl = async url => {
    requestedUrl = url;
    return { ok: true, status: 200, text: async () => JSON.stringify({ resources: [] }) };
  };
  const result = await fetchLibraryCatalog('octocat/public-library', { fetchImpl, cacheTtlMs: 0 });
  assert.equal(result.repository.fullName, 'octocat/public-library');
  assert.equal(requestedUrl, 'https://raw.githubusercontent.com/octocat/public-library/main/catalog.json');
  clearLibraryCatalogCache();
});
