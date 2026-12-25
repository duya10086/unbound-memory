import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions } from '../core/semver.js';

test('semantic versions compare core numeric components without string-order errors', () => {
    assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
    assert.equal(compareVersions('2.0.0', '10.0.0'), -1);
    assert.equal(compareVersions('0.5.0', '0.5.0'), 0);
});

test('semantic versions compare prerelease identifiers by SemVer precedence', () => {
    assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
    assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
    assert.equal(compareVersions('1.0.0-beta', '1.0.0-alpha'), 1);
    assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
    assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
});

test('semantic version comparison ignores build metadata and rejects malformed versions', () => {
    assert.equal(compareVersions('1.2.3+build.7', '1.2.3+build.8'), 0);
    assert.equal(compareVersions('01.2.3', '1.2.3'), null);
    assert.equal(compareVersions('1.2', '1.2.0'), null);
    assert.equal(compareVersions('1.2.3-alpha.01', '1.2.3-alpha.1'), null);
    assert.equal(compareVersions('latest', '1.2.3'), null);
});
