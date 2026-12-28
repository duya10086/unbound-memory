import { createGitHubService, githubService } from '../core/github-service.js';

const GITHUB_API = 'https://api.github.com';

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
    const seen = new Set();
    const resources = value.resources.map((item, index) => {
        if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 个资源条目无效。`);
        const id = String(item.id ?? '').trim();
        const type = String(item.type ?? '').trim();
        const path = String(item.path ?? '').trim();
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)) throw new Error(`第 ${index + 1} 个资源 ID 无效。`);
        if (!['character', 'preset', 'script'].includes(type)) throw new Error(`资源 ${id} 的 type 必须是 character、preset 或 script。`);
        const expectedFolders = type === 'preset'
            ? ['official/presets/', 'user-modifications/presets/', 'presets/']
            : type === 'character'
                ? ['official/characters/', 'user-modifications/characters/', 'character-cards/']
                : ['scripts/'];
        if (!path || path.startsWith('/') || path.split('/').includes('..') || !expectedFolders.some(prefix => path.startsWith(prefix))) {
            throw new Error(`资源 ${id} 的文件路径无效或与资源类型不匹配。`);
        }
        if (seen.has(id)) throw new Error(`资源 ID 重复：${id}`);
        seen.add(id);
        return {
            id, type, name: String(item.name ?? id),
            description: String(item.description ?? ''),
            version: String(item.version ?? '1.0.0'),
            path, format: String(item.format ?? ''),
            baseVersion: item.baseVersion == null ? null : String(item.baseVersion),
            updatedAt: item.updatedAt == null ? null : String(item.updatedAt),
            sha256: item.sha256 == null ? null : String(item.sha256),
            tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
            preview: item.preview == null ? null : String(item.preview),
        };
    });
    return { schemaVersion: Number(value.schemaVersion ?? 1), resources };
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

const catalogCache = new Map();
const catalogInflight = new Map();
const DEFAULT_CATALOG_CACHE_TTL = 5 * 60 * 1000;

function responseHeader(response, name) {
    try { return response.headers?.get?.(name) ?? ''; } catch { return ''; }
}

function formatResetTime(epochSeconds) {
    const timestamp = Number(epochSeconds) * 1000;
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(timestamp));
}

export function githubResponseError(response, payload = {}) {
    const status = Number(response?.status ?? 0);
    const detail = String(payload?.message ?? payload?.error ?? '').trim();
    const remaining = responseHeader(response, 'x-ratelimit-remaining');
    const reset = responseHeader(response, 'x-ratelimit-reset');
    const retryAfter = responseHeader(response, 'retry-after');
    const isSecondaryLimit = /secondary rate limit|abuse detection|temporarily blocked/i.test(detail)
        || (status === 403 && Boolean(retryAfter));
    if (status === 429 || isSecondaryLimit || (status === 403 && remaining === '0')) {
        const waitSeconds = retryAfter && Number.isFinite(Number(retryAfter))
            ? Math.max(1, Number(retryAfter))
            : reset ? Math.max(1, Math.ceil(Number(reset) - Date.now() / 1000)) : 0;
        const resetAt = formatResetTime(reset);
        const waitText = waitSeconds
            ? '预计 ' + (waitSeconds >= 60 ? Math.ceil(waitSeconds / 60) + ' 分钟' : waitSeconds + ' 秒') + ' 后恢复。'
            : resetAt ? '预计于 ' + resetAt + ' 恢复。' : '请稍后再试。';
        const kind = isSecondaryLimit ? 'GitHub 次级限流' : 'GitHub API 主限流';
        return new Error(kind + '（HTTP ' + status + '）。' + waitText + (detail ? ' 返回信息：' + detail : ''));
    }
    if (status === 401) return new Error('GitHub 身份验证失败（HTTP 401）。请检查 Token 是否有效及是否已过期。' + (detail ? ' 返回信息：' + detail : ''));
    if (status === 403) return new Error('GitHub 拒绝访问（HTTP 403），这不是已确认的 API 限流。请检查仓库可见性、Token 权限或组织访问策略。' + (detail ? ' 返回信息：' + detail : ''));
    if (status === 404) return new Error('找不到 catalog.json 或仓库（HTTP 404）。请确认仓库地址、分支及资源清单路径。');
    return new Error('读取资源仓库失败：HTTP ' + status + (detail ? '。' + detail : ''));
}

export function clearLibraryCatalogCache(repository, branch = 'main') {
    if (!repository) {
        catalogCache.clear();
        return;
    }
    const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
    const prefix = repo.fullName + '@' + branch + ':';
    for (const key of catalogCache.keys()) if (key.startsWith(prefix)) catalogCache.delete(key);
}

export async function fetchLibraryCatalog(repository, {
    branch = 'main', fetchImpl, accessToken = '', service = githubService,
    cacheTtlMs = DEFAULT_CATALOG_CACHE_TTL, forceRefresh = false,
} = {}) {
    const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
    const cacheKey = repo.fullName + '@' + branch + ':' + (accessToken ? 'authenticated' : 'anonymous');
    const now = Date.now();
    if (!forceRefresh) {
        const cached = catalogCache.get(cacheKey);
        if (cached && cached.expiresAt > now) return cached.value;
        const pending = catalogInflight.get(cacheKey);
        if (pending) return pending;
    }
    const client = fetchImpl ? createGitHubService({ fetchImpl }) : service;
    const request = (async () => {
        // Public catalogs are static files: read them from raw.githubusercontent.com
        // to avoid consuming the unauthenticated GitHub REST API quota.
        const url = accessToken ? catalogUrl(repo, branch) : rawFileUrl(repo, 'catalog.json', branch);
        const response = await client.fetch(url, { accessToken });
        if (!response.ok) {
            let payload = {};
            if (accessToken) {
                try { payload = await response.json(); } catch {}
            }
            throw githubResponseError(response, payload);
        }
        let catalogData;
        if (accessToken) {
            const file = await response.json();
            if (file.type !== 'file' || typeof file.content !== 'string') throw new Error('GitHub 返回的 catalog.json 内容无效。');
            const binary = atob(file.content.replace(/\s/g, ''));
            const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
            catalogData = new TextDecoder().decode(bytes);
        } else {
            catalogData = await response.text();
        }
        const catalog = validateCatalog(JSON.parse(catalogData));
        const value = { repository: repo, catalog };
        if (cacheTtlMs > 0) catalogCache.set(cacheKey, { value, expiresAt: Date.now() + cacheTtlMs });
        return value;
    })();
    catalogInflight.set(cacheKey, request);
    try { return await request; }
    finally { if (catalogInflight.get(cacheKey) === request) catalogInflight.delete(cacheKey); }
}
export async function downloadLibraryResource(repository, resource, { branch = 'main', fetchImpl, accessToken = '', service = githubService } = {}) {
    if (!resource?.path || !['character', 'preset', 'script'].includes(resource.type)) throw new Error('资源描述无效。');
    const client = fetchImpl ? createGitHubService({ fetchImpl }) : service;
    if (accessToken) {
        const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
        const path = String(resource.path).split('/').map(encodeURIComponent).join('/');
        const url = `${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${path}?ref=${encodeURIComponent(branch)}`;
        const response = await client.fetch(url, { accessToken });
        if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
        const file = await response.json();
        if (file.type !== 'file') throw new Error('GitHub 返回的个人资源文件无效。');
        let encoded = file.content;
        if ((!encoded || file.encoding !== 'base64') && file.sha) {
            const blobResponse = await client.fetch(`${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/git/blobs/${encodeURIComponent(file.sha)}`, { accessToken });
            if (!blobResponse.ok) throw new Error(`读取个人资源 Blob 失败：HTTP ${blobResponse.status}`);
            const blob = await blobResponse.json();
            encoded = blob.content;
        }
        if (typeof encoded !== 'string') throw new Error('GitHub 未返回个人资源的 Base64 内容。');
        const binary = atob(encoded.replace(/\s/g, ''));
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    const response = await client.fetch(rawFileUrl(repository, resource.path, branch));
    if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
    return response;
}
