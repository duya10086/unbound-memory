import { parseRepositoryInput, validateCatalog, MAX_CATALOG_BYTES } from './github-library.js';

function decodeContentsFile(file) {
    if (!file || file.type !== 'file' || typeof file.content !== 'string') {
        throw new Error('GitHub 返回的 catalog.json 内容无效。');
    }
    if ((Number.isFinite(file.size) && file.size > MAX_CATALOG_BYTES)
        || file.content.length > Math.ceil(MAX_CATALOG_BYTES * 4 / 3) + 16_384) {
        throw new Error('个人资源清单超过 5 MB 上限。');
    }
    const binary = atob(file.content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Register an already-uploaded personal resource without overwriting a concurrent catalog update.
 * The caller owns the uploaded file; on failure its path is included for manual recovery.
 */
export async function registerPersonalResource(repository, resource, {
    branch = 'main',
    accessToken = '',
    request,
    maxAttempts = 3,
} = {}) {
    if (typeof request !== 'function') throw new TypeError('A GitHub request function is required.');
    if (!resource || !resource.id || !resource.path) throw new Error('待登记资源信息无效。');
    const repo = typeof repository === 'string' ? parseRepositoryInput(repository) : repository;
    const apiRoot = 'https://api.github.com/repos/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name);
    const catalogUrl = apiRoot + '/contents/catalog.json?ref=' + encodeURIComponent(branch);
    let lastError = null;

    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt += 1) {
        try {
            const catalogFile = await request(catalogUrl, 'GET', null, accessToken);
            const catalog = decodeContentsFile(catalogFile);
            const checked = validateCatalog(catalog);
            const existing = checked.resources.find(item => item.id === resource.id);
            if (existing) {
                if (existing.path === resource.path && existing.sha256 === resource.sha256) {
                    return { catalog, attempts: attempt + 1, confirmedAfterError: attempt > 0 };
                }
                throw new Error('资源 ID 已存在且文件信息不同，未重复登记：' + resource.id + '；已上传文件路径：' + resource.path);
            }
            catalog.resources.push(resource);
            catalog.updatedAt = new Date().toISOString();
            await request(apiRoot + '/contents/catalog.json', 'PUT', {
                message: 'Register personal resource: ' + resource.name + ' v' + resource.version,
                content: btoa(unescape(encodeURIComponent(JSON.stringify(catalog, null, 2) + '\n'))),
                sha: catalogFile.sha,
                branch,
            }, accessToken);
            return { catalog, attempts: attempt + 1 };
        } catch (error) {
            lastError = error;
            if (String(error?.message ?? error).startsWith('资源 ID 已存在')) throw error;
            // Re-read on the next pass; this handles both SHA conflicts and transient reads.
        }
    }

    // A timed-out PUT may have reached GitHub. Confirm before reporting failure.
    try {
        const latestFile = await request(catalogUrl, 'GET', null, accessToken);
        const latest = decodeContentsFile(latestFile);
        const checked = validateCatalog(latest);
        const existing = checked.resources.find(item => item.id === resource.id);
        if (existing && existing.path === resource.path && existing.sha256 === resource.sha256) {
            return { catalog: latest, attempts: maxAttempts, confirmedAfterError: true };
        }
        if (existing) lastError = new Error('远端存在同 ID 但文件信息不同的资源，未将其误判为本次上传成功。');
    } catch (confirmationError) {
        lastError = confirmationError;
    }
    const failure = new Error(
        '清单登记未能确认。上传文件暂时保留，尚未确认是否已登记；请勿重复上传。资源 ID：' +
        resource.id + '；文件路径：' + resource.path + '。刷新个人库清单后再检查。' +
        (lastError?.message ? ' 详情：' + lastError.message : '')
    );
    failure.resourceId = resource.id;
    failure.resourcePath = resource.path;
    throw failure;
}
