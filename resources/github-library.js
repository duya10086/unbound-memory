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
        if (!['character', 'preset'].includes(type)) throw new Error(`资源 ${id} 的 type 必须是 character 或 preset。`);
        const expectedFolders = type === 'preset'
            ? ['official/presets/', 'user-modifications/presets/', 'presets/']
            : ['official/characters/', 'user-modifications/characters/', 'character-cards/'];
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

export async function fetchLibraryCatalog(repository, { branch = 'main', fetchImpl = fetch, accessToken = '' } = {}) {
    const response = await fetchImpl(catalogUrl(repository, branch), {
        cache: 'no-store',
        headers: {
            Accept: 'application/vnd.github+json',
            ...(accessToken ? { Authorization: 'Bearer ' + accessToken, 'X-GitHub-Api-Version': '2022-11-28' } : {}),
        },
    });
    if (!response.ok) {
        if (response.status === 404) throw new Error('找不到 catalog.json；请确认资源仓库已创建并发布资源清单。');
        if (response.status === 403 || response.status === 429) throw new Error('GitHub API 请求次数受限，请稍后再试。');
        throw new Error(`读取资源仓库失败：HTTP ${response.status}`);
    }
    const file = await response.json();
    if (file.type !== 'file' || typeof file.content !== 'string') throw new Error('GitHub 返回的 catalog.json 内容无效。');
    const binary = atob(file.content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const catalog = JSON.parse(new TextDecoder().decode(bytes));
    return { repository: typeof repository === 'string' ? parseRepositoryInput(repository) : repository, catalog: validateCatalog(catalog) };
}

export async function downloadLibraryResource(repository, resource, { branch = 'main', fetchImpl = fetch, accessToken = '' } = {}) {
    if (!resource?.path || !['character', 'preset'].includes(resource.type)) throw new Error('资源描述无效。');
    if (accessToken) {
        const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
        const path = String(resource.path).split('/').map(encodeURIComponent).join('/');
        const url = `${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${path}?ref=${encodeURIComponent(branch)}`;
        const response = await fetchImpl(url, {
            cache: 'no-store',
            headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + accessToken, 'X-GitHub-Api-Version': '2022-11-28' },
        });
        if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
        const file = await response.json();
        if (file.type !== 'file') throw new Error('GitHub 返回的个人资源文件无效。');
        let encoded = file.content;
        if ((!encoded || file.encoding !== 'base64') && file.sha) {
            const blobResponse = await fetchImpl(`${GITHUB_API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/git/blobs/${encodeURIComponent(file.sha)}`, {
                cache: 'no-store',
                headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + accessToken, 'X-GitHub-Api-Version': '2022-11-28' },
            });
            if (!blobResponse.ok) throw new Error(`读取个人资源 Blob 失败：HTTP ${blobResponse.status}`);
            const blob = await blobResponse.json();
            encoded = blob.content;
        }
        if (typeof encoded !== 'string') throw new Error('GitHub 未返回个人资源的 Base64 内容。');
        const binary = atob(encoded.replace(/\s/g, ''));
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    const response = await fetchImpl(rawFileUrl(repository, resource.path, branch), { cache: 'no-store' });
    if (!response.ok) throw new Error(`下载资源失败：HTTP ${response.status}`);
    return response;
}
