import { fetchLibraryCatalog, downloadLibraryResource, parseRepositoryInput } from '../resources/github-library.js';
import { registerPersonalResource } from '../resources/personal-upload.js';
import { registerPlatformAdapter, getPlatformAdapter } from '../adapters/registry.js';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';
import { githubService } from '../core/github-service.js';
import { parsePresetText } from './presets/parser.js';
import { parseCharacterJson, parseCharacterPng } from './characters/parser.js';
import { readBoundedResourceBlob } from '../resources/download-limits.js';
import { findInstalledResource, findResourceUpdate } from '../core/installed-resources.js';
import { compareVersions } from '../core/semver.js';


const DEFAULT_REPOSITORY = 'https://github.com/duya10086/u-assets-7f3c2';
const DEFAULT_UPLOAD_REPOSITORY = 'https://github.com/duya10086/unbound-uploads';
const DEFAULT_BRANCH = 'main';

export function isValidResourceVersion(value) {
    return compareVersions(value, value) === 0;
}

export function repositoryApiRoot(repository) {
    return 'https://api.github.com/repos/' + parseRepositoryInput(repository).fullName;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || 'resource';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function resourceGroup(resource) {
    return resource._source === 'personal' ? '个人上传' : '正式资源';
}

function safeFilename(resource) {
    const leaf = String(resource.path).split('/').pop() || resource.id;
    return leaf.replace(/[\\\\/:*?"<>|]/g, '_');
}

export function mountLibraryCenter(container, {
    context = null,
    repository = DEFAULT_REPOSITORY,
    uploadsRepository = DEFAULT_UPLOAD_REPOSITORY,
    branch = DEFAULT_BRANCH,
    getInstalledResources = () => [],
    onResourceInstalled = async () => {},
} = {}) {
    if (!container) throw new Error('资源中心容器不存在。');
    if (!getPlatformAdapter('sillytavern-1.19.1')) registerPlatformAdapter(createSillyTavernAdapter());
    container.replaceChildren();

    const header = element('div', 'ubt-library-header');
    const heading = element('div', 'ubt-library-heading');
    heading.append(element('h3', '', 'GitHub 资源中心'));
    heading.append(element('p', 'ubt-library-subtitle', '正式资源库只读 · 个人上传独立存放'));
    const refresh = element('button', 'ubt-library-refresh', '刷新清单');
    refresh.type = 'button';
    header.append(heading, refresh);

    const toolbar = element('div', 'ubt-library-toolbar');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = '搜索名称、描述或标签';
    search.setAttribute('aria-label', '搜索资源');
    const typeFilter = document.createElement('select');
    typeFilter.setAttribute('aria-label', '资源类型');
    for (const [value, label] of [['all', '全部类型'], ['preset', '预设'], ['character', '角色卡'], ['worldbook', '世界书'], ['script', '插件脚本']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        typeFilter.append(option);
    }
    toolbar.append(search, typeFilter);

    const status = element('div', 'ubt-library-status', '正在连接资源库……');
    status.setAttribute('aria-live', 'polite');
    const list = element('div', 'ubt-library-list');
    const upload = element('details', 'ubt-library-upload');
    const uploadSummary = element('summary', '', '上传个人资源');
    const uploadFields = element('div', 'ubt-library-upload-fields');
    const token = document.createElement('input');
    token.type = 'password';
    token.autocomplete = 'off';
    token.placeholder = '个人上传库 Fine-grained Token（本次页面会话使用）';
    token.setAttribute('aria-label', 'GitHub 上传令牌');
    const uploadType = document.createElement('select');
    uploadType.setAttribute('aria-label', '上传资源类型');
    for (const [value, label] of [['preset', '预设'], ['character', '角色卡'], ['worldbook', '世界书'], ['script', '插件脚本']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = label; uploadType.append(option);
    }
    const uploadName = document.createElement('input');
    uploadName.placeholder = '资源名称';
    const uploadDescription = document.createElement('input');
    uploadDescription.placeholder = '简短描述（可选）';
    const uploadVersion = document.createElement('input');
    uploadVersion.value = '1.0.0';
    uploadVersion.placeholder = '版本号，例如 1.0.0';
    const uploadFile = document.createElement('input');
    uploadFile.type = 'file';
    uploadFile.accept = '.json,.png,.js,.mjs,.css,application/json,image/png,text/javascript,text/css';
    const uploadButton = element('button', 'ubt-resource-upload-button', '上传到个人库');
    uploadButton.type = 'button';
    const uploadNote = element('p', 'ubt-library-footnote', '个人上传库目前为私有仓库。请使用仅授予 unbound-uploads 仓库 Contents: Read and write 的 Fine-grained PAT；令牌只保存在当前页面内存，关闭页面后需重新输入。支持预设、角色卡、世界书和插件脚本。脚本只作为文件存储和下载，不会在酒馆中自动执行。正式资源库只读，草稿库不会出现在资源列表中。输入令牌后点击“刷新清单”即可加载个人资源。');
    uploadFields.append(token, uploadType, uploadName, uploadDescription, uploadVersion, uploadFile, uploadButton, uploadNote);
    upload.append(uploadSummary, uploadFields);

    const localSection = element('section', 'ubt-local-library');
    const localHeader = element('div', 'ubt-local-library-header');
    const localHeading = element('div', '', '');
    localHeading.append(element('h4', '', '本地资源'));
    localHeading.append(element('p', 'ubt-library-subtitle', '读取当前酒馆 API 的本地预设和角色卡；仅提供查看与导出，不会自动覆盖或删除。'));
    const localRefresh = element('button', 'ubt-library-refresh', '刷新本地资源');
    localRefresh.type = 'button';
    localHeader.append(localHeading, localRefresh);
    const localStatus = element('div', 'ubt-library-status', '等待读取本地资源……');
    localStatus.setAttribute('aria-live', 'polite');
    const localPresetHeading = element('h5', '', '本地预设');
    const localPresetList = element('div', 'ubt-library-list');
    const localCharacterHeading = element('h5', '', '本地角色卡');
    const localCharacterList = element('div', 'ubt-library-list');
    const localWorldbookHeading = element('h5', '', '本地世界书');
    const localWorldbookList = element('div', 'ubt-library-list');
    localSection.append(localHeader, localStatus, localPresetHeading, localPresetList, localCharacterHeading, localCharacterList, localWorldbookHeading, localWorldbookList);

    const footer = element('p', 'ubt-library-footnote', '正式资源从 u-assets-7f3c2 读取；个人资源从 unbound-uploads 读取和上传。两者完全分离，上传不会修改正式资源清单。插件脚本只提供文件下载，不会被资源中心自动执行。');
    container.append(header, toolbar, status, list, upload, localSection, footer);

    let resources = [];
    let localPresets = [];
    let localCharacters = [];
    let localWorldbooks = [];
    let localPresetApiId = '';
    let loading = false;
    let localLoading = false;
    let localReloadRequested = false;

    function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const type = typeFilter.value;
        const filtered = resources.filter(item => {
            if (type !== 'all' && item.type !== type) return false;
            const haystack = [item.name, item.description, item.id, item.path, ...(item.tags ?? [])].join(' ').toLocaleLowerCase();
            return !query || haystack.includes(query);
        });
        list.replaceChildren();
        if (!filtered.length) {
            list.append(element('div', 'ubt-library-empty', resources.length ? '没有符合条件的资源。' : '资源清单目前为空。'));
            return;
        }
        for (const resource of filtered) {
            const card = element('article', 'ubt-resource-card');
            const top = element('div', 'ubt-resource-card-top');
            const title = element('strong', 'ubt-resource-name', resource.name);
            const kind = element('span', 'ubt-resource-kind', resource.type === 'preset' ? '预设' : resource.type === 'character' ? '角色卡' : resource.type === 'worldbook' ? '世界书' : '插件脚本');
            top.append(title, kind);
            const description = element('p', 'ubt-resource-description', resource.description || '暂无描述');
            const meta = element('div', 'ubt-resource-meta');
            meta.append(
                element('span', 'ubt-resource-version', 'v' + resource.version),
                element('span', 'ubt-resource-origin', resourceGroup(resource)),
                element('span', 'ubt-resource-format', resource.format || '未知格式'),
            );
            const actions = element('div', 'ubt-resource-actions');
            const download = element('button', 'ubt-resource-download', '下载文件');
            download.type = 'button';
            download.addEventListener('click', async () => {
                download.disabled = true;
                const previous = download.textContent;
                download.textContent = '下载中…';
                try {
                    const sourceRepository = resource._repository || repository;
                    const sourceBranch = resource._branch || branch;
                    const sourceToken = resource._source === 'personal' ? token.value.trim() : '';
                    const response = await downloadLibraryResource(sourceRepository, resource, { branch: sourceBranch, accessToken: sourceToken });
                    const blob = await readBoundedResourceBlob(response);
                    if (resource.sha256) {
                        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
                        const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
                        if (actual.toLowerCase() !== resource.sha256.toLowerCase()) throw new Error('SHA-256 校验失败，文件可能与清单不一致；已取消下载。');
                    }
                    triggerDownload(blob, safeFilename(resource));
                    status.textContent = '已下载并校验：' + resource.name;
                } catch (error) {
                    status.textContent = '下载失败：' + error.message;
                } finally {
                    download.disabled = false;
                    download.textContent = previous;
                }
            });
            const importButton = element('button', 'ubt-resource-import', '导入酒馆');
            importButton.type = 'button';
            if (resource.type === 'script') {
                importButton.textContent = '脚本仅下载';
                importButton.disabled = true;
                importButton.title = '脚本作为普通文件下载，不会自动执行。';
            } else importButton.addEventListener('click', async () => {
                importButton.disabled = true;
                const previous = importButton.textContent;
                importButton.textContent = '导入中…';
                try { await importResource(resource); }
                catch (error) { status.textContent = '导入失败：' + error.message; }
                finally {
                    importButton.disabled = false;
                    importButton.textContent = previous;
                }
            });
            actions.append(download, importButton);
            card.append(top, description, meta, actions);
            list.append(card);
        }
    }

    async function importResource(resource, statusTarget = status) {
        const sourceRepository = resource._repository || repository;
        const sourceBranch = resource._branch || branch;
        const sourceToken = resource._source === 'personal' ? token.value.trim() : '';
        const response = await downloadLibraryResource(sourceRepository, resource, { branch: sourceBranch, accessToken: sourceToken });
        const blob = await readBoundedResourceBlob(response);
        if (resource.sha256) {
            const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
            const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
            if (actual.toLowerCase() !== resource.sha256.toLowerCase()) {
                throw new Error('SHA-256 校验失败，已取消导入。');
            }
        }
        const filename = safeFilename(resource);
        const file = new File([blob], filename, { type: resource.format === 'png' ? 'image/png' : 'application/json' });
        const adapter = getPlatformAdapter('sillytavern-1.19.1');
        if (!adapter) throw new Error('酒馆适配器未加载。');

        let localName = '';
        let apiId = null;
        let successText = '';
        if (resource.type === 'character') {
            const result = await adapter.importCharacter(file);
            localName = result.fileName;
            successText = '已导入酒馆角色卡：' + result.fileName;
        } else if (resource.type === 'worldbook') {
            if (typeof adapter.importWorldbook !== 'function') throw new Error('当前酒馆适配器不支持世界书导入。');
            const result = await adapter.importWorldbook(file, { name: resource.name });
            localName = result.name;
            successText = '已导入酒馆世界书：' + result.name;
        } else if (resource.type === 'preset') {
            const result = await adapter.importPreset(file, { name: resource.name });
            localName = result.name;
            apiId = result.apiId;
            successText = '已导入酒馆预设：' + result.name + '（' + result.apiId + '，未切换当前预设）';
        } else {
            throw new Error('当前资源类型不支持导入酒馆。');
        }

        try {
            await onResourceInstalled({
                resourceId: resource.id,
                type: resource.type,
                resourceName: resource.name,
                repository: sourceRepository,
                localName,
                apiId,
                version: resource.version,
                sha256: resource.sha256 ?? null,
                installedAt: new Date().toISOString(),
            });
            successText += ' · 已记录资源版本';
        } catch (error) {
            successText += ' · 版本记录未保存：' + error.message;
        }
        await loadLocalResources();
        statusTarget.textContent = successText;
        return { localName, apiId };
    }

    function safeLocalFilename(value) {
        return String(value ?? 'resource').replace(/[\\\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'resource';
    }

    function renderLocalResources() {
        const query = search.value.trim().toLocaleLowerCase();
        localPresetList.replaceChildren();
        localCharacterList.replaceChildren();

        const installedEntries = getInstalledResources();
        const activeInstalledEntries = installedEntries.filter(record => {
            if (record.type === 'preset') return localPresets.some(item =>
                item.name.toLocaleLowerCase() === record.localName.toLocaleLowerCase())
                && localPresetApiId === record.apiId;
            if (record.type === 'character') return localCharacters.some(item =>
                item.avatar.replace(/\.png$/i, '').toLocaleLowerCase() === record.localName.replace(/\.png$/i, '').toLocaleLowerCase());
            if (record.type === 'worldbook') return localWorldbooks.some(item =>
                item.fileId.toLocaleLowerCase() === record.localName.toLocaleLowerCase());
            return false;
        });
        const filteredPresets = localPresets.filter(item => !query
            || [item.name, item.apiId, item.preset ? Object.keys(item.preset).join(' ') : ''].join(' ').toLocaleLowerCase().includes(query));
        if (!filteredPresets.length) {
            localPresetList.append(element('div', 'ubt-library-empty', localPresets.length ? '没有符合条件的本地预设。' : '当前 API 没有可读取的本地预设。'));
        }
        for (const item of filteredPresets) {
            const card = element('article', 'ubt-resource-card');
            const top = element('div', 'ubt-resource-card-top');
            top.append(
                element('strong', 'ubt-resource-name', item.name),
                element('span', 'ubt-resource-kind', item.selected ? '当前使用' : '本地预设'),
            );
            const meta = element('div', 'ubt-resource-meta');
            meta.append(element('span', 'ubt-resource-format', localPresetApiId));
            const installed = findInstalledResource(activeInstalledEntries, { type: 'preset', localName: item.name, apiId: localPresetApiId });
            const update = findResourceUpdate(installed, activeInstalledEntries, resources);
            if (installed) meta.append(element('span', 'ubt-resource-version', '已安装 v' + installed.version));
            if (update) meta.append(element('span', 'ubt-resource-origin', '有新版 v' + update.version + '（副本导入）'));
            const actions = element('div', 'ubt-resource-actions');
            if (update) {
                const updateButton = element('button', 'ubt-resource-import', '导入新版副本');
                updateButton.type = 'button';
                updateButton.addEventListener('click', async () => {
                    updateButton.disabled = true;
                    const previous = updateButton.textContent;
                    updateButton.textContent = '导入中…';
                    try { await importResource(update, localStatus); }
                    catch (error) { localStatus.textContent = '新版导入失败：' + error.message; }
                    finally { updateButton.disabled = false; updateButton.textContent = previous; }
                });
                actions.append(updateButton);
            }
            const exportButton = element('button', 'ubt-resource-download', '导出 JSON');
            exportButton.type = 'button';
            exportButton.disabled = !item.available || !item.preset;
            exportButton.addEventListener('click', () => {
                if (!item.preset) return;
                const blob = new Blob([JSON.stringify(item.preset, null, 2)], { type: 'application/json' });
                triggerDownload(blob, safeLocalFilename(item.name) + '.json');
                localStatus.textContent = '已导出预设：' + item.name;
            });
            actions.append(exportButton);
            card.append(top, meta, actions);
            localPresetList.append(card);
        }

        const filteredCharacters = localCharacters.filter(item => !query
            || [item.name, item.avatar, item.description, ...item.tags].join(' ').toLocaleLowerCase().includes(query));
        if (!filteredCharacters.length) {
            localCharacterList.append(element('div', 'ubt-library-empty', localCharacters.length ? '没有符合条件的本地角色卡。' : '酒馆中没有可读取的本地角色卡。'));
        }
        for (const character of filteredCharacters) {
            const card = element('article', 'ubt-resource-card');
            const top = element('div', 'ubt-resource-card-top');
            top.append(
                element('strong', 'ubt-resource-name', character.name),
                element('span', 'ubt-resource-kind', '本地角色卡'),
            );
            const description = element('p', 'ubt-resource-description', character.description || character.avatar);
            const meta = element('div', 'ubt-resource-meta');
            meta.append(element('span', 'ubt-resource-format', character.avatar));
            const installed = findInstalledResource(activeInstalledEntries, { type: 'character', localName: character.avatar });
            const update = findResourceUpdate(installed, activeInstalledEntries, resources);
            if (installed) meta.append(element('span', 'ubt-resource-version', '已安装 v' + installed.version));
            if (update) meta.append(element('span', 'ubt-resource-origin', '有新版 v' + update.version + '（副本导入）'));
            const actions = element('div', 'ubt-resource-actions');
            if (update) {
                const updateButton = element('button', 'ubt-resource-import', '导入新版副本');
                updateButton.type = 'button';
                updateButton.addEventListener('click', async () => {
                    updateButton.disabled = true;
                    const previous = updateButton.textContent;
                    updateButton.textContent = '导入中…';
                    try { await importResource(update, localStatus); }
                    catch (error) { localStatus.textContent = '新版导入失败：' + error.message; }
                    finally { updateButton.disabled = false; updateButton.textContent = previous; }
                });
                actions.append(updateButton);
            }
            for (const format of ['json', 'png']) {
                const exportButton = element('button', 'ubt-resource-download', '导出 ' + format.toUpperCase());
                exportButton.type = 'button';
                exportButton.addEventListener('click', async () => {
                    exportButton.disabled = true;
                    const previous = exportButton.textContent;
                    exportButton.textContent = '导出中…';
                    try {
                        const adapter = getPlatformAdapter('sillytavern-1.19.1');
                        const result = await adapter.exportCharacter(character.avatar, format);
                        triggerDownload(result.blob, safeLocalFilename(result.filename));
                        localStatus.textContent = '已导出角色卡：' + character.name + '（' + format.toUpperCase() + '）';
                    } catch (error) {
                        localStatus.textContent = '角色卡导出失败：' + error.message;
                    } finally {
                        exportButton.disabled = false;
                        exportButton.textContent = previous;
                    }
                });
                actions.append(exportButton);
            }
            card.append(top, description, meta, actions);
            localCharacterList.append(card);
        }
        const filteredWorldbooks = localWorldbooks.filter(item => !query
            || [item.name, item.fileId].join(' ').toLocaleLowerCase().includes(query));
        if (!filteredWorldbooks.length) {
            localWorldbookList.append(element('div', 'ubt-library-empty', localWorldbooks.length ? '没有符合条件的本地世界书。' : '酒馆中没有可读取的本地世界书。'));
        }
        for (const worldbook of filteredWorldbooks) {
            const card = element('article', 'ubt-resource-card');
            const top = element('div', 'ubt-resource-card-top');
            top.append(
                element('strong', 'ubt-resource-name', worldbook.name),
                element('span', 'ubt-resource-kind', '本地世界书'),
            );
            const meta = element('div', 'ubt-resource-meta');
            meta.append(element('span', 'ubt-resource-format', worldbook.fileId));
            const installed = findInstalledResource(activeInstalledEntries, { type: 'worldbook', localName: worldbook.fileId });
            const update = findResourceUpdate(installed, activeInstalledEntries, resources);
            if (installed) meta.append(element('span', 'ubt-resource-version', '已安装 v' + installed.version));
            if (update) meta.append(element('span', 'ubt-resource-origin', '有新版 v' + update.version + '（副本导入）'));
            const actions = element('div', 'ubt-resource-actions');
            if (update) {
                const updateButton = element('button', 'ubt-resource-import', '导入新版副本');
                updateButton.type = 'button';
                updateButton.addEventListener('click', async () => {
                    updateButton.disabled = true;
                    const previous = updateButton.textContent;
                    updateButton.textContent = '导入中…';
                    try { await importResource(update, localStatus); }
                    catch (error) { localStatus.textContent = '新版导入失败：' + error.message; }
                    finally { updateButton.disabled = false; updateButton.textContent = previous; }
                });
                actions.append(updateButton);
            }
            const exportButton = element('button', 'ubt-resource-download', '导出 JSON');
            exportButton.type = 'button';
            exportButton.addEventListener('click', async () => {
                exportButton.disabled = true;
                const previous = exportButton.textContent;
                exportButton.textContent = '导出中…';
                try {
                    const adapter = getPlatformAdapter('sillytavern-1.19.1');
                    const result = await adapter.exportWorldbook(worldbook.fileId);
                    triggerDownload(result.blob, safeLocalFilename(result.filename));
                    localStatus.textContent = '已导出世界书：' + worldbook.name;
                } catch (error) {
                    localStatus.textContent = '世界书导出失败：' + error.message;
                } finally {
                    exportButton.disabled = false;
                    exportButton.textContent = previous;
                }
            });
            actions.append(exportButton);
            card.append(top, meta, actions);
            localWorldbookList.append(card);
        }
    }

    async function loadLocalResources() {
        if (localLoading) {
            // Coalesce API changes during an in-flight read into one fresh read.
            localReloadRequested = true;
            return;
        }
        localLoading = true;
        localReloadRequested = false;
        localRefresh.disabled = true;
        localStatus.textContent = '正在读取酒馆本地预设、角色卡和世界书……';
        try {
            const adapter = getPlatformAdapter('sillytavern-1.19.1');
            if (!adapter) throw new Error('SillyTavern 适配器尚未初始化。');
            const [presetResult, characterResult, worldbookResult] = await Promise.allSettled([
                adapter.listPresets(),
                adapter.listCharacters(),
                adapter.listWorldbooks(),
            ]);
            if (presetResult.status === 'fulfilled') {
                localPresetApiId = presetResult.value.apiId;
                localPresets = presetResult.value.presets;
            } else {
                localPresetApiId = '';
                localPresets = [];
            }
            if (characterResult.status === 'fulfilled') localCharacters = characterResult.value;
            else localCharacters = [];
            if (worldbookResult.status === 'fulfilled') localWorldbooks = worldbookResult.value;
            else localWorldbooks = [];
            const errors = [];
            if (presetResult.status === 'rejected') errors.push('预设：' + String(presetResult.reason?.message ?? presetResult.reason));
            if (characterResult.status === 'rejected') errors.push('角色卡：' + String(characterResult.reason?.message ?? characterResult.reason));
            if (worldbookResult.status === 'rejected') errors.push('世界书：' + String(worldbookResult.reason?.message ?? worldbookResult.reason));
            localStatus.textContent = errors.length
                ? '本地资源部分不可用：' + errors.join('；')
                : '当前 API：' + localPresetApiId + ' · 本地预设 ' + localPresets.length + ' 项 · 角色卡 ' + localCharacters.length + ' 张 · 世界书 ' + localWorldbooks.length + ' 本';
            renderLocalResources();
        } catch (error) {
            localStatus.textContent = '本地资源读取失败：' + error.message;
        } finally {
            localLoading = false;
            localRefresh.disabled = false;
            if (localReloadRequested) {
                localReloadRequested = false;
                void loadLocalResources();
            }
        }
    }

    async function load() {
        if (loading) return;
        loading = true;
        refresh.disabled = true;
        status.textContent = '正在读取 GitHub 资源清单……';
        try {
            const result = await fetchLibraryCatalog(repository, { branch });
            resources = result.catalog.resources.map(item => ({ ...item, _repository: repository, _branch: branch, _source: 'official' }));
            const accessToken = token.value.trim();
            if (accessToken) {
                try {
                    const personal = await fetchLibraryCatalog(uploadsRepository, { branch, accessToken });
                    resources.push(...personal.catalog.resources.map(item => ({ ...item, _repository: uploadsRepository, _branch: branch, _source: 'personal' })));
                    status.textContent = '正式资源 ' + result.catalog.resources.length + ' 项 · 个人上传 ' + personal.catalog.resources.length + ' 项';
                } catch (error) {
                    status.textContent = '正式资源已连接；个人上传库读取失败：' + error.message;
                }
            } else {
                status.textContent = '已连接正式资源库 ' + result.repository.fullName + ' · ' + result.catalog.resources.length + ' 项；输入个人库令牌并刷新可加载私有资源';
            }
            render();
            renderLocalResources();
        } catch (error) {
            resources = [];
            list.replaceChildren();
            renderLocalResources();
            status.textContent = '资源库连接失败：' + error.message;
        } finally {
            loading = false;
            refresh.disabled = false;
        }
    }

    async function githubRequest(url, method, body, accessToken) {
        return githubService.json(url, { method, body, accessToken });
    }

    function bytesToBase64(bytes) {
        let binary = '';
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        return btoa(binary);
    }

    async function uploadPersonalResource() {
        const accessToken = token.value.trim();
        const file = uploadFile.files?.[0];
        const type = uploadType.value;
        const name = uploadName.value.trim();
        const version = uploadVersion.value.trim();
        if (!accessToken) throw new Error('请先填写 GitHub Fine-grained Token。');
        if (!file || !name) throw new Error('请填写资源名称并选择文件。');
        if (name.length > 160 || uploadDescription.value.trim().length > 2000) {
            throw new Error('资源名称最多 160 字符，描述最多 2,000 字符。');
        }
        if (!isValidResourceVersion(version)) throw new Error('版本号请使用 x.y.z 或 x.y.z-beta 格式。');
        if (file.size > 20 * 1024 * 1024) throw new Error('单文件暂限 20 MB。');
        const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
        if (!['png', 'json', 'js', 'mjs', 'css'].includes(extension)) throw new Error('目前只接受 PNG、JSON、JS、MJS 或 CSS 文件。');
        if (type === 'preset' && extension !== 'json') throw new Error('预设请上传 JSON 文件。');
        if (type === 'character' && !['json', 'png'].includes(extension)) throw new Error('角色卡请上传 JSON 或 PNG 文件。');
        if (type === 'worldbook' && extension !== 'json') throw new Error('世界书请上传 JSON 文件。');
        if (type === 'script' && !['js', 'mjs', 'css', 'json'].includes(extension)) throw new Error('插件脚本请上传 JS、MJS、CSS 或 JSON 文件。');
        if (type === 'preset') parsePresetText(await file.text(), file.name);
        if (type === 'character') {
            if (extension === 'json') parseCharacterJson(await file.text(), file.name);
            else await parseCharacterPng(file);
        }
        if (type === 'worldbook') {
            let parsed;
            try { parsed = JSON.parse(await file.text()); }
            catch { throw new Error('世界书 JSON 无法解析。'); }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
                || !parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
                throw new Error('世界书内容必须包含 entries 对象。');
            }
        }

        const bytes = new Uint8Array(await file.arrayBuffer());
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'resource';
        const uniqueSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
        const id = slug + '-' + uniqueSuffix;
        const folder = type === 'preset' ? 'presets' : type === 'character' ? 'character-cards' : type === 'worldbook' ? 'worldbooks' : 'scripts';
        const path = folder + '/' + id + '-v' + version + '.' + extension;
        const apiRoot = repositoryApiRoot(uploadsRepository);
        const encoded = bytesToBase64(bytes);

        try {
            await githubRequest(apiRoot + '/contents/' + path.split('/').map(encodeURIComponent).join('/'), 'PUT', {
                message: 'Upload personal ' + type + ': ' + name + ' v' + version,
                content: encoded,
                branch,
            }, accessToken);
        } catch (error) {
            // A network failure can happen after GitHub has accepted the PUT.
            // Keep the unique destination visible so the user can inspect it
            // before retrying instead of accidentally uploading a duplicate.
            const failure = new Error(
                '个人资源文件上传失败或结果未能确认。请先刷新个人库并检查路径，再决定是否重试。' +
                '资源 ID：' + id + '；文件路径：' + path +
                (error?.message ? '。详情：' + error.message : '')
            );
            failure.resourceId = id;
            failure.resourcePath = path;
            throw failure;
        }

        const resource = {
            id, type, name, description: uploadDescription.value.trim(),
            version, path, format: extension,
            baseVersion: null, updatedAt: new Date().toISOString(), sha256,
        };
        await registerPersonalResource(uploadsRepository, resource, {
            branch,
            accessToken,
            request: githubRequest,
            maxAttempts: 3,
        });
        uploadFile.value = '';
        status.textContent = '上传完成：' + name + ' 已登记在个人上传库。';
        await load();
    }

    uploadButton.addEventListener('click', async () => {
        uploadButton.disabled = true;
        uploadButton.textContent = '上传中…';
        try { await uploadPersonalResource(); }
        catch (error) { status.textContent = '上传失败：' + error.message; }
        finally { uploadButton.disabled = false; uploadButton.textContent = '上传到个人库'; }
    });

    refresh.addEventListener('click', async () => { await load(); await loadLocalResources(); });
    localRefresh.addEventListener('click', loadLocalResources);
    search.addEventListener('input', () => { render(); renderLocalResources(); });
    typeFilter.addEventListener('change', render);
    const eventSource = context?.eventSource;
    const eventTypes = context?.event_types ?? context?.eventTypes;
    const mainApiChangedEvent = eventTypes?.MAIN_API_CHANGED;
    const handleMainApiChanged = () => { void loadLocalResources(); };
    if (mainApiChangedEvent && eventSource?.on) eventSource.on(mainApiChangedEvent, handleMainApiChanged);
    void (async () => { await load(); await loadLocalResources(); })();

    return {
        refresh: load,
        dispose() {
            if (mainApiChangedEvent) eventSource?.removeListener?.(mainApiChangedEvent, handleMainApiChanged);
        },
    };
}
