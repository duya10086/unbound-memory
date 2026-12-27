const SUPPORTED_PRESET_API_IDS = new Set([
    'kobold', 'koboldhorde', 'novel', 'textgenerationwebui',
    'openai', 'instruct', 'context', 'sysprompt', 'reasoning',
]);

async function loadSillyTavernRuntime() {
    // Use the public extension context instead of importing /scripts/script.js.
    // Tauri-hosted SillyTavern may not expose that module URL to dynamic imports.
    const context = globalThis.SillyTavern?.getContext?.();
    if (!context || typeof context.getRequestHeaders !== 'function') {
        throw new Error('无法从 SillyTavern 扩展上下文读取请求头；请确认酒馆已完成初始化。');
    }
    return context;
}

function fileExtension(file) {
    const name = String(file?.name ?? '').toLowerCase();
    const match = name.match(/\.([a-z0-9]+)$/);
    return match?.[1] ?? '';
}

function assertResponse(response, action) {
    if (!response.ok) throw new Error(`${action}失败：HTTP ${response.status}`);
}

export function createSillyTavernAdapter({
    fetchImpl = fetch,
    getRuntime = loadSillyTavernRuntime,
    FormDataCtor = FormData,
} = {}) {
    async function runtime() {
        const value = await getRuntime();
        if (typeof value?.getRequestHeaders !== 'function') {
            throw new Error('无法读取 SillyTavern 请求头，请确认当前页面已完成初始化。');
        }
        return value;
    }

    return {
        id: 'sillytavern-1.19.1',
        label: 'SillyTavern 1.19.1',
        async importCharacter(file) {
            const format = fileExtension(file);
            if (!['json', 'png'].includes(format)) {
                throw new Error('当前适配器只导入 JSON 或 PNG 角色卡。');
            }
            const host = await runtime();
            const form = new FormDataCtor();
            form.append('avatar', file, file.name || `character.${format}`);
            form.append('file_type', format);
            const response = await fetchImpl('/api/characters/import', {
                method: 'POST',
                headers: host.getRequestHeaders({ omitContentType: true }),
                body: form,
                cache: 'no-cache',
            });
            assertResponse(response, '角色卡导入');
            const result = await response.json();
            if (result?.error || !result?.file_name) {
                throw new Error('酒馆未能完成角色卡导入，请检查文件格式和服务端日志。');
            }
            return { fileName: result.file_name, format };
        },

        async listUploadSources(type) {
            const host = await runtime();
            if (type === 'preset') {
                const presetModuleUrl = new URL('../../../../preset-manager.js', import.meta.url);
                const { getPresetManager } = await import(presetModuleUrl.href);
                const manager = getPresetManager(host.main_api);
                if (!manager) throw new Error('当前 API 类型没有可读取的预设管理器。');
                return manager.getAllPresets().map(name => ({ id: name, name }));
            }
            if (type === 'character') {
                const context = globalThis.SillyTavern?.getContext?.();
                const characters = Array.isArray(context?.characters) ? context.characters : [];
                return characters
                    .filter(character => character?.avatar && character?.name)
                    .map(character => ({ id: character.avatar, name: character.name, avatar: character.avatar }));
            }
            return [];
        },
        async exportUploadSource(type, sourceId) {
            const host = await runtime();
            if (type === 'preset') {
                const presetModuleUrl = new URL('../../../../preset-manager.js', import.meta.url);
                const { getPresetManager } = await import(presetModuleUrl.href);
                const manager = getPresetManager(host.main_api);
                if (!manager) throw new Error('当前 API 类型没有可读取的预设管理器。');
                const preset = manager.getPresetSettings(sourceId);
                if (!preset || typeof preset !== 'object') throw new Error('无法读取所选预设。');
                const payload = JSON.stringify(preset, null, 4) + '\\n';
                return new File([payload], sourceId + '.json', { type: 'application/json' });
            }
            if (type === 'character') {
                const response = await fetchImpl('/api/characters/export', {
                    method: 'POST',
                    headers: host.getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: sourceId, format: 'png' }),
                });
                assertResponse(response, '角色卡导出');
                const blob = await response.blob();
                if (!blob.size) throw new Error('酒馆返回了空角色卡文件。');
                return new File([blob], sourceId, { type: 'image/png' });
            }
            throw new Error('该类型需要从本地选择文件。');
        },
        async updateExtension(extensionName, { global = false } = {}) {
            const safeName = String(extensionName ?? '').trim();
            if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(safeName)) {
                throw new Error('扩展名称无效。');
            }
            const host = await runtime();
            const response = await fetchImpl('/api/extensions/update', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({ extensionName: safeName, global: Boolean(global) }),
            });
            if (!response.ok) {
                let detail = '';
                try { detail = await response.text(); } catch {}
                throw new Error('酒馆服务器更新失败：HTTP ' + response.status + (detail ? '：' + detail : ''));
            }
            const result = await response.json();
            if (!result || typeof result.shortCommitHash !== 'string') {
                throw new Error('酒馆服务器未返回有效的插件更新结果。');
            }
            return {
                shortCommitHash: result.shortCommitHash,
                isUpToDate: Boolean(result.isUpToDate),
                remoteUrl: result.remoteUrl ?? null,
                extensionPath: result.extensionPath ?? null,
            };
        },
        async importPreset(file, { name = file?.name ?? 'Imported preset', apiId } = {}) {
            if (fileExtension(file) !== 'json') throw new Error('酒馆预设必须是 JSON 文件。');
            const raw = await file.text();
            let preset;
            try {
                preset = JSON.parse(raw);
            } catch {
                throw new Error('预设 JSON 无法解析。');
            }
            if (!preset || typeof preset !== 'object' || Array.isArray(preset)) {
                throw new Error('预设内容必须是 JSON 对象。');
            }
            const host = await runtime();
            const selectedApi = String(apiId || host.main_api || '').trim();
            if (!SUPPORTED_PRESET_API_IDS.has(selectedApi)) {
                throw new Error(`当前 API 类型“${selectedApi || '未知'}”不支持通过酒馆预设接口保存；请切换到受支持的 API 类型后再导入。`);
            }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const safeBase = String(name).replace(/\.json$/i, '').trim() || 'Imported preset';
            const importedName = `${safeBase} - 导入 ${stamp}`;
            const response = await fetchImpl('/api/presets/save', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({ preset, name: importedName, apiId: selectedApi }),
            });
            assertResponse(response, '预设导入');
            const result = await response.json();
            if (!result?.name) throw new Error('酒馆未返回已保存的预设名称。');
            return { name: result.name, apiId: selectedApi };
        },
    };
}

export const SILLYTAVERN_PRESET_API_IDS = Object.freeze([...SUPPORTED_PRESET_API_IDS]);
