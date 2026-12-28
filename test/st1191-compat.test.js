import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const packageMetadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

test('manifest uses the SillyTavern extension entrypoint and matches package version', () => {
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');
    assert.equal(manifest.version, '0.5.11-beta');
    assert.equal(packageMetadata.version, manifest.version);
    assert.equal(manifest.display_name, '无界终端（Beta）');
    assert.equal('minimum_client_version' in manifest, false);
});

test('adapter uses the supported SillyTavern context without opening a memory database', () => {
    assert.match(entry, /SillyTavern\?\.getContext/);
    assert.match(entry, /CHAT_COMPLETION_PROMPT_READY/);
    assert.doesNotMatch(entry, /indexedDB\.open/);
    assert.doesNotMatch(entry, /MESSAGE_RECEIVED|MESSAGE_SENT|CHAT_CHANGED/);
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

test('legacy memory protocol blocks are sanitized without activating the memory engine', () => {
    assert.match(entry, /stripLegacyMemoryProtocol\(eventData\.chat\)/);
    assert.match(entry, /UNBOUND_MEMORY_V1/);
    assert.doesNotMatch(entry, /MESSAGE_RECEIVED/);
});

test('adapter avoids importing the Tauri-inaccessible script.js module', () => {
    const adapter = fs.readFileSync(path.join(root, 'adapters/sillytavern-1.19.1.js'), 'utf8');
    assert.match(adapter, /globalThis\.SillyTavern\?\.getContext/);
    assert.match(adapter, /context\.getRequestHeaders/);
    assert.doesNotMatch(adapter, /import\(moduleUrl\.href\)/);
});

test('terminal has no memory workspace or memory-engine application module', () => {
    assert.doesNotMatch(entry, /memory-engine|ubt-terminal-view-memory|记忆管理/);
    assert.doesNotMatch(entry, /memory-core\.js|snapshot-chain\.js|protocol\.js/);
    assert.doesNotMatch(entry, /indexedDB\.open|unbound-memory-st-1191/);
    assert.match(entry, /data-terminal-view="modules"/);
    assert.match(entry, /data-terminal-view="resources"/);
});

test('module management UI separates app modules from prompt rules and avoids raw priority codes', () => {
    assert.match(entry, /功能模块/);
    assert.match(entry, /创作规则/);
    assert.match(entry, /ubt-app-module-card/);
    assert.match(entry, /ubt-prompt-category/);
    assert.match(entry, /保存优先级/);
    assert.doesNotMatch(entry, /priority\.textContent = 'P' \+ module\.priority/);
});

test('prompt rule details expose the actual local prompt text for inspection', () => {
    const orchestrator = fs.readFileSync(path.join(root, 'modules/prompt-orchestrator.js'), 'utf8');
    assert.match(orchestrator, /content: item\.content/);
    assert.match(entry, /ubt-prompt-rule-content/);
    assert.match(entry, /ruleContent\.textContent = module\.content/);
});


test('character import sends SillyTavern CSRF headers for JSON and PNG files', async () => {
    class FakeFormData {
        constructor() { this.values = []; }
        append(...args) { this.values.push(args); }
    }

    for (const format of ['json', 'png']) {
        let request;
        let requestHeaderOptions;
        const adapter = createSillyTavernAdapter({
            FormDataCtor: FakeFormData,
            getRuntime: async () => ({
                getRequestHeaders(options) {
                    requestHeaderOptions = options;
                    return { 'X-CSRF-Token': 'test-csrf-token' };
                },
            }),
            fetchImpl: async (url, options) => {
                request = { url, options };
                return {
                    ok: true,
                    async json() { return { file_name: 'Imported character' }; },
                };
            },
        });

        const file = { name: `character.${format}` };
        const result = await adapter.importCharacter(file);

        assert.deepEqual(result, { fileName: 'Imported character', format });
        assert.equal(request.url, '/api/characters/import');
        assert.equal(request.options.method, 'POST');
        assert.deepEqual(requestHeaderOptions, { omitContentType: true });
        assert.equal(request.options.headers['X-CSRF-Token'], 'test-csrf-token');
        assert.equal(request.options.cache, 'no-cache');
        assert.ok(request.options.body instanceof FakeFormData);
        assert.equal(
            request.options.headers['Content-Type'],
            undefined,
            'multipart Content-Type must be generated by the browser with its boundary',
        );
        assert.deepEqual(request.options.body.values, [
            ['avatar', file, file.name],
            ['file_type', format],
        ]);
    }
});
