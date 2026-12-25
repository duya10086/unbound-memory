export const MAX_RESOURCE_DOWNLOAD_BYTES = 20 * 1024 * 1024;

export async function readBoundedResourceBlob(response, maxBytes = MAX_RESOURCE_DOWNLOAD_BYTES, label = '资源文件') {
    if (!response || typeof response.blob !== 'function') throw new TypeError('资源下载响应无效。');
    const declaredLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error(label + '超过 ' + Math.floor(maxBytes / (1024 * 1024)) + ' MB 下载上限。');
    }
    const reader = response.body?.getReader?.();
    if (reader) {
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                total += value.byteLength ?? value.length ?? 0;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new Error(label + '超过 ' + Math.floor(maxBytes / (1024 * 1024)) + ' MB 下载上限。');
                }
                chunks.push(value);
            }
        } finally {
            try { reader.releaseLock(); } catch {}
        }
        return new Blob(chunks, { type: response.headers?.get?.('content-type') ?? '' });
    }
    const blob = await response.blob();
    if (!blob || typeof blob.size !== 'number' || blob.size > maxBytes) {
        throw new Error(label + '超过 ' + Math.floor(maxBytes / (1024 * 1024)) + ' MB 下载上限。');
    }
    return blob;
}
