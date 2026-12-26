import { fetchLibraryCatalog, downloadLibraryResource, validateCatalog, parseRepositoryInput } from '../resources/github-library.js';
import { registerPlatformAdapter, getPlatformAdapter } from '../adapters/registry.js';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';
import { githubService } from '../core/github-service.js';


const DEFAULT_REPOSITORY = 'https://github.com/duya10086/u-assets-7f3c2';
const DEFAULT_UPLOAD_REPOSITORY = 'https://github.com/duya10086/unbound-uploads';
const DEFAULT_BRANCH = 'main';

export function isValidResourceVersion(value) {
    return /^[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(String(value ?? ''));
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

export function mountLibraryCenter(container, { repository = DEFAULT_REPOSITORY, uploadsRepository = DEFAULT_UPLOAD_REPOSITORY, branch = DEFAULT_BRANCH } = {}) {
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
    for (const [value, label] of [['all', '全部类型'], ['preset', '预设'], ['character', '角色卡'], ['script', '插件脚本']]) {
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
    for (const [value, label] of [['preset', '酒馆预设'], ['character', '酒馆角色卡'], ['script', '本地脚本文件']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = label; uploadType.append(option);
    }
    const uploadSource = document.createElement('select');
    uploadSource.setAttribute('aria-label', '选择酒馆资源');
    const refreshSources = element('button', 'ubt-resource-source-refresh', '刷新酒馆列表');
    refreshSources.type = 'button';
    const uploadName = document.createElement('input');
    uploadName.placeholder = '资源名称（自动读取）';
    uploadName.readOnly = true;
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
    const uploadNote = element('p', 'ubt-library-footnote', '预设和角色卡直接从当前酒馆列表选择，名称和文件内容自动读取；脚本从本地选择 JS、MJS、CSS 或 JSON 文件，名称自动取文件名。请使用仅授予 unbound-uploads 仓库 Contents: Read and write 的 Fine-grained PAT；令牌只保存在当前页面内存，关闭页面后需重新输入。脚本只作为普通文件存储和下载，不会自动执行。正式资源库只读，草稿库不会出现在资源列表中。');
    uploadFields.append(token, uploadType, uploadSource, refreshSources, uploadName, uploadDescription, uploadVersion, uploadFile, uploadButton, uploadNote);
    upload.append(uploadSummary, uploadFields);

    const footer = element('p', 'ubt-library-footnote', '正式资源从 u-assets-7f3c2 读取；个人资源从 unbound-uploads 读取和上传。两者完全分离，上传不会修改正式资源清单。插件脚本只提供文件下载，不会被资源中心自动执行。');
    container.append(header, toolbar, status, list, upload, footer);

    let resources = [];
    let loading = false;
    let sourceOptions = [];

    async function refreshUploadSources() {
        const type = uploadType.value;
        const isScript = type === 'script';
        uploadSource.hidden = isScript;
        refreshSources.hidden = isScript;
        uploadFile.hidden = !isScript;
        uploadSource.replaceChildren();
        sourceOptions = [];
        if (isScript) {
            uploadName.value = uploadFile.files?.[0]?.name?.replace(/\\.[^.]+$/, '') ?? '';
            return;
        }
        const placeholder = element('option', '', '正在读取酒馆列表……');
        placeholder.value = '';
        uploadSource.append(placeholder);
        try {
            const adapter = getPlatformAdapter('sillytavern-1.19.1');
            sourceOptions = await adapter.listUploadSources(type);
            uploadSource.replaceChildren();
            const first = element('option', '', sourceOptions.length ? '请选择要上传的项目' : '酒馆中没有可用项目');
            first.value = '';
            uploadSource.append(first);
            for (const source of sourceOptions) {
                const option = element('option', '', source.name);
                option.value = source.id;
                uploadSource.append(option);
            }
            uploadName.value = '';
            if (!sourceOptions.length) status.textContent = type === 'preset'
                ? '没有读取到当前 API 的预设；请确认酒馆预设管理器已加载。'
                : '没有读取到角色卡列表；请确认酒馆角色列表已加载。';
        } catch (error) {
            uploadSource.replaceChildren();
            const option = element('option', '', '读取失败：' + error.message);
            option.value = '';
            uploadSource.append(option);
            status.textContent = '读取酒馆资源失败：' + error.message;
        }
    }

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
            const kind = element('span', 'ubt-resource-kind', resource.type === 'preset' ? '预设' : resource.type === 'character' ? '角色卡' : '插件脚本');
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
                    const blob = await response.blob();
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
                try {
                    const sourceRepository = resource._repository || repository;
                    const sourceBranch = resource._branch || branch;
                    const sourceToken = resource._source === 'personal' ? token.value.trim() : '';
                    const response = await downloadLibraryResource(sourceRepository, resource, { branch: sourceBranch, accessToken: sourceToken });
                    const blob = await response.blob();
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
                    if (resource.type === 'character') {
                        const result = await adapter.importCharacter(file);
                        status.textContent = '已导入酒馆角色卡：' + result.fileName;
                    } else {
                        const result = await adapter.importPreset(file, { name: resource.name });
                        status.textContent = '已导入酒馆预设：' + result.name + '（' + result.apiId + '，未切换当前预设）';
                    }
                } catch (error) {
                    status.textContent = '导入失败：' + error.message;
                } finally {
                    importButton.disabled = false;
                    importButton.textContent = previous;
                }
            });
            actions.append(download, importButton);
            card.append(top, description, meta, actions);
            list.append(card);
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
        } catch (error) {
            resources = [];
            list.replaceChildren();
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
        const type = uploadType.value;
        const version = uploadVersion.value.trim();
        if (!accessToken) throw new Error('请先填写 GitHub Fine-grained Token。');
        const adapter = getPlatformAdapter('sillytavern-1.19.1');
        let file;
        let name;
        if (type === 'script') {
            file = uploadFile.files?.[0];
            name = file?.name?.replace(/\\.[^.]+$/, '') ?? '';
            if (!file) throw new Error('请选择要上传的脚本文件。');
        } else {
            const sourceId = uploadSource.value;
            if (!sourceId) throw new Error('请先从酒馆列表中选择一个项目。');
            const selected = sourceOptions.find(item => item.id === sourceId);
            if (!selected) throw new Error('所选项目已不在当前列表中，请刷新酒馆列表。');
            name = selected.name;
            file = await adapter.exportUploadSource(type, sourceId);
        }
        uploadName.value = name;
        if (!file || !name) throw new Error('无法读取所选资源文件。');
        if (!isValidResourceVersion(version)) throw new Error('版本号请使用 x.y.z 或 x.y.z-beta 格式。');
        if (file.size > 20 * 1024 * 1024) throw new Error('单文件暂限 20 MB。');
        const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
        if (!['png', 'json', 'js', 'mjs', 'css'].includes(extension)) throw new Error('目前只接受 PNG、JSON、JS、MJS 或 CSS 文件。');
        if (type === 'preset' && extension !== 'json') throw new Error('预设请上传 JSON 文件。');
        if (type === 'character' && !['json', 'png'].includes(extension)) throw new Error('角色卡请上传 JSON 或 PNG 文件。');
        if (type === 'script' && !['js', 'mjs', 'css', 'json'].includes(extension)) throw new Error('插件脚本请上传 JS、MJS、CSS 或 JSON 文件。');

        const bytes = new Uint8Array(await file.arrayBuffer());
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'resource';
        const id = slug + '-' + Date.now().toString(36);
        const path = (type === 'preset' ? 'presets' : type === 'character' ? 'character-cards' : 'scripts') + '/' + id + '-v' + version + '.' + extension;
        const apiRoot = repositoryApiRoot(uploadsRepository);
        const encoded = bytesToBase64(bytes);

        await githubRequest(apiRoot + '/contents/' + path.split('/').map(encodeURIComponent).join('/'), 'PUT', {
            message: 'Upload personal ' + type + ': ' + name + ' v' + version,
            content: encoded,
            branch,
        }, accessToken);

        const catalogFile = await githubRequest(apiRoot + '/contents/catalog.json?ref=' + encodeURIComponent(branch), 'GET', null, accessToken);
        const catalogText = new TextDecoder().decode(Uint8Array.from(atob(catalogFile.content.replace(/\s/g, '')), char => char.charCodeAt(0)));
        const catalog = JSON.parse(catalogText);
        const checked = validateCatalog(catalog);
        if (checked.resources.some(item => item.id === id)) throw new Error('资源 ID 冲突；文件已上传但尚未登记，请刷新后重试。');
        catalog.resources.push({
            id, type, name, description: uploadDescription.value.trim(),
            version, path, format: extension,
            baseVersion: null, updatedAt: new Date().toISOString(), sha256,
        });
        catalog.updatedAt = new Date().toISOString();
        await githubRequest(apiRoot + '/contents/catalog.json', 'PUT', {
            message: 'Register personal resource: ' + name + ' v' + version,
            content: bytesToBase64(new TextEncoder().encode(JSON.stringify(catalog, null, 2) + '\n')),
            sha: catalogFile.sha,
            branch,
        }, accessToken);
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

    refresh.addEventListener('click', load);
    refreshSources.addEventListener('click', refreshUploadSources);
    uploadType.addEventListener('change', refreshUploadSources);
    uploadSource.addEventListener('change', () => {
        const selected = sourceOptions.find(item => item.id === uploadSource.value);
        uploadName.value = selected?.name ?? '';
    });
    uploadFile.addEventListener('change', () => {
        if (uploadType.value === 'script') uploadName.value = uploadFile.files?.[0]?.name?.replace(/\\.[^.]+$/, '') ?? '';
    });
    search.addEventListener('input', render);
    typeFilter.addEventListener('change', render);
    void refreshUploadSources();
    void load();

    return { refresh: load };
}
