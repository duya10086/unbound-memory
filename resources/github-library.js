import { createGitHubService, githubService } from '../core/github-service.js';

import { compareVersions } from '../core/semver.js';
import { MAX_RESOURCE_DOWNLOAD_BYTES } from './download-limits.js';

const GITHUB_API = 'https://api.github.com';
export const MAX_CATALOG_BYTES = 5 * 1024 * 1024;

export function parseRepositoryInput(input) {
    const value = String(input ?? '').trim().replace(/\.git$/i, '').replace(/\/$/, '');
    const match = value.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (!match) throw new Error('仓库地址应为 owner/repository 或 https://github.com/owner/repository');
    return { owner: match[1], name: match[2], fullName: `${match[1]}/${match[2]}` };
}

export function validateCatalog(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.resources)) {
        throw new Error('资源清单格式无效：catalog.json 必须包含 resources 数组。');
    }
    if (value.resources.length > 10_000) throw new Error('资源清单条目超过 10,000 项上限。');
    const schemaVersion = Number(value.schemaVersion ?? 1);
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
        throw new Error('资源清单 schemaVersion 必须是正整数。');
    }
    const seen = new Set();
    const resources = value.resources.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`第 ${index + 1} 个资源条目无效。`);
        const id = String(item.id ?? '').trim();
        const type = String(item.type ?? '').trim();
        const path = String(item.path ?? '').trim();
        const name = String(item.name ?? id).trim();
        const description = String(item.description ?? '');
        const sha256 = item.sha256 == null ? null : String(item.sha256).trim();
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)) throw new Error(`第 ${index + 1} 个资源 ID 无效。`);
        if (!['character', 'preset', 'script', 'worldbook'].includes(type)) throw new Error(`资源 ${id} 的 type 必须是 character、preset、worldbook 或 script。`);
        const version = String(item.version ?? '1.0.0');
        const format = String(item.format ?? '');
        const baseVersion = item.baseVersion == null ? null : String(item.baseVersion);
        const updatedAt = item.updatedAt == null ? null : String(item.updatedAt);
        const preview = item.preview == null ? null : String(item.preview);
        if (!name || name.length > 160 || description.length > 2000
            || version.length > 80 || compareVersions(version, version) !== 0 || format.length > 32
            || (baseVersion != null && baseVersion.length > 80)
            || (updatedAt != null && updatedAt.length > 80)
            || (preview != null && preview.length > 4000)) {
            throw new Error(`资源 ${id} 的名称、描述或元数据长度无效。`);
        }
        const expectedFolders = type === 'preset'
            ? ['official/presets/', 'user-modifications/presets/', 'presets/']
            : type === 'character'
                ? ['official/characters/', 'user-modifications/characters/', 'character-cards/']
                : type === 'worldbook'
                    ? ['official/worldbooks/', 'user-modifications/worldbooks/', 'worldbooks/']
                    : ['scripts/'];
        const pathParts = path.split('/');
        if (!path || path.length > 500 || path.includes('\\') || /[\u0000-\u001f]/.test(path)
            || path.startsWith('/') || pathParts.some(part => !part || part === '.' || part === '..')
            || !expectedFolders.some(prefix => path.startsWith(prefix))) {
            throw new Error(`资源 ${id} 的文件路径无效或与资源类型不匹配。`);
        }
        if (sha256 !== null && !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error(`资源 ${id} 的 SHA-256 格式无效。`);
        if (seen.has(id)) throw new Error(`资源 ID 重复：${id}`);
        seen.add(id);
        const tags = Array.isArray(item.tags) ? item.tags.map(String) : [];
        if (tags.length > 40 || tags.some(tag => tag.length > 80)) throw new Error(`资源 ${id} 的标签数量或长度超出限制。`);
        return {
            id, type, name,
            description,
            version,
            path, format,
            baseVersion,
            updatedAt,
            sha256,
            tags,
            preview,
        };
    });
    return { schemaVersion, resources };
}

