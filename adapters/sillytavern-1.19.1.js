const SUPPORTED_PRESET_API_IDS = new Set([
    'kobold', 'koboldhorde', 'novel', 'textgenerationwebui',
    'openai', 'instruct', 'context', 'sysprompt', 'reasoning',
]);

export function getSillyTavernRuntimeModuleUrl(baseUrl = import.meta.url) {
    // The extension adapter lives under public/scripts/extensions/.../adapters.
    // Import the host context module directly; public/script.js does not export
    // getRequestHeaders, while getContext() exposes it as part of the supported API.
    return new URL('../../../../../scripts/st-context.js', baseUrl);
}

async function loadSillyTavernRuntime() {
    const runtimeModule = await import(getSillyTavernRuntimeModuleUrl().href);
    if (typeof runtimeModule.getContext !== 'function') {
        throw new Error('无法加载 SillyTavern 运行时上下文模块。');
    }
    return runtimeModule.getContext();
}

async function loadSillyTavernPresetManager() {
    const moduleUrl = new URL('../../../../../scripts/preset-manager.js', import.meta.url);
    return import(moduleUrl.href);
}

async function loadSillyTavernNovelSettings() {
    const moduleUrl = new URL('../../../../../scripts/nai-settings.js', import.meta.url);
    return import(moduleUrl.href);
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
    getPresetManagerModule = loadSillyTavernPresetManager,
    getNovelSettingsModule = loadSillyTavernNovelSettings,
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
            const form = new FormDataCtor();
            form.append('avatar', file, file.name || `character.${format}`);
            form.append('file_type', format);
            const host = await runtime();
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
        async importWorldbook(file, { name = file?.name ?? 'Imported worldbook' } = {}) {
            if (fileExtension(file) !== 'json') throw new Error('世界书必须是 JSON 文件。');

            const raw = await file.text();
            let worldbook;
            try {
                worldbook = JSON.parse(raw);
            } catch {
                throw new Error('世界书 JSON 无法解析。');
            }
            if (!worldbook || typeof worldbook !== 'object' || Array.isArray(worldbook)
                || !worldbook.entries || typeof worldbook.entries !== 'object' || Array.isArray(worldbook.entries)) {
                throw new Error('世界书内容必须包含 entries 对象。');
            }

            const host = await runtime();
            const headers = host.getRequestHeaders();
            const listResponse = await fetchImpl('/api/worldinfo/list', {
                method: 'POST',
                headers,
            });
            assertResponse(listResponse, '世界书列表读取');
            const existing = await listResponse.json();
            if (!Array.isArray(existing)) throw new Error('酒馆未返回有效的世界书列表。');

            const safeBase = String(name).replace(/\.json$/i, '')
                .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
                .trim().slice(0, 100) || 'Imported worldbook';
            const usedNames = new Set(existing.map(item => String(item?.file_id ?? item?.name ?? '').trim().toLocaleLowerCase()));
            let importedName = safeBase;
            if (usedNames.has(importedName.toLocaleLowerCase())) {
                const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                importedName = safeBase + ' - 导入 ' + stamp;
                let suffix = 2;
                while (usedNames.has(importedName.toLocaleLowerCase())) {
                    importedName = safeBase + ' - 导入 ' + stamp + ' (' + suffix++ + ')';
                }
            }

            const form = new FormDataCtor();
            form.append('avatar', file, importedName + '.json');
            const response = await fetchImpl('/api/worldinfo/import', {
                method: 'POST',
                headers: host.getRequestHeaders({ omitContentType: true }),
                body: form,
                cache: 'no-cache',
            });
            assertResponse(response, '世界书导入');
            const result = await response.json();
            if (!result?.name) throw new Error('酒馆未返回已导入的世界书名称。');
            return { name: result.name };
        },
        async updateExtension(extensionName, {
            global = false,
            expectedRemoteUrl = null,
            expectedBranch = 'main',
        } = {}) {
            const safeName = String(extensionName ?? '').trim();
            if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(safeName)) {
                throw new Error('扩展名称无效。');
            }
            const host = await runtime();
            const headers = host.getRequestHeaders();
            const body = JSON.stringify({ extensionName: safeName, global: Boolean(global) });
            const normalizeRemote = value => {
                let remote = String(value ?? '').trim();
                if (!remote) return null;
                const scp = remote.match(/^git@github\.com:([^/]+\/[^/]+)$/i);
                if (scp) remote = 'https://github.com/' + scp[1];
                if (remote.startsWith('ssh://git@github.com/')) remote = 'https://github.com/' + remote.slice('ssh://git@github.com/'.length);
                try {
                    const url = new URL(remote);
                    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com'
                        || url.port || url.username || url.password || url.search || url.hash) return null;
                    const path = url.pathname.replace(/\.git$/i, '').replace(/\/$/, '').toLowerCase();
                    const segments = path.split('/').filter(Boolean);
                    if (segments.length !== 2 || segments.some(segment => segment === '.' || segment === '..')
                        || !segments.every(segment => /^[a-z0-9_.-]+$/.test(segment))) return null;
                    return 'https://github.com/' + segments.join('/');
                } catch {
                    return null;
                }
            };
            const assertExpectedRemote = result => {
                if (!expectedRemoteUrl) return;
                const actual = normalizeRemote(result?.remoteUrl);
                const expected = normalizeRemote(expectedRemoteUrl);
                if (!actual || !expected || actual !== expected) {
                    throw new Error('已停止更新：本地扩展 Git 远程仓库与官方仓库不一致。');
                }
            };

            // Preflight the installed checkout before allowing the server to run git pull.
            const versionResponse = await fetchImpl('/api/extensions/version', {
                method: 'POST',
                headers,
                body,
                cache: 'no-cache',
            });
            if (!versionResponse.ok) {
                let detail = '';
                try { detail = await versionResponse.text(); } catch {}
                throw new Error('酒馆服务器无法核对插件来源：HTTP ' + versionResponse.status + (detail ? '：' + detail : ''));
            }
            const installed = await versionResponse.json();
            if (!installed || !installed.currentCommitHash || !installed.currentBranchName) {
                throw new Error('当前插件目录不是可更新的 Git 仓库；请使用 ZIP 备用包手动更新。');
            }
            assertExpectedRemote(installed);
            if (expectedBranch && installed.currentBranchName !== expectedBranch) {
                throw new Error('当前插件位于分支 ' + installed.currentBranchName + '，不是预期的 ' + expectedBranch + '；为避免更新错误分支，已停止自动更新。');
            }

            const response = await fetchImpl('/api/extensions/update', {
                method: 'POST',
                headers,
                body,
                cache: 'no-cache',
            });
            if (!response.ok) {
                let detail = '';
                try { detail = await response.text(); } catch {}
                throw new Error('酒馆服务器更新失败：HTTP ' + response.status + (detail ? '：' + detail : ''));
            }
            const result = await response.json();
            if (!result || typeof result.shortCommitHash !== 'string' || !/^[a-f0-9]{7,40}$/i.test(result.shortCommitHash)) {
                throw new Error('酒馆服务器未返回有效的插件提交版本。');
            }
            assertExpectedRemote(result);
            return {
                shortCommitHash: result.shortCommitHash,
                isUpToDate: Boolean(result.isUpToDate),
                remoteUrl: result.remoteUrl ?? null,
                extensionPath: result.extensionPath ?? null,
                branch: installed.currentBranchName,
                previousCommitHash: installed.currentCommitHash,
            };
        },
        async listPresets({ apiId } = {}) {
            const host = await runtime();
            const selectedApi = String(apiId || host.mainApi || '').trim();
            if (!SUPPORTED_PRESET_API_IDS.has(selectedApi)) {
                throw new Error('当前 API 类型不支持读取本地预设：' + (selectedApi || '未知'));
            }
            const presetManagerModule = await getPresetManagerModule();
            const manager = presetManagerModule.getPresetManager?.(selectedApi);
            if (!manager || typeof manager.getAllPresets !== 'function'
                || typeof manager.getPresetList !== 'function' || typeof manager.isKeyedApi !== 'function'
                || typeof manager.getSelectedPresetName !== 'function') {
                throw new Error('无法取得当前 API 的酒馆原生预设管理器。');
            }
            const { presets, preset_names: presetNames } = manager.getPresetList();
            if (!Array.isArray(presets) || !presetNames || typeof presetNames !== 'object') {
                throw new Error('酒馆预设管理器返回了无效的本地预设列表。');
            }
            const keyed = manager.isKeyedApi();
            const selectedName = manager.getSelectedPresetName();
            const items = manager.getAllPresets().map(name => {
                const index = keyed
                    ? (Array.isArray(presetNames) ? presetNames.indexOf(name) : -1)
                    : presetNames[name];
                const data = Number.isInteger(index) ? presets[index] : null;
                return {
                    name: String(name),
                    selected: String(name) === String(selectedName),
                    available: data != null && typeof data === 'object',
                    preset: data != null && typeof data === 'object' ? structuredClone(data) : null,
                };
            });
            return { apiId: selectedApi, selectedName, presets: items };
        },
        async listWorldbooks() {
            const host = await runtime();
            const response = await fetchImpl('/api/worldinfo/list', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({}),
                cache: 'no-cache',
            });
            assertResponse(response, '本地世界书列表读取');
            const worldbooks = await response.json();
            if (!Array.isArray(worldbooks)) throw new Error('酒馆未返回有效的本地世界书列表。');
            return worldbooks.filter(item => item && typeof item.file_id === 'string')
                .map(item => ({ fileId: item.file_id, name: String(item.name ?? item.file_id) }));
        },
        async exportWorldbook(fileId) {
            const name = String(fileId ?? '').trim();
            if (!/^[^/\\\\\u0000-\u001f]{1,255}$/.test(name)) throw new Error('世界书文件名无效。');
            const host = await runtime();
            const response = await fetchImpl('/api/worldinfo/get', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({ name }),
                cache: 'no-cache',
            });
            assertResponse(response, '世界书导出');
            const data = await response.json();
            if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
                throw new Error('酒馆返回的世界书缺少有效 entries。');
            }
            return {
                name,
                filename: name + '.json',
                blob: new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
            };
        },
        async listCharacters() {
            const host = await runtime();
            const response = await fetchImpl('/api/characters/all', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({}),
                cache: 'no-cache',
            });
            assertResponse(response, '本地角色卡列表读取');
            const characters = await response.json();
            if (!Array.isArray(characters)) throw new Error('酒馆未返回有效的本地角色卡列表。');
            return characters.filter(item => item && typeof item === 'object' && typeof item.avatar === 'string')
                .map(item => ({
                    name: String(item.name ?? item.avatar),
                    avatar: item.avatar,
                    description: String(item.description ?? ''),
                    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
                }));
        },
        async exportCharacter(avatar, format = 'json') {
            const avatarName = String(avatar ?? '').trim();
            if (!/^[^/\\\\\u0000-\u001f]{1,255}\.png$/i.test(avatarName)) {
                throw new Error('角色卡头像文件名无效。');
            }
            if (!['json', 'png'].includes(format)) throw new Error('角色卡导出格式只支持 JSON 或 PNG。');
            const host = await runtime();
            const response = await fetchImpl('/api/characters/export', {
                method: 'POST',
                headers: host.getRequestHeaders(),
                body: JSON.stringify({ avatar_url: avatarName, format }),
                cache: 'no-cache',
            });
            assertResponse(response, '角色卡导出');
            const blob = await response.blob();
            if (!blob.size) throw new Error('酒馆返回了空角色卡文件。');
            return { blob, filename: avatarName.replace(/\.png$/i, '') + '.' + format, format };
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
            const selectedApi = String(apiId || host.mainApi || '').trim();
            if (!SUPPORTED_PRESET_API_IDS.has(selectedApi)) {
                throw new Error(`当前 API 类型“${selectedApi || '未知'}”不支持通过酒馆预设接口保存；请切换到受支持的 API 类型后再导入。`);
            }

            // Use SillyTavern's own manager so API-specific conversions and validation
            // (e.g. NovelAI and Instruct templates) stay aligned with the host.
            const presetManagerModule = await getPresetManagerModule();
            const manager = presetManagerModule.getPresetManager?.(selectedApi);
            if (!manager || typeof manager.getAllPresets !== 'function'
                || typeof manager.savePreset !== 'function' || typeof manager.getPresetList !== 'function'
                || typeof manager.isKeyedApi !== 'function' || !manager.select?.[0]) {
                throw new Error('无法取得当前 API 的酒馆原生预设管理器；请确认酒馆已完成初始化。');
            }

            const safeBase = String(name).replace(/\.json$/i, '')
                .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
                .trim().slice(0, 100) || 'Imported preset';
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const existing = new Set(manager.getAllPresets().map(value => String(value).toLocaleLowerCase()));
            const baseName = safeBase + ' - 导入 ' + stamp;
            let importedName = baseName;
            let suffix = 2;
            while (existing.has(importedName.toLocaleLowerCase())) {
                importedName = baseName + ' (' + suffix++ + ')';
            }

            // Prepare all API-specific conversion and in-memory list operations
            // before the server write, so a missing converter cannot report failure
            // after the preset has already been saved.
            let listPreset = preset;
            if (selectedApi === 'novel') {
                const novelSettings = await getNovelSettingsModule();
                if (typeof novelSettings.convertNovelPreset !== 'function') {
                    throw new Error('无法取得酒馆 NovelAI 预设转换器。');
                }
                listPreset = novelSettings.convertNovelPreset(preset);
            }
            const { presets, preset_names: presetNames } = manager.getPresetList();
            const keyed = manager.isKeyedApi();
            const selectElement = manager.select?.[0];
            if (!Array.isArray(presets) || !presetNames || typeof presetNames !== 'object'
                || !selectElement?.ownerDocument?.createElement || typeof selectElement.append !== 'function') {
                throw new Error('酒馆预设管理器无法安全更新内存列表。');
            }
            const value = presets.length;
            const optionValue = keyed ? importedName : String(value);
            const option = selectElement.ownerDocument.createElement('option');
            option.value = optionValue;
            option.textContent = importedName;
            option.selected = false;

            // skipUpdate prevents the host manager from selecting the imported preset.
            await manager.savePreset(importedName, preset, { skipUpdate: true });

            // The host save succeeded. Mirror the saved item in memory without
            // firing a select change event or changing the active preset.
            presets.push(listPreset);
            if (keyed) presetNames[value] = importedName;
            else presetNames[importedName] = value;
            selectElement.append(option);

            return { name: importedName, apiId: selectedApi };
        },
    };
}

export const SILLYTAVERN_PRESET_API_IDS = Object.freeze([...SUPPORTED_PRESET_API_IDS]);
