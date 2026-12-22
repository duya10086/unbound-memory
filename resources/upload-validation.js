import { parsePresetText } from '../modules/presets/parser.js';
import { parseCharacterJson } from '../modules/characters/parser.js';

export const MAX_RESOURCE_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function validateResourceUploadFile(file, type) {
    if (!file || typeof file.arrayBuffer !== 'function') throw new Error('请选择有效文件。');
    if (!['preset', 'character'].includes(type)) throw new Error('资源类型无效。');

    const filename = String(file.name ?? '');
    const lowerName = filename.toLowerCase();
    const extension = lowerName.endsWith('.png') ? 'png'
        : lowerName.endsWith('.json') ? 'json'
            : '';
    if (!extension) throw new Error('目前只接受 PNG 或 JSON 文件。');
    if (type === 'preset' && extension !== 'json') throw new Error('预设请上传 JSON 文件。');
    if (type === 'character' && !['json', 'png'].includes(extension)) {
        throw new Error('角色卡请上传 JSON 或 PNG 文件。');
    }
    if (Number.isFinite(file.size) && file.size > MAX_RESOURCE_UPLOAD_BYTES) {
        throw new Error('单文件暂限 20 MB。');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > MAX_RESOURCE_UPLOAD_BYTES) throw new Error('单文件暂限 20 MB。');

    if (extension === 'json') {
        const text = new TextDecoder().decode(bytes);
        if (type === 'preset') parsePresetText(text, filename);
        else parseCharacterJson(text, filename);
    } else {
        const signature = [137, 80, 78, 71, 13, 10, 26, 10];
        if (bytes.length < signature.length || signature.some((byte, index) => bytes[index] !== byte)) {
            throw new Error('文件不是有效 PNG。');
        }
    }

    return { bytes, extension };
}
