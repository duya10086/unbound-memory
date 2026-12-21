function decodeBase64Utf8(value) {
    const binary = atob(String(value).replace(/\\s/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

function parseCharacterPayload(value, filename) {
    let data = value;
    if (typeof value === 'string') {
        try { data = JSON.parse(value); }
        catch (error) { throw new Error(`角色卡 JSON 无法解析：${error.message}`); }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('角色卡数据格式无效。');
    const spec = data.spec ?? (data.data ? 'chara-card-v2' : 'legacy');
    const character = data.data && typeof data.data === 'object' ? data.data : data;
    const name = String(character.name ?? data.name ?? filename.replace(/\\.(png|json)$/i, '') ?? '未命名角色');
    return {
        name, spec,
        description: String(character.description ?? ''),
        personality: String(character.personality ?? ''),
        scenario: String(character.scenario ?? ''),
        firstMessage: String(character.first_mes ?? character.firstMessage ?? ''),
        exampleDialogue: String(character.mes_example ?? character.exampleDialogue ?? ''),
        creator: String(character.creator ?? data.creator ?? ''),
        tags: Array.isArray(character.tags) ? character.tags.map(String) : [],
        raw: data,
    };
}

export function parseCharacterJson(text, filename = 'character.json') {
    return parseCharacterPayload(text, filename);
}

/**
 * Read standard SillyTavern character PNG text chunks (tEXt/iTXt).
 * PNG pixel data and ancillary chunks are retained in the original File by callers;
 * this parser only extracts embedded character metadata.
 */
export async function parseCharacterPng(file) {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (signature.some((byte, index) => bytes[index] !== byte)) throw new Error('文件不是有效 PNG。');
    const view = new DataView(buffer);
    let offset = 8;
    let payload = null;
    while (offset + 12 <= bytes.length) {
        const length = view.getUint32(offset);
        const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
        const start = offset + 8;
        const end = start + length;
        if (end + 4 > bytes.length) throw new Error('PNG 数据块长度越界，文件可能已损坏。');
        if (type === 'tEXt') {
            const chunk = bytes.subarray(start, end);
            const split = chunk.indexOf(0);
            if (split >= 0) {
                const keyword = new TextDecoder().decode(chunk.subarray(0, split)).toLowerCase();
                if (['chara', 'ccv3'].includes(keyword)) payload = decodeBase64Utf8(new TextDecoder().decode(chunk.subarray(split + 1)));
            }
        } else if (type === 'iTXt') {
            const chunk = bytes.subarray(start, end);
            const split = chunk.indexOf(0);
            if (split >= 0) {
                const keyword = new TextDecoder().decode(chunk.subarray(0, split)).toLowerCase();
                if (['chara', 'ccv3'].includes(keyword)) {
                    let cursor = split + 1;
                    const compressionFlag = chunk[cursor++];
                    cursor++; // compression method
                    while (cursor < chunk.length && chunk[cursor++] !== 0) {}
                    while (cursor < chunk.length && chunk[cursor++] !== 0) {}
                    const text = chunk.subarray(cursor);
                    if (compressionFlag === 0) payload = decodeBase64Utf8(new TextDecoder().decode(text));
                }
            }
        }
        offset = end + 4;
        if (type === 'IEND') break;
    }
    if (!payload) throw new Error('PNG 中没有找到 chara/ccv3 角色卡元数据。');
    return parseCharacterPayload(payload, file.name || 'character.png');
}
