import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

test('manifest uses the SillyTavern extension entrypoint and has no incompatible version gate', () => {
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');
    assert.equal(manifest.version, '0.2.0-beta');
    assert.equal('minimum_client_version' in manifest, false);
});

test('adapter uses the legacy SillyTavern context and IndexedDB', () => {
    assert.match(entry, /SillyTavern\?\.getContext/);
    assert.match(entry, /CHAT_COMPLETION_PROMPT_READY/);
    assert.match(entry, /indexedDB\.open/);
    assert.doesNotMatch(entry, /__TAURITAVERN__/);
});
