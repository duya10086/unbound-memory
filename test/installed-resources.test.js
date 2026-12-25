import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeInstalledResources,
    recordInstalledResource,
    findInstalledResource,
    findResourceUpdate,
} from '../core/installed-resources.js';

const base = {
    resourceId: 'preset-story',
    type: 'preset',
    resourceName: 'Story preset',
    repository: 'owner/library',
    localName: 'Story - imported',
    apiId: 'openai',
    version: '1.0.0',
    sha256: 'a'.repeat(64),
    installedAt: '2026-12-25T00:00:00.000Z',
};

test('installed resource records are validated, bounded and deduplicated by local copy', () => {
    const first = recordInstalledResource([], base);
    const second = recordInstalledResource(first, { ...base, version: '1.1.0' });
    assert.equal(second.length, 1);
    assert.equal(second[0].version, '1.1.0');
    assert.deepEqual(normalizeInstalledResources([{ ...base, type: 'unknown' }, { ...base, version: 'bad' }]), []);
});

test('installed resource lookup respects type, local name and preset API', () => {
    const records = [base, { ...base, resourceId: 'preset-novel', apiId: 'novel' }];
    assert.equal(findInstalledResource(records, { type: 'preset', localName: 'Story - imported', apiId: 'openai' }).resourceId, 'preset-story');
    assert.equal(findInstalledResource(records, { type: 'character', localName: 'Story - imported' }), null);
});

test('newer remote versions are offered only until a copy of that version is imported', () => {
    const remote = { id: 'preset-story', type: 'preset', version: '1.2.0', sha256: 'b'.repeat(64), _repository: 'owner/library' };
    assert.equal(findResourceUpdate(base, [base], [remote]), remote);
    const newerCopy = { ...base, localName: 'Story - imported v1.2', version: '1.2.0' };
    assert.equal(findResourceUpdate(base, [base, newerCopy], [remote]), null);
    assert.equal(findResourceUpdate({ ...base, version: '1.2.0' }, [base], [remote]), null);
});


test('update detection does not confuse identical resource IDs from different repositories', () => {
    const remote = { id: 'preset-story', type: 'preset', version: '2.0.0', _repository: 'other/library' };
    assert.equal(findResourceUpdate(base, [base], [remote]), null);
});


test('a newer copy from another repository does not suppress this repository update', () => {
    const remote = { id: 'preset-story', type: 'preset', version: '1.2.0', _repository: 'owner/library' };
    const otherRepositoryCopy = { ...base, repository: 'other/library', localName: 'Story - other' , version: '1.2.0' };
    assert.equal(findResourceUpdate(base, [base, otherRepositoryCopy], [remote]), remote);
});
