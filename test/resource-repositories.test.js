import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRepositoryInput, validateCatalog, fetchLibraryCatalog, downloadLibraryResource } from '../resources/github-library.js';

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


test('catalog rejects malformed metadata and unsafe path segments', () => {
  const valid = { id: 'safe-1', type: 'preset', path: 'presets/safe.json' };
  assert.throws(() => validateCatalog({ schemaVersion: 0, resources: [valid] }), /schemaVersion/);
  assert.throws(() => validateCatalog({ resources: [{ ...valid, path: 'presets//safe.json' }] }), /文件路径无效/);
  assert.throws(() => validateCatalog({ resources: [{ ...valid, path: 'presets\\\\safe.json' }] }), /文件路径无效/);
  assert.throws(() => validateCatalog({ resources: [{ ...valid, sha256: 'not-a-hash' }] }), /SHA-256/);
  assert.throws(() => validateCatalog({ resources: [{ ...valid, name: '   ' }] }), /名称、描述或元数据长度无效/);
  assert.throws(() => validateCatalog({ resources: [{ ...valid, tags: Array(41).fill('tag') }] }), /标签数量/);
});

test('catalog preserves valid optional integrity metadata', () => {
  const hash = 'a'.repeat(64);
  const result = validateCatalog({ schemaVersion: 1, resources: [{
    id: 'checked-1', type: 'worldbook', path: 'worldbooks/lore.json',
    name: 'Lore', sha256: hash, tags: ['setting', 'canon'],
  }] });
  assert.equal(result.resources[0].sha256, hash);
  assert.deepEqual(result.resources[0].tags, ['setting', 'canon']);
});


test('resource catalogs reject non-SemVer version strings before update tracking', () => {
    assert.throws(() => validateCatalog({
        resources: [{ id: 'bad-version', type: 'preset', path: 'presets/a.json', version: 'latest' }],
    }), /元数据长度无效/);
});
