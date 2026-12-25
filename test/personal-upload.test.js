import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPersonalResource } from '../resources/personal-upload.js';

function contentsFile(catalog, sha = 'catalog-sha') {
  return {
    type: 'file',
    sha,
    content: Buffer.from(JSON.stringify(catalog), 'utf8').toString('base64'),
  };
}

function decodeWrittenCatalog(body) {
  return JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
}

const resource = {
  id: 'new-card', type: 'character', name: 'New Card',
  description: 'uploaded', version: '1.0.0',
  path: 'character-cards/new-card.png', format: 'png',
  baseVersion: null, updatedAt: '2026-12-25T00:00:00.000Z',
  sha256: 'a'.repeat(64),
};

test('personal resource registration retries a concurrent catalog update and preserves both entries', async () => {
  let catalog = { schemaVersion: 1, customIndex: 'keep-me', resources: [{ id: 'existing', type: 'preset', path: 'presets/existing.json', curatorNote: 'preserve-me' }] };
  let writes = 0;
  const request = async (url, method, body) => {
    if (method === 'GET') return contentsFile(catalog, 'sha-' + writes);
    writes += 1;
    if (writes === 1) {
      catalog = { schemaVersion: 1, resources: [
        ...catalog.resources,
        { id: 'other-writer', type: 'worldbook', path: 'worldbooks/other.json' },
      ] };
      throw new Error('GitHub API HTTP 409：sha conflict');
    }
    catalog = decodeWrittenCatalog(body);
    return { content: { sha: 'updated' } };
  };

  const result = await registerPersonalResource('owner/uploads', resource, { request, maxAttempts: 3 });
  assert.equal(result.attempts, 2);
  assert.equal(result.catalog.customIndex, 'keep-me');
  assert.equal(result.catalog.resources[0].curatorNote, 'preserve-me');
  assert.deepEqual(result.catalog.resources.map(item => item.id), ['existing', 'other-writer', 'new-card']);
  assert.equal(writes, 2);
});

test('personal resource registration refuses duplicate IDs without overwriting catalog', async () => {
  let writes = 0;
  const request = async (_url, method) => {
    if (method === 'PUT') writes += 1;
    return contentsFile({ schemaVersion: 1, resources: [
      { id: 'new-card', type: 'character', path: 'character-cards/old.png' },
    ] });
  };
  await assert.rejects(
    registerPersonalResource('owner/uploads', resource, { request }),
    /资源 ID 已存在/
  );
  assert.equal(writes, 0);
});

test('personal resource registration confirms an ambiguous write before reporting failure', async () => {
  let putCount = 0;
  let catalog = { schemaVersion: 1, resources: [] };
  const request = async (_url, method, body) => {
    if (method === 'GET') return contentsFile(catalog);
    putCount += 1;
    catalog = decodeWrittenCatalog(body);
    throw new Error('network connection reset');
  };
  const result = await registerPersonalResource('owner/uploads', resource, { request });
  assert.equal(result.confirmedAfterError, true);
  assert.equal(putCount, 1);
  assert.equal(result.catalog.resources[0].id, 'new-card');
});
