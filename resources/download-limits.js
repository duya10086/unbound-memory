export const MAX_RESOURCE_DOWNLOAD_BYTES = 20 * 1024 * 1024;

export async function readBoundedResourceBlob(response, maxBytes = MAX_RESOURCE_DOWNLOAD_BYTES) {
    if (!response || typeof response.blob !== 'function') throw new TypeError('资源下载响应无效。');
    const declaredLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error('资源文件超过 ' + Math.floor(maxBytes / (1024 * 1024)) + ' MB 下载上限。');
    }
    const blob = await response.blob();
    if (!blob || typeof blob.size !== 'number' || blob.size > maxBytes) {
        throw new Error('资源文件超过 ' + Math.floor(maxBytes / (1024 * 1024)) + ' MB 下载上限。');
    }
    return blob;
}
