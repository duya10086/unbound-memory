/**
 * Single GitHub transport owned by Unbound Terminal.
 * Tokens are accepted per request and are never retained or persisted.
 */
const GITHUB_API_VERSION = '2022-11-28';
const ALLOWED_HOSTS = new Set(['api.github.com', 'raw.githubusercontent.com']);

export function createGitHubService({ fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');

    async function fetch(url, options = {}) {
        const parsed = new URL(String(url));
        if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
            throw new Error('GitHub transport only permits HTTPS requests to approved GitHub hosts.');
        }
        const { accessToken = '', headers: suppliedHeaders = {}, ...requestOptions } = options;
        const headers = {
            Accept: parsed.hostname === 'api.github.com' ? 'application/vnd.github+json' : '*/*',
            ...(parsed.hostname === 'api.github.com' ? { 'X-GitHub-Api-Version': GITHUB_API_VERSION } : {}),
            ...suppliedHeaders,
        };
        if (parsed.hostname === 'api.github.com') {
            if (accessToken) headers.Authorization = 'Bearer ' + String(accessToken);
        } else {
            // Never forward caller-supplied credentials to raw content hosts.
            delete headers.Authorization;
            delete headers.authorization;
        }
        let body = requestOptions.body;
        const isBinaryBody = (typeof Blob !== 'undefined' && body instanceof Blob) || (typeof FormData !== 'undefined' && body instanceof FormData);
        if (body != null && typeof body !== 'string' && !isBinaryBody) {
            body = JSON.stringify(body);
            headers['Content-Type'] ??= 'application/json';
        }
        return fetchImpl(parsed.toString(), {
            ...requestOptions,
            ...(body == null ? {} : { body }),
            headers,
            cache: requestOptions.cache ?? 'no-store',
        });
    }

    async function json(url, options = {}) {
        const response = await fetch(url, options);
        if (!response.ok) {
            let detail = '';
            try {
                const payload = await response.json();
                detail = String(payload?.message ?? payload?.error ?? '');
            } catch {
                try { detail = await response.text(); } catch {}
            }
            throw new Error('GitHub API HTTP ' + response.status + (detail ? '：' + detail : ''));
        }
        if (response.status === 204) return null;
        return response.json();
    }

    function archiveUrl(repository, branch = 'main') {
        const value = String(repository ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/$/, '');
        const match = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
        if (!match) throw new Error('GitHub 仓库地址无效。');
        return 'https://api.github.com/repos/' + encodeURIComponent(match[1]) + '/' + encodeURIComponent(match[2]) + '/zipball/' + encodeURIComponent(String(branch));
    }

    return Object.freeze({ fetch, json, archiveUrl });
}

export const githubService = createGitHubService();
