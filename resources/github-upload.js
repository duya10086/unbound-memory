import { validateCatalog } from './github-library.js';

function decodeCatalogFile(file) {
    if (file?.type !== 'file' || typeof file.content !== 'string') {
        throw new Error('最新 catalog.json 内容无效');
    }
    const binary = atob(file.content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return validateCatalog(JSON.parse(new TextDecoder().decode(bytes)));
}

/**
 * Upload a personal resource and register it in catalog.json.
 * If the catalog write fails, verify the remote result before rolling back the
 * just-uploaded file. Never delete a file when the catalog commit is uncertain.
 */
export async function uploadAndRegisterResource({
    request, apiRoot, branch, accessToken, path, resourceId,
    fileContent, fileMessage, catalogFile, catalogContent, catalogMessage,
}) {
    if (typeof request !== 'function') throw new Error('GitHub 请求适配器无效。');
    if (!catalogFile?.sha) throw new Error('catalog.json 缺少版本 SHA。');
    const encodedPath = String(path).split('/').map(encodeURIComponent).join('/');
    const fileUrl = apiRoot + '/contents/' + encodedPath;
    const catalogReadUrl = apiRoot + '/contents/catalog.json?ref=' + encodeURIComponent(branch);
    const uploaded = await request(fileUrl, 'PUT', {
        message: fileMessage,
        content: fileContent,
        branch,
    }, accessToken);

    try {
        await request(apiRoot + '/contents/catalog.json', 'PUT', {
            message: catalogMessage,
            content: catalogContent,
            sha: catalogFile.sha,
            branch,
        }, accessToken);
        return { uploaded, recovered: false };
    } catch (catalogError) {
        let latestCatalog;
        try {
            const latestFile = await request(catalogReadUrl, 'GET', null, accessToken);
            latestCatalog = decodeCatalogFile(latestFile);
        } catch (verificationError) {
            throw new Error(
                '资源文件已上传，但无法确认清单提交结果。请先刷新资源清单并检查仓库文件，再决定是否重试；为避免破坏已提交的清单，未自动删除文件。'
                + ' 原始错误：' + catalogError.message + '；核对错误：' + verificationError.message,
            );
        }

        if (latestCatalog.resources.some(item => item.id === resourceId)) {
            return { uploaded, recovered: true };
        }

        try {
            if (!uploaded?.content?.sha) throw new Error('GitHub 未返回上传文件 SHA');
            await request(fileUrl, 'DELETE', {
                message: 'Rollback unregistered personal resource',
                sha: uploaded.content.sha,
                branch,
            }, accessToken);
        } catch (rollbackError) {
            throw new Error(
                '资源清单登记失败，且无法自动清理未登记文件：' + path
                + '。请检查仓库后手动删除或重新登记。原始错误：'
                + catalogError.message + '；清理错误：' + rollbackError.message,
            );
        }
        throw new Error('资源清单登记失败，已自动回滚未登记文件。原始错误：' + catalogError.message);
    }
}
