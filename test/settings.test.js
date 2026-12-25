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
