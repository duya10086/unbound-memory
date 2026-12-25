import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const packageMetadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const storage = fs.readFileSync(path.join(root, 'core/indexeddb-store.js'), 'utf8');

test('manifest uses the SillyTavern extension entrypoint and has no incompatible version gate', () => {
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');
    assert.equal(manifest.version, '0.5.0-beta');
    assert.equal(packageMetadata.version, manifest.version);
    assert.equal(manifest.display_name, '无界终端（Beta）');
    assert.equal('minimum_client_version' in manifest, false);
});

test('adapter uses the legacy SillyTavern context and IndexedDB', () => {
    assert.match(entry, /SillyTavern\?\.getContext/);
    assert.match(entry, /function getLiveContext\(\)/);
    assert.match(entry, /live\.updateChatMetadata\(value, true\)/);
    assert.match(entry, /getLiveContext\(\)\?\.chatMetadata/);
    assert.doesNotMatch(entry, /ctx\.chatMetadata\s*=/);
    assert.match(entry, /currentStableChatId\(\) !== chatId/);
    assert.match(entry, /if \(currentStableChatId\(\) === chatId\) applyMetadata\(before\)/);
    assert.match(entry, /CHAT_COMPLETION_PROMPT_READY/);
    assert.match(entry, /createIndexedDBStore/);
    assert.match(storage, /indexedDBImpl\.open/);
    assert.match(entry, /moduleManager\.startAll\(\{ context: ctx \}\)/);
    assert.match(entry, /startupFailures/);
    assert.match(entry, /bind\(eventTypes\?\.CHAT_CHANGED, \(\) => refreshPromptConfiguration\(\)\)/);
    assert.match(entry, /bind\(eventTypes\?\.CHAT_CREATED, \(\) => refreshPromptConfiguration\(\)\)/);
    assert.doesNotMatch(entry, /__TAURITAVERN__/);
});


test('update checker verifies official manifest and preflights the installed Git remote before update', () => {
    assert.match(entry, /UPDATE_MANIFEST_API/);
    assert.match(entry, /UPDATE_ARCHIVE_API/);
    assert.match(entry, /ubm-update-token/);
    assert.match(entry, /downloadUpdateZip/);
    assert.match(entry, /fetchLatestManifest/);
    assert.match(entry, /expectedRemoteUrl: UPDATE_REPOSITORY/);
    assert.match(entry, /expectedBranch: 'main'/);
    assert.match(entry, /远程版本清单缺少官方仓库地址/);
    assert.equal(manifest.auto_update, false);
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


test('backup export is serialized with memory transactions and import rejects stale chat targets', () => {
    assert.match(entry, /async function exportDatabase\(\)[\s\S]*?memoryTransactionQueue\(async \(\)/);
    assert.match(entry, /throwOnChatMismatch = false/);
    assert.match(entry, /throwOnChatMismatch: true/);
    assert.match(entry, /当前聊天已切换，已取消针对旧会话的操作/);
});


test('manifest, package metadata and runtime updater version stay in sync', () => {
    const runtimeVersion = entry.match(/const CURRENT_VERSION = '([^']+)'/)?.[1];
    assert.equal(runtimeVersion, manifest.version);
    assert.equal(runtimeVersion, packageMetadata.version);
});
