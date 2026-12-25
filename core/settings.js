const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

import { normalizeInstalledResources } from './installed-resources.js';

function normalizeBooleanMap(value) {
    if (!isRecord(value)) return {};
    return Object.fromEntries(Object.entries(value)
        .filter(([key, enabled]) => /^[a-z][a-z0-9-]{0,79}$/.test(key) && typeof enabled === 'boolean'));
}

function normalizePromptModuleStates(value) {
    if (!isRecord(value)) return {};
    const result = {};
    for (const [key, state] of Object.entries(value)) {
        if (!/^[a-z][a-z0-9-]{0,79}$/.test(key)) continue;
        if (typeof state === 'boolean') {
            // Backward compatibility with early boolean-only settings.
            result[key] = { enabled: state };
            continue;
        }
        if (!isRecord(state)) continue;
        const normalized = {};
        if (typeof state.enabled === 'boolean') normalized.enabled = state.enabled;
        if (typeof state.priority === 'number' && Number.isFinite(state.priority)) {
            normalized.priority = Math.max(-1000, Math.min(1000, state.priority));
        }
        if (Object.keys(normalized).length) result[key] = normalized;
    }
    return result;
}

function boundedInteger(value, fallback, min, max) {
    if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
}

export function normalizeExtensionSettings(saved, defaults) {
    const source = isRecord(saved) ? saved : {};
    const result = { ...defaults, ...source };
    for (const key of ['enabled', 'autoInject', 'autoCapture']) {
        result[key] = typeof source[key] === 'boolean' ? source[key] : defaults[key];
    }
    result.topK = boundedInteger(source.topK, defaults.topK, 1, 100);
    result.maxInjectionChars = boundedInteger(source.maxInjectionChars, defaults.maxInjectionChars, 100, 100_000);
    result.promptBudgetChars = boundedInteger(source.promptBudgetChars, defaults.promptBudgetChars, 500, 200_000);
    result.promptModuleStates = normalizePromptModuleStates(source.promptModuleStates);
    result.moduleStates = normalizeBooleanMap(source.moduleStates);
    result.promptPacks = Array.isArray(source.promptPacks) ? source.promptPacks : defaults.promptPacks;
    result.installedResources = normalizeInstalledResources(source.installedResources);
    return result;
}
