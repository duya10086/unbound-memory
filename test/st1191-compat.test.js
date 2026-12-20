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
    assert.equal(manifest.version, '0.2.2-beta');
    assert.equal('minimum_client_version' in manifest, false);
});

test('adapter uses the legacy SillyTavern context and IndexedDB', () => {
    assert.match(entry, /SillyTavern\?\.getContext/);
    assert.match(entry, /CHAT_COMPLETION_PROMPT_READY/);
    assert.match(entry, /indexedDB\.open/);
    assert.doesNotMatch(entry, /__TAURITAVERN__/);
});


test('update checker uses the SillyTavern 1.19.1 extension update API', () => {
    assert.match(entry, /getRequestHeaders/);
    assert.match(entry, /extensionApiRequest\('version'\)/);
    assert.match(entry, /extensionApiRequest\('update'\)/);
    assert.match(entry, /UPDATE_MANIFEST_URL/);
});

test('management panel has mobile update controls and responsive layout', () => {
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    assert.match(entry, /ubm-check-updates/);
    assert.match(entry, /ubm-install-update/);
    assert.match(css, /@media \(max-width: 600px\)/);
    assert.match(css, /min-height: 44px/);
});


test('memory protocol is sanitized independently of Regex scripts', () => {
    assert.match(entry, /stripMemoryBlocksFromPrompt\(eventData\.chat\)/);
    assert.match(entry, /MESSAGE_RECEIVED/);
});
