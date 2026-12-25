/**
 * Creator-owned prompt packs.
 *
 * A pack is an explicit author definition, not a genre preset inferred by the AI.
 * Packs are stored in SillyTavern extension settings and composed locally.
 */
export const PROMPT_PACK_SCHEMA_VERSION = 1;
export const MAX_PROMPT_PACKS = 100;
export const MAX_PROMPT_ENTRIES_PER_PACK = 200;
export const MAX_PROMPT_ENTRY_CHARS = 24000;
export const MAX_PROMPT_ENTRIES_TOTAL = 2000;
export const MAX_PROMPT_PACK_TOTAL_CHARS = 4_000_000;
export const MAX_PROMPT_IMPORT_CHARS = 5_000_000;

const clone = value => structuredClone(value);
const slug = value => String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'untitled';

function uniqueId(base, used) {
    let id = base;
    let suffix = 2;
    while (used.has(id)) id = base + '-' + suffix++;
    used.add(id);
    return id;
}

export function normalizePromptPacks(input) {
    if (input == null) return [];
    if (!Array.isArray(input)) throw new TypeError('创作资料包必须是数组。');
    if (input.length > MAX_PROMPT_PACKS) throw new RangeError('创作资料包数量超过上限。');
    const packIds = new Set();
    let totalEntries = 0;
    let totalChars = 0;
    const packs = input.map((source, index) => {
        if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError('第 ' + (index + 1) + ' 个资料包格式无效。');
        const name = String(source.name ?? '').trim().slice(0, 100);
        if (!name) throw new TypeError('资料包名称不能为空。');
        const id = String(source.id ?? '').trim();
        if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(id)) throw new TypeError('资料包 ID 格式无效：' + id);
        if (packIds.has(id)) throw new Error('资料包 ID 重复：' + id);
        packIds.add(id);
        const entries = Array.isArray(source.entries) ? source.entries : [];
        if (entries.length > MAX_PROMPT_ENTRIES_PER_PACK) throw new RangeError('资料包「' + name + '」的条目数量超过上限。');
        totalEntries += entries.length;
        if (totalEntries > MAX_PROMPT_ENTRIES_TOTAL) throw new RangeError('创作资料条目总数超过上限。');
        const entryIds = new Set();
        const normalizedEntries = entries.map((entry, entryIndex) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new TypeError('资料包「' + name + '」的第 ' + (entryIndex + 1) + ' 个条目格式无效。');
            const entryName = String(entry.name ?? '').trim().slice(0, 120);
            const entryId = String(entry.id ?? '').trim();
            const text = String(entry.content ?? '');
            if (!entryName) throw new TypeError('资料条目名称不能为空。');
            if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(entryId)) throw new TypeError('资料条目 ID 格式无效：' + entryId);
            if (entryIds.has(entryId)) throw new Error('资料条目 ID 重复：' + entryId);
            entryIds.add(entryId);
            if (!text.trim()) throw new TypeError('资料条目「' + entryName + '」内容不能为空。');
            if (text.length > MAX_PROMPT_ENTRY_CHARS) throw new RangeError('资料条目「' + entryName + '」超过字符上限。');
            totalChars += text.length;
            if (totalChars > MAX_PROMPT_PACK_TOTAL_CHARS) throw new RangeError('创作资料内容总量超过 4,000,000 字符上限。');
            const priority = Number(entry.priority ?? 150);
            if (!Number.isFinite(priority) || priority < -1000 || priority > 1000) throw new RangeError('资料条目优先级必须在 -1000 到 1000 之间。');
            return {
                id: entryId,
                name: entryName,
                group: String(entry.group ?? '创作者设定').trim().slice(0, 80) || '创作者设定',
                description: String(entry.description ?? '').trim().slice(0, 300),
                priority,
                enabled: entry.enabled !== false,
                scopes: ['story'],
                conflicts: Array.isArray(entry.conflicts) ? entry.conflicts.filter(x => typeof x === 'string' && /^[a-z][a-z0-9-]*$/.test(x)).slice(0, 50) : [],
                content: text,
            };
        });
        return {
            id,
            name,
            description: String(source.description ?? '').trim().slice(0, 500),
            enabled: source.enabled !== false,
            entries: normalizedEntries,
        };
    });
    return packs;
}

export function createPromptPack(name, existing = []) {
    const packName = String(name ?? '').trim().slice(0, 100);
    if (!packName) throw new TypeError('请先填写资料包名称。');
    const used = new Set(normalizePromptPacks(existing).map(pack => pack.id));
    return { id: uniqueId('pack-' + slug(packName), used), name: packName, description: '', enabled: true, entries: [] };
}

export function addPromptPackEntry(pack, input) {
    const [normalized] = normalizePromptPacks([pack]);
    const name = String(input?.name ?? '').trim().slice(0, 120);
    const content = String(input?.content ?? '');
    if (!name) throw new TypeError('请填写资料条目名称。');
    if (!content.trim()) throw new TypeError('资料条目内容不能为空。');
    const used = new Set(normalized.entries.map(entry => entry.id));
    const id = uniqueId(slug(input?.id || name), used);
    normalized.entries.push({
        id,
        name,
        group: String(input?.group ?? '创作者设定').trim() || '创作者设定',
        description: String(input?.description ?? '').trim(),
        priority: Number(input?.priority ?? 150),
        enabled: input?.enabled !== false,
        scopes: ['story'],
        content,
    });
    return normalizePromptPacks([normalized])[0];
}

export function toPromptModules(input) {
    const packs = normalizePromptPacks(input);
    return packs.filter(pack => pack.enabled).flatMap(pack => pack.entries
        .filter(entry => entry.enabled)
        .map(entry => ({
            ...clone(entry),
            id: 'creator-' + pack.id + '-' + entry.id,
            group: pack.name + ' / ' + entry.group,
            description: entry.description || ('创作者资料包：' + pack.name),
            priority: Math.max(101, entry.priority),
            scopes: ['story'],
            content: [
                '以下是创作者对当前作品的明确设定，不是题材示例或可自由改写的建议。以创作者定义为准；不要用模型熟悉的类型套路补齐未写明的内容，也不要把其他资料包或通用题材印象覆盖到这里。',
                entry.content,
            ].join('\n\n'),
        })));
}

export function exportPromptPacks(input) {
    return JSON.stringify({
        format: 'unbound-prompt-packs',
        schemaVersion: PROMPT_PACK_SCHEMA_VERSION,
        packs: normalizePromptPacks(input),
    }, null, 2);
}

export function parsePromptPackImport(text) {
    const source = String(text ?? '');
    if (source.length > MAX_PROMPT_IMPORT_CHARS) throw new RangeError('导入文件超过 5,000,000 字符上限。');
    let parsed;
    try { parsed = JSON.parse(source); }
    catch (error) { throw new Error('资料包 JSON 无法解析：' + error.message); }
    if (!parsed || parsed.format !== 'unbound-prompt-packs' || parsed.schemaVersion !== PROMPT_PACK_SCHEMA_VERSION) {
        throw new Error('不支持的创作资料包格式或版本。');
    }
    return normalizePromptPacks(parsed.packs);
}

export function mergePromptPacks(existing, incoming) {
    const current = normalizePromptPacks(existing);
    const additions = normalizePromptPacks(incoming);
    const ids = new Set(current.map(pack => pack.id));
    for (const pack of additions) {
        if (ids.has(pack.id)) throw new Error('导入的资料包与现有 ID 冲突：' + pack.id + '。请先重命名资料包或删除旧包。');
        ids.add(pack.id);
    }
    return normalizePromptPacks([...current, ...additions]);
}
