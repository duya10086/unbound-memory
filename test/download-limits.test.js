import test from 'node:test';
import assert from 'node:assert/strict';
import { readBoundedResourceBlob } from '../resources/download-limits.js';

test('bounded download rejects declared oversized content before reading its body', async () => {
    let blobCalls = 0;
    const response = {
        headers: { get: name => name === 'content-length' ? String(1024 * 1024 + 1) : null },
        blob: async () => { blobCalls += 1; return new Blob(['too large']); },
    };
    await assert.rejects(readBoundedResourceBlob(response, 1024 * 1024, '更新 ZIP'), /更新 ZIP超过 1 MB 下载上限/);
    assert.equal(blobCalls, 0);
});

test('bounded download cancels a stream when actual bytes exceed the limit', async () => {
    let reads = 0;
    let cancelled = false;
    let released = false;
    const response = {
        headers: { get: () => null },
        body: {
            getReader: () => ({
                read: async () => {
                    reads += 1;
                    return reads === 1
                        ? { done: false, value: new Uint8Array(700 * 1024) }
                        : { done: false, value: new Uint8Array(400 * 1024) };
                },
                cancel: async () => { cancelled = true; },
                releaseLock: () => { released = true; },
            }),
        },
        blob: async () => new Blob(),
    };
    await assert.rejects(readBoundedResourceBlob(response, 1024 * 1024, '更新 ZIP'), /更新 ZIP超过 1 MB 下载上限/);
    assert.equal(cancelled, true);
    assert.equal(released, true);
    assert.equal(reads, 2);
});

test('bounded download checks Blob fallback size when streaming is unavailable', async () => {
    const response = {
        headers: { get: () => null },
        blob: async () => new Blob([new Uint8Array(1024 * 1024 + 1)]),
    };
    await assert.rejects(readBoundedResourceBlob(response, 1024 * 1024), /资源文件超过 1 MB 下载上限/);
});

test('bounded download returns a complete stream within the configured limit', async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
    let index = 0;
    const response = {
        headers: { get: name => name === 'content-type' ? 'application/octet-stream' : null },
        body: {
            getReader: () => ({
                read: async () => index < chunks.length
                    ? { done: false, value: chunks[index++] }
                    : { done: true },
                cancel: async () => {},
                releaseLock: () => {},
            }),
        },
        blob: async () => new Blob(),
    };
    const blob = await readBoundedResourceBlob(response, 4);
    assert.equal(blob.size, 4);
    assert.equal(blob.type, 'application/octet-stream');
});