export function catalogUrl(repository, branch = 'main') {
    const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
    return `${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/catalog.json?ref=${encodeURIComponent(branch)}`;
}

export function rawFileUrl(repository, path, branch = 'main') {
    const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
    const safePath = String(path ?? '').split('/').map(encodeURIComponent).join('/');
    return `https://raw.githubusercontent.com/${repo.owner}/${repo.name}/${encodeURIComponent(branch)}/${safePath}`;
}

export async function fetchLibraryCatalog(repository, { branch = 'main', fetchImpl, accessToken = '', service = githubService } = {}) {
    const client = fetchImpl ? createGitHubService({ fetchImpl }) : service;
    const response = await client.fetch(catalogUrl(repository, branch), { accessToken });
    if (!response.ok) {
        if (response.status === 404) throw new Error('找不到 catalog.json；请确认资源仓库已创建并发布资源清单。');
        if (response.status === 403 || response.status === 429) throw new Error('GitHub API 请求次数受限，请稍后再试。');
        throw new Error(`读取资源仓库失败：HTTP ${response.status}`);
    }
    const file = await response.json();
    if (file.type !== 'file' || typeof file.content !== 'string') throw new Error('GitHub 返回的 catalog.json 内容无效。');
    if ((Number.isFinite(file.size) && file.size > MAX_CATALOG_BYTES)
        || file.content.length > Math.ceil(MAX_CATALOG_BYTES * 4 / 3) + 16_384) {
        throw new Error('资源清单超过 5 MB 上限。');
    }
    const binary = atob(file.content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const catalog = JSON.parse(new TextDecoder().decode(bytes));
    return { repository: typeof repository === 'string' ? parseRepositoryInput(repository) : repository, catalog: validateCatalog(catalog) };
}

export async function downloadLibraryResource(repository, resource, { branch = 'main', fetchImpl, accessToken = '', service = githubService } = {}) {
    if (!resource?.path || !['character', 'preset', 'script', 'worldbook'].includes(resource.type)) throw new Error('资源描述无效。');
    const client = fetchImpl ? createGitHubService({ fetchImpl }) : service;
    if (accessToken) {
        const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
        const path = String(resource.path).split('/').map(encodeURIComponent).join('/');
        const url = `${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${path}?ref=${encodeURIComponent(branch)}`;
        const response = await client.fetch(url, { accessToken });
        if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
        const file = await response.json();
        if (file.type !== 'file') throw new Error('GitHub 返回的个人资源文件无效。');
        if (Number.isFinite(file.size) && file.size > MAX_RESOURCE_DOWNLOAD_BYTES) {
            throw new Error('资源文件超过 20 MB 下载上限。');
        }
        let encoded = file.content;
        if ((!encoded || file.encoding !== 'base64') && file.sha) {
            const blobUrl = GITHUB_API + '/repos/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name)
                + '/git/blobs/' + encodeURIComponent(file.sha);
            const blobResponse = await client.fetch(blobUrl, { accessToken });
            if (!blobResponse.ok) throw new Error('读取个人资源 Blob 失败：HTTP ' + blobResponse.status);
            const blob = await blobResponse.json();
            if (Number.isFinite(blob.size) && blob.size > MAX_RESOURCE_DOWNLOAD_BYTES) {
                throw new Error('资源文件超过 20 MB 下载上限。');
            }
            encoded = blob.content;
        }
        if (typeof encoded !== 'string') throw new Error('GitHub 未返回个人资源的 Base64 内容。');
        if (encoded.length > Math.ceil(MAX_RESOURCE_DOWNLOAD_BYTES * 4 / 3) + 16_384) {
            throw new Error('资源文件超过 20 MB 下载上限。');
        }
        const binary = atob(encoded.replace(/\\s/g, ''));
        if (binary.length > MAX_RESOURCE_DOWNLOAD_BYTES) {
            throw new Error('资源文件超过 20 MB 下载上限。');
        }
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    const response = await client.fetch(rawFileUrl(repository, resource.path, branch));
    if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
    return response;
}
