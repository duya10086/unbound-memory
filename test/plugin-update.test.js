import test from 'node:test';
import assert from 'node:assert/strict';
import { createSillyTavernAdapter } from '../adapters/sillytavern-1.19.1.js';

function response(payload, { ok = true, status = 200 } = {}) {
    return {
        ok, status,
        json: async () => payload,
        text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
    };
}

function runtime() {
    return { getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf' }) };
}

function installed(overrides = {}) {
    return {
        currentBranchName: 'main',
        currentCommitHash: '0123456789abcdef0123456789abcdef01234567',
        isUpToDate: false,
        remoteUrl: 'https://github.com/owner/repo.git',
        ...overrides,
    };
}

test('SillyTavern updater preflights official remote and branch before git pull', async () => {
    const requests = [];
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return url.endsWith('/version')
                ? response(installed())
                : response({ shortCommitHash: 'abc1234', isUpToDate: false, remoteUrl: 'git@github.com:owner/repo.git' });
        },
    });
    const result = await adapter.updateExtension('unbound-memory', {
        global: false,
        expectedRemoteUrl: 'https://github.com/owner/repo',
        expectedBranch: 'main',
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, '/api/extensions/version');
    assert.equal(requests[1].url, '/api/extensions/update');
    for (const request of requests) {
        assert.equal(request.options.method, 'POST');
        assert.equal(request.options.headers['X-CSRF-Token'], 'csrf');
        assert.deepEqual(JSON.parse(request.options.body), { extensionName: 'unbound-memory', global: false });
        assert.equal(request.options.cache, 'no-cache');
    }
    assert.equal(result.shortCommitHash, 'abc1234');
    assert.equal(result.isUpToDate, false);
    assert.equal(result.branch, 'main');
});

test('SillyTavern updater rejects unsafe extension names before making a request', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    await assert.rejects(adapter.updateExtension('../outside'), /扩展名称无效/);
});

test('SillyTavern updater rejects a mismatched remote before git pull', async () => {
    let updateRequested = false;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async url => {
            if (url.endsWith('/version')) return response(installed({ remoteUrl: 'https://github.com/someone/else.git' }));
            updateRequested = true;
            return response({ shortCommitHash: 'abc1234', remoteUrl: 'https://github.com/owner/repo' });
        },
    });
    await assert.rejects(adapter.updateExtension('unbound-memory', {
        expectedRemoteUrl: 'https://github.com/owner/repo',
    }), /远程仓库与官方仓库不一致/);
    assert.equal(updateRequested, false);
});

test('SillyTavern updater rejects a non-main branch before git pull', async () => {
    let updateRequested = false;
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async url => {
            if (url.endsWith('/version')) return response(installed({ currentBranchName: 'dev' }));
            updateRequested = true;
            return response({ shortCommitHash: 'abc1234' });
        },
    });
    await assert.rejects(adapter.updateExtension('unbound-memory', {
        expectedRemoteUrl: 'https://github.com/owner/repo',
        expectedBranch: 'main',
    }), /不是预期的 main/);
    assert.equal(updateRequested, false);
});

test('SillyTavern updater rejects a non-Git extension directory', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async () => response({ currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' }),
    });
    await assert.rejects(adapter.updateExtension('unbound-memory'), /不是可更新的 Git 仓库/);
});

test('SillyTavern updater rejects malformed commit hashes', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async url => url.endsWith('/version')
            ? response(installed())
            : response({ shortCommitHash: '../bad', remoteUrl: 'https://github.com/owner/repo' }),
    });
    await assert.rejects(adapter.updateExtension('unbound-memory'), /有效的插件提交版本/);
});

test('SillyTavern updater reports server-side Git failures for ZIP fallback', async () => {
    const adapter = createSillyTavernAdapter({
        getRuntime: async () => runtime(),
        fetchImpl: async url => url.endsWith('/version')
            ? response(installed())
            : response('git pull timed out', { ok: false, status: 500 }),
    });
    await assert.rejects(adapter.updateExtension('unbound-memory'), /git pull timed out/);
});


test('SillyTavern updater rejects credentialed, nonstandard-port, and decorated GitHub remotes', async () => {
    for (const remoteUrl of [
        'https://github.com:444/owner/repo.git',
        'https://user@github.com/owner/repo.git',
        'https://github.com/owner/repo.git?redirect=elsewhere',
        'https://github.com/owner/repo.git#fragment',
    ]) {
        let updateRequested = false;
        const adapter = createSillyTavernAdapter({
            getRuntime: async () => runtime(),
            fetchImpl: async url => {
                if (url.endsWith('/version')) return response(installed({ remoteUrl }));
                updateRequested = true;
                return response({ shortCommitHash: 'abc1234', remoteUrl: 'https://github.com/owner/repo' });
            },
        });
        await assert.rejects(adapter.updateExtension('unbound-memory', {
            expectedRemoteUrl: 'https://github.com/owner/repo',
        }), /远程仓库与官方仓库不一致/);
        assert.equal(updateRequested, false, remoteUrl);
    }
});
