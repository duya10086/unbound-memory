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
    assert.equal(manifest.version, '0.4.0-beta');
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


test('IndexedDB adapter resets a rejected open promise and handles delete aborts', () => {
    assert.match(entry, /idbPromise = null/);
    assert.match(entry, /request\.onerror = \(\) => reject\(request\.error/);
    assert.match(entry, /tx\.onabort = \(\) => reject\(tx\.error \?\? new Error\('IndexedDB delete transaction aborted'\)\)/);
});


test('management panel displays the same version used by the manifest and update checker', () => {
    assert.match(entry, /ubt-version">\$\{CURRENT_VERSION\}/);
    assert.match(entry, /当前版本：\$\{CURRENT_VERSION\}/);
});


test('main entrypoint manages memory and resource center through independent module lifecycles', () => {
    assert.match(entry, /import \{ createModuleManager \} from '\.\/core\/module-manager\.js'/);
    assert.match(entry, /id: 'memory-engine'/);
    assert.match(entry, /id: 'resource-center'/);
    assert.match(entry, /startEnabledModules/);
    assert.match(entry, /moduleManager\.stopAll/);
    assert.doesNotMatch(entry, /try \{ mountLibraryCenter\(/);
});


test('resource center uses local content validation and the tested catalog rollback helper', () => {
    const libraryCenter = fs.readFileSync(path.join(root, 'modules/library-center.js'), 'utf8');
    assert.match(libraryCenter, /validateResourceUploadFile/);
    assert.match(libraryCenter, /uploadAndRegisterResource/);
});


test('module tiles discard planned styling when a registered module starts', () => {
    assert.match(entry, /state\.classList\.remove\('ubt-state-planned'\)/);
});


test('registered modules expose persisted independent enable and disable controls', () => {
    assert.match(entry, /'memory-engine': true/);
    assert.match(entry, /'resource-center': true/);
    assert.match(entry, /data-module-toggle="memory-engine"/);
    assert.match(entry, /data-module-toggle="resource-center"/);
    assert.match(entry, /moduleManager\.start\(moduleId/);
    assert.match(entry, /moduleManager\.stop\(moduleId/);
    assert.match(entry, /modules: \{ \.\.\.DEFAULT_SETTINGS\.modules, \.\.\.\(saved\.modules \?\? \{\}\) \}/);
    assert.match(entry, /panel\.hidden = !memoryModule\.started/);
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    assert.match(css, /\.ubt-module-toggle/);
});


test('re-enabling the memory module reloads the currently active chat', () => {
    assert.match(entry, /moduleId === 'memory-engine' && nextEnabled\) await loadCurrentChat\(true, generation\)/);
    assert.match(entry, /settings\.modules\?\.\['memory-engine'\] !== false/);
});


test('memory module startup rolls back partial host event bindings on failure', () => {
    assert.match(entry, /try \{ bindEvents\(\); \}\s*catch \(error\) \{ unbindEvents\(\); throw error; \}/);
});


test('memory module disable and plugin deactivation flush queued persistence first', () => {
    assert.match(entry, /await moduleManager\.stop\(moduleId, context\);\s*if \(moduleId === 'memory-engine'\) await saveCoordinator\.flush\(\)/);
    assert.match(entry, /export async function deactivate\(\) \{[\s\S]*?await moduleManager\.stopAll\(\{ root \}\);[\s\S]*?await saveCoordinator\.flush\(\)/);
});


test('deactivation invalidates stale async work and drains active host event handlers', () => {
    assert.match(entry, /createLifecycleGuard/);
    assert.match(entry, /eventTasks\.track\(\(\) => handler\(\.\.\.args\)\)/);
    assert.match(entry, /await eventTasks\.flush\(\)/);
    assert.match(entry, /lifecycle\.deactivate\(\);\s*loadSerial\+\+/);
    assert.match(entry, /loadCurrentChat\(force = false, expectedGeneration = lifecycle\.capture\(\)\)/);
});


test('failed module toggles restore the previous runtime state', () => {
    assert.match(entry, /if \(wasStarted && !currentlyStarted\) \{\s*await moduleManager\.start\(moduleId, context\)/);
    assert.match(entry, /else if \(!wasStarted && currentlyStarted\) \{\s*await moduleManager\.stop\(moduleId, context\)/);
});


test('stale module toggle callbacks do not mutate settings after deactivation', () => {
    assert.match(entry, /async function toggleModule\(moduleId, button\) \{\s*const generation = lifecycle\.capture\(\);\s*if \(!isCurrentLifecycle\(generation\)\) return;/);
});


test('module tiles expose in-progress lifecycle state and disable conflicting toggles', () => {
    assert.match(entry, /module\.starting \? '启动中'/);
    assert.match(entry, /module\.stopping \? '停止中'/);
    assert.match(entry, /toggle\.disabled = module\.starting \|\| module\.stopping/);
});
