import test from 'node:test';
import assert from 'node:assert/strict';
import { validateResourceUploadFile, MAX_RESOURCE_UPLOAD_BYTES } from '../resources/upload-validation.js';
import { uploadAndRegisterResource } from '../resources/github-upload.js';

function fakeFile(name, bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
    return {
        name,
        size: data.byteLength,
        async arrayBuffer() {
            return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        },
    };
}

function encodedCatalog(resources = []) {
    const bytes = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, resources }));
    return btoa(String.fromCharCode(...bytes));
}

function uploadArgs(request, extra = {}) {
    return {
        request,
        apiRoot: 'https://api.github.com/repos/owner/resources',
        branch: 'main',
        accessToken: 'test-token',
        path: 'user-modifications/presets/demo-v1.0.0.json',
        resourceId: 'demo-id',
        fileContent: 'ZGF0YQ==',
        fileMessage: 'Upload demo',
        catalogFile: { sha: 'catalog-sha' },
        catalogContent: 'eyJyZXNvdXJjZXMiOltdfQ==',
        catalogMessage: 'Register demo',
        ...extra,
    };
}

test('resource upload validates preset and character JSON before network writes', async () => {
    const preset = await validateResourceUploadFile(fakeFile('preset.json', '{"prompts":[]}'), 'preset');
    assert.equal(preset.extension, 'json');
    assert.equal(new TextDecoder().decode(preset.bytes), '{"prompts":[]}');

    const character = await validateResourceUploadFile(fakeFile('card.JSON', '{"data":{"name":"Test"}}'), 'character');
    assert.equal(character.extension, 'json');
    await assert.rejects(
        validateResourceUploadFile(fakeFile('broken.json', '{bad'), 'preset'),
        /预设不是有效 JSON/,
    );
    await assert.rejects(
        validateResourceUploadFile(fakeFile('broken.json', '[]'), 'character'),
        /角色卡数据格式无效/,
    );
});

test('resource upload checks PNG signature, type, extension, and size', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    assert.equal((await validateResourceUploadFile(fakeFile('card.png', png), 'character')).extension, 'png');
    await assert.rejects(
        validateResourceUploadFile(fakeFile('bad.png', new Uint8Array([1, 2, 3])), 'character'),
        /有效 PNG/,
    );
    await assert.rejects(
        validateResourceUploadFile(fakeFile('card.png', png), 'preset'),
        /预设请上传 JSON/,
    );
    let read = false;
    await assert.rejects(
        validateResourceUploadFile({
            name: 'large.json',
            size: MAX_RESOURCE_UPLOAD_BYTES + 1,
            async arrayBuffer() { read = true; return new ArrayBuffer(0); },
        }, 'preset'),
        /20 MB/,
    );
    assert.equal(read, false);
    await assert.rejects(validateResourceUploadFile(fakeFile('card.txt', 'x'), 'character'), /只接受 PNG 或 JSON/);
});

test('resource registration commits file and catalog in order', async () => {
    const calls = [];
    const request = async (url, method, body) => {
        calls.push({ url, method, body });
        if (method === 'PUT' && url.includes('/demo-v1.0.0.json')) return { content: { sha: 'file-sha' } };
        return { content: { sha: 'catalog-next-sha' } };
    };
    const result = await uploadAndRegisterResource(uploadArgs(request));
    assert.equal(result.recovered, false);
    assert.deepEqual(calls.map(call => call.method), ['PUT', 'PUT']);
    assert.equal(calls[1].body.sha, 'catalog-sha');
});

test('resource registration rolls back an unregistered file after catalog conflict', async () => {
    const calls = [];
    const request = async (url, method, body) => {
        calls.push({ url, method, body });
        if (method === 'PUT' && url.includes('/demo-v1.0.0.json')) return { content: { sha: 'file-sha' } };
        if (method === 'PUT') throw new Error('catalog conflict');
        if (method === 'GET') return { type: 'file', content: encodedCatalog([]) };
        if (method === 'DELETE') return { commit: 'rollback' };
        throw new Error('unexpected request');
    };
    await assert.rejects(uploadAndRegisterResource(uploadArgs(request)), /已自动回滚/);
    assert.deepEqual(calls.map(call => call.method), ['PUT', 'PUT', 'GET', 'DELETE']);
    assert.equal(calls[3].body.sha, 'file-sha');
});

test('resource registration does not delete a file when catalog commit is uncertain', async () => {
    const calls = [];
    const request = async (url, method) => {
        calls.push(method);
        if (method === 'PUT' && url.includes('/demo-v1.0.0.json')) return { content: { sha: 'file-sha' } };
        if (method === 'PUT') throw new Error('network timeout');
        throw new Error('catalog unavailable');
    };
    await assert.rejects(uploadAndRegisterResource(uploadArgs(request)), /无法确认清单提交结果/);
    assert.deepEqual(calls, ['PUT', 'PUT', 'GET']);
});

test('resource registration recognizes a catalog commit despite a lost response', async () => {
    const calls = [];
    const request = async (url, method) => {
        calls.push(method);
        if (method === 'PUT' && url.includes('/demo-v1.0.0.json')) return { content: { sha: 'file-sha' } };
        if (method === 'PUT') throw new Error('response lost after commit');
        if (method === 'GET') return {
            type: 'file',
            content: encodedCatalog([{ id: 'demo-id', type: 'preset', path: 'user-modifications/presets/demo.json' }]),
        };
        throw new Error('should not delete');
    };
    const result = await uploadAndRegisterResource(uploadArgs(request));
    assert.equal(result.recovered, true);
    assert.deepEqual(calls, ['PUT', 'PUT', 'GET']);
});
