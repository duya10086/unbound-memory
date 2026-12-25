import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeExtensionSettings } from '../core/settings.js';

const defaults = {
    enabled: true,
    autoInject: true,
    autoCapture: true,
    topK: 12,
    maxInjectionChars: 6500,
    promptBudgetChars: 10000,
    promptModuleStates: {},
    promptPacks: [],
    installedResources: [],
    moduleStates: {},
};

test('settings normalization preserves valid preferences and unknown forward-compatible keys', () => {
    const result = normalizeExtensionSettings({
        autoInject: false,
        topK: 20,
        moduleStates: { 'memory-engine': false, 'bad key': true },
        futureSetting: 'preserve',
    }, defaults);
    assert.equal(result.autoInject, false);
    assert.equal(result.topK, 20);
    assert.deepEqual(result.moduleStates, { 'memory-engine': false });
    assert.equal(result.futureSetting, 'preserve');
});

test('settings normalization repairs corrupted types and clamps numeric limits', () => {
    const result = normalizeExtensionSettings({
        enabled: 'yes',
        autoCapture: 1,
        topK: 'not-a-number',
        maxInjectionChars: 9_999_999,
        promptBudgetChars: -5,
        promptModuleStates: ['invalid'],
        promptPacks: {},
    }, defaults);
    assert.equal(result.enabled, true);
    assert.equal(result.autoCapture, true);
    assert.equal(result.topK, 12);
    assert.equal(result.maxInjectionChars, 100_000);
    assert.equal(result.promptBudgetChars, 500);
    assert.deepEqual(result.promptModuleStates, {});
    assert.deepEqual(result.promptPacks, []);
});

test('settings normalization rejects non-record roots without throwing', () => {
    assert.deepEqual(normalizeExtensionSettings(null, defaults), defaults);
    assert.deepEqual(normalizeExtensionSettings([], defaults), defaults);
});


test('settings normalization retains only valid installed resource records', async () => {
    const { normalizeInstalledResources } = await import('../core/installed-resources.js');
    const installed = normalizeInstalledResources([{
        resourceId: 'resource-1',
        type: 'preset',
        localName: 'Imported preset',
        version: '1.0.0',
        apiId: 'openai',
        installedAt: '2026-12-25T00:00:00.000Z',
    }, { resourceId: '', type: 'unknown', localName: '', version: 'bad' }]);
    const result = normalizeExtensionSettings({ installedResources: installed }, defaults);
    assert.equal(result.installedResources.length, 1);
    assert.equal(result.installedResources[0].resourceId, 'resource-1');
});


test('settings normalization preserves prompt module enabled and priority state', () => {
    const result = normalizeExtensionSettings({
        promptModuleStates: {
            'world-foundation': { enabled: false, priority: 123 },
            'character-agency': { enabled: true, priority: -50.5 },
            'legacy-module': false,
            'invalid-state': { enabled: 'no', priority: Infinity },
            'bad key': { enabled: false, priority: 20 },
        },
    }, defaults);
    assert.deepEqual(result.promptModuleStates, {
        'world-foundation': { enabled: false, priority: 123 },
        'character-agency': { enabled: true, priority: -50.5 },
        'legacy-module': { enabled: false },
    });
});
