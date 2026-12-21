const adapters = new Map();

export function registerPlatformAdapter(adapter) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id.trim()) {
        throw new TypeError('平台适配器必须提供非空 id。');
    }
    if (typeof adapter.importCharacter !== 'function' || typeof adapter.importPreset !== 'function') {
        throw new TypeError('平台适配器必须实现 importCharacter 和 importPreset。');
    }
    adapters.set(adapter.id, adapter);
    return adapter;
}

export function getPlatformAdapter(id) {
    return adapters.get(String(id ?? '')) ?? null;
}

export function listPlatformAdapters() {
    return [...adapters.values()].map(({ id, label }) => ({ id, label }));
}
