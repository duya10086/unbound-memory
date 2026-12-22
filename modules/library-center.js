import { fetchLibraryCatalog, downloadLibraryResource, validateCatalog, parseRepositoryInput } from '../resources/github-library.js';
import { registerPlatformAdapter, getPlatformAdapter } from '../adapters/registry.js';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';
import { validateResourceUploadFile } from '../resources/upload-validation.js';


const DEFAULT_REPOSITORY = 'https://github.com/duya10086/u-assets-7f3c2';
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
    return String(resource.path).startsWith('official/') ? '正式资源' : '个人修改';
}

function safeFilename(resource) {
    const leaf = String(resource.path).split('/').pop() || resource.id;
    return leaf.replace(/[\\\\/:*?"<>|]/g, '_');
}

export function mountLibraryCenter(container, { repository = DEFAULT_REPOSITORY, branch = DEFAULT_BRANCH } = {}) {
    if (!container) throw new Error('资源中心容器不存在。');
    if (!getPlatformAdapter('sillytavern-1.19.1')) registerPlatformAdapter(createSillyTavernAdapter());
    container.replaceChildren();

    const header = element('div', 'ubt-library-header');
    const heading = element('div', 'ubt-library-heading');
    heading.append(element('h3', '', 'GitHub 资源中心'));
    heading.append(element('p', 'ubt-library-subtitle', '公开资源库 · 正式资源与个人修改版分开管理'));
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
    for (const [value, label] of [['all', '全部类型'], ['preset', '预设'], ['character', '角色卡']]) {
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
    const uploadSummary = element('summary', '', '上传个人修改版');
    const uploadFields = element('div', 'ubt-library-upload-fields');
    const token = document.createElement('input');
    token.type = 'password';
    token.autocomplete = 'off';
    token.placeholder = 'GitHub Fine-grained Token（仅本次页面会话使用）';
    token.setAttribute('aria-label', 'GitHub 上传令牌');
    const uploadType = document.createElement('select');
    uploadType.setAttribute('aria-label', '上传资源类型');
    for (const [value, label] of [['preset', '预设'], ['character', '角色卡']]) {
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
    uploadFile.accept = '.json,.png,application/json,image/png';
    const uploadButton = element('button', 'ubt-resource-upload-button', '上传到个人修改区');
    uploadButton.type = 'button';
    const uploadNote = element('p', 'ubt-library-footnote', '需要仅授予此资源仓库 Contents: Read and write 的 Fine-grained PAT。令牌不会写入插件设置或浏览器存储；关闭页面后需重新输入。正式资源目录不可通过此入口写入。');
    uploadFields.append(token, uploadType, uploadName, uploadDescription, uploadVersion, uploadFile, uploadButton, uploadNote);
    upload.append(uploadSummary, uploadFields);

    const footer = element('p', 'ubt-library-footnote', '资源下载为本地文件；上传只写入 user-modifications/，不会覆盖 official/。当前版本不会自动覆盖酒馆中的现有预设或角色卡。');
    container.append(header, toolbar, status, list, upload, footer);

    let resources = [];
    let loading = false;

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
            const kind = element('span', 'ubt-resource-kind', resource.type === 'preset' ? '预设' : '角色卡');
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
                    const response = await downloadLibraryResource(repository, resource, { branch });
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
            importButton.addEventListener('click', async () => {
                importButton.disabled = true;
                const previous = importButton.textContent;
                importButton.textContent = '导入中…';
                try {
                    const response = await downloadLibraryResource(repository, resource, { branch });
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
            resources = result.catalog.resources;
            status.textContent = '已连接 ' + result.repository.fullName + ' · ' + resources.length + ' 项资源';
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
        const response = await fetch(url, {
            method,
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: 'Bearer ' + accessToken,
                'X-GitHub-Api-Version': '2022-11-28',
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) {
            let detail = '';
            try { detail = (await response.json()).message || ''; } catch {}
            throw new Error('GitHub API HTTP ' + response.status + (detail ? '：' + detail : ''));
        }
        return response.status === 204 ? null : response.json();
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
        if (!isValidResourceVersion(version)) throw new Error('版本号请使用 x.y.z 或 x.y.z-beta 格式。');

        const { bytes, extension } = await validateResourceUploadFile(file, type);
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'resource';
        const id = slug + '-' + Date.now().toString(36);
        const directory = type === 'preset' ? 'presets' : 'characters';
        const path = 'user-modifications/' + directory + '/' + id + '-v' + version + '.' + extension;
        const apiRoot = repositoryApiRoot(repository);
        const encoded = bytesToBase64(bytes);
        const encodedPath = path.split('/').map(encodeURIComponent).join('/');
        const fileUrl = apiRoot + '/contents/' + encodedPath;
        const catalogUrl = apiRoot + '/contents/catalog.json?ref=' + encodeURIComponent(branch);

        // Validate the current catalog and reserve the ID before uploading a file.
        // This avoids leaving an orphaned file when the catalog is already invalid.
        const catalogFile = await githubRequest(catalogUrl, 'GET', null, accessToken);
        if (catalogFile?.type !== 'file' || typeof catalogFile.content !== 'string' || !catalogFile.sha) {
            throw new Error('GitHub 返回的 catalog.json 缺少有效内容或版本 SHA。');
        }
        const catalogText = new TextDecoder().decode(
            Uint8Array.from(atob(catalogFile.content.replace(/\\s/g, '')), char => char.charCodeAt(0)),
        );
        const catalog = JSON.parse(catalogText);
        const checked = validateCatalog(catalog);
        if (checked.resources.some(item => item.id === id)) throw new Error('资源 ID 冲突；尚未上传文件，请刷新后重试。');

        catalog.resources.push({
            id, type, name, description: uploadDescription.value.trim(),
            version, path, format: extension,
            baseVersion: null, updatedAt: new Date().toISOString(), sha256,
        });
        catalog.updatedAt = new Date().toISOString();

        const uploaded = await githubRequest(fileUrl, 'PUT', {
            message: 'Upload personal ' + type + ': ' + name + ' v' + version,
            content: encoded,
            branch,
        }, accessToken);

        try {
            await githubRequest(apiRoot + '/contents/catalog.json', 'PUT', {
                message: 'Register personal resource: ' + name + ' v' + version,
                content: bytesToBase64(new TextEncoder().encode(JSON.stringify(catalog, null, 2) + '\\n')),
                sha: catalogFile.sha,
                branch,
            }, accessToken);
        } catch (catalogError) {
            // A network error can happen after GitHub has committed the catalog.
            // Re-read before attempting rollback so we never delete a file that
            // an already-committed catalog entry now references.
            let latestCatalog;
            try {
                const latestFile = await githubRequest(catalogUrl, 'GET', null, accessToken);
                if (latestFile?.type !== 'file' || typeof latestFile.content !== 'string') {
                    throw new Error('最新 catalog.json 内容无效');
                }
                const latestText = new TextDecoder().decode(
                    Uint8Array.from(atob(latestFile.content.replace(/\\s/g, '')), char => char.charCodeAt(0)),
                );
                latestCatalog = validateCatalog(JSON.parse(latestText));
            } catch (verificationError) {
                throw new Error(
                    '资源文件已上传，但无法确认清单提交结果。请先刷新资源清单并检查仓库文件，再决定是否重试；为避免破坏已提交的清单，未自动删除文件。'
                    + ' 原始错误：' + catalogError.message + '；核对错误：' + verificationError.message,
                );
            }

            if (!latestCatalog.resources.some(item => item.id === id)) {
                try {
                    if (!uploaded?.content?.sha) throw new Error('GitHub 未返回上传文件 SHA');
                    await githubRequest(fileUrl, 'DELETE', {
                        message: 'Rollback unregistered personal resource: ' + name,
                        sha: uploaded.content.sha,
                        branch,
                    }, accessToken);
                } catch (rollbackError) {
                    throw new Error(
                        '资源清单登记失败，且无法自动清理未登记文件：' + path
                        + '。请检查仓库后手动删除或重新登记。原始错误：'
                        + catalogError.message + '；清理错误：' + rollbackError.message,
                    );
                }
                throw new Error('资源清单登记失败，已自动回滚未登记文件。原始错误：' + catalogError.message);
            }
        }

        uploadFile.value = '';
        status.textContent = '上传完成：' + name + ' 已登记在个人修改区。';
        try { await load(); }
        catch (error) { status.textContent += ' 但刷新列表失败：' + error.message; }
    }

    uploadButton.addEventListener('click', async () => {
        uploadButton.disabled = true;
        uploadButton.textContent = '上传中…';
        try { await uploadPersonalResource(); }
        catch (error) { status.textContent = '上传失败：' + error.message; }
        finally { uploadButton.disabled = false; uploadButton.textContent = '上传到个人修改区'; }
    });

    refresh.addEventListener('click', load);
    search.addEventListener('input', render);
    typeFilter.addEventListener('change', render);
    void load();

    return { refresh: load };
}
