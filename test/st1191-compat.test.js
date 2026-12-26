import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const packageMetadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

test('manifest uses the SillyTavern extension entrypoint and has no incompatible version gate', () => {
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');
    assert.equal(manifest.version, '0.5.6-beta');
    assert.equal(packageMetadata.version, manifest.version);
    assert.equal(manifest.display_name, '无界终端（Beta）');
    assert.equal('minimum_client_version' in manifest, false);
});

test('adapter uses the legacy SillyTavern context and IndexedDB', () => {
    assert.match(entry, /SillyTavern\?\.getContext/);
    assert.match(entry, /CHAT_COMPLETION_PROMPT_READY/);
    assert.match(entry, /indexedDB\.open/);
    assert.doesNotMatch(entry, /__TAURITAVERN__/);
});


test('update checker uses GitHub API and a ZIP instead of native Git update endpoints', () => {
    assert.match(entry, /UPDATE_MANIFEST_API/);
    assert.match(entry, /UPDATE_ARCHIVE_URL/);
    assert.match(entry, /fetchLatestManifest/);
    assert.doesNotMatch(entry, /extensionApiRequest\('(version|update)'\)/);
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


test('adapter avoids importing the Tauri-inaccessible script.js module', () => {
    const adapter = fs.readFileSync(path.join(root, 'adapters/sillytavern-1.19.1.js'), 'utf8');
    assert.match(adapter, /globalThis\.SillyTavern\?\.getContext/);
    assert.match(adapter, /context\.getRequestHeaders/);
    assert.doesNotMatch(adapter, /import\(moduleUrl\.href\)/);
});


test('terminal layout adapts to the actual extension container and groups memory tasks', () => {
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    assert.match(css, /container-type:\s*inline-size/);
    assert.match(css, /@container unbound-terminal/);
    assert.match(entry, /ubt-task-panel/);
    assert.match(entry, /检索与核对记忆/);
    assert.match(entry, /分支与数据备份/);
});


test('module management UI separates app modules from prompt rules and avoids raw priority codes', () => {
    const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    assert.match(source, /功能模块/);
    assert.match(source, /创作规则/);
    assert.match(source, /ubt-app-module-card/);
    assert.match(source, /ubt-prompt-category/);
    assert.match(source, /保存优先级/);
    assert.doesNotMatch(source, /priority\.textContent = 'P' \+ module\.priority/);
});


test('prompt rule details expose the actual local prompt text for inspection', () => {
    const orchestrator = fs.readFileSync(path.join(root, 'modules/prompt-orchestrator.js'), 'utf8');
    const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    assert.match(orchestrator, /content: item\.content/);
    assert.match(source, /ubt-prompt-rule-content/);
    assert.match(source, /ruleContent\.textContent = module\.content/);
});

test('memory engine is independently disabled and has its own workspace view', () => {
    assert.match(entry, /memoryEngineSeparatedV1/);
    assert.match(entry, /moduleStates\?\.\['memory-engine'\] === true/);
    assert.match(entry, /data-terminal-view="memory">记忆管理/);
    assert.match(entry, /ubt-memory-disabled/);
    assert.match(entry, /原有会话记忆数据仍保存在本地/);
});
