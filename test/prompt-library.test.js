import test from 'node:test';
import assert from 'node:assert/strict';
import {
    addPromptPackEntry,
    createPromptPack,
    exportPromptPacks,
    mergePromptPacks,
    normalizePromptPacks,
    parsePromptPackImport,
    toPromptModules,
} from '../modules/prompt-library.js';

test('creator prompt packs preserve distinct author definitions without collapsing genre labels', () => {
    const first = createPromptPack('我的赛博朋克');
    const second = createPromptPack('另一种赛博朋克', [first]);
    const withFirstEntry = addPromptPackEntry(first, {
        name: '社会结构',
        group: '世界观',
        content: '企业控制基础设施，城市居民依赖企业配给；义体并非人人可负担。',
    });
    const withSecondEntry = addPromptPackEntry(second, {
        name: '技术美学',
        group: '视觉',
        content: '霓虹广告与可替换身体是日常消费文化的一部分。',
    });
    const modules = toPromptModules([withFirstEntry, withSecondEntry]);
    assert.equal(modules.length, 2);
    assert.notEqual(modules[0].id, modules[1].id);
    assert.ok(modules.some(item => item.content.includes('企业控制基础设施')));
    assert.ok(modules.some(item => item.content.includes('霓虹广告')));
    assert.ok(modules.every(item => item.content.startsWith('以下是创作者对当前作品的明确设定')));
});

test('disabled packs and entries are excluded from prompt composition', () => {
    const pack = createPromptPack('作品设定');
    const active = addPromptPackEntry(pack, { name: '核心设定', content: '保留这条设定。' });
    active.entries.push({ ...active.entries[0], id: 'inactive', name: '停用条目', enabled: false, content: '不应注入。' });
    assert.deepEqual(toPromptModules([{ ...active, enabled: false }]), []);
    const enabled = toPromptModules([active]);
    assert.equal(enabled.length, 1);
    assert.ok(enabled[0].content.endsWith('保留这条设定。'));
});

test('prompt pack export and import round-trip', () => {
    const pack = addPromptPackEntry(createPromptPack('作品资料'), {
        name: '人物观',
        group: '人物',
        description: '创作者对人物关系的定义',
        priority: 220,
        content: '人物关系不按善恶阵营自动排列。',
    });
    const imported = parsePromptPackImport(exportPromptPacks([pack]));
    assert.deepEqual(imported, [pack]);
});

test('prompt pack import rejects malformed content and ID collisions instead of overwriting', () => {
    assert.throws(() => normalizePromptPacks([{ id: 'bad id', name: '坏包', entries: [] }]), /ID 格式无效/);
    const pack = createPromptPack('相同 ID');
    assert.throws(() => mergePromptPacks([pack], [pack]), /ID 冲突/);
    assert.throws(() => parsePromptPackImport('{"format":"wrong","schemaVersion":1,"packs":[]}'), /不支持/);
});

test('prompt pack limits and content bounds are enforced', () => {
    const pack = createPromptPack('边界测试');
    assert.throws(() => addPromptPackEntry(pack, { name: '空内容', content: '  ' }), /内容不能为空/);
    assert.throws(() => addPromptPackEntry(pack, { name: '超长', content: 'x'.repeat(24001) }), /字符上限/);
});


test('prompt library rejects excessive aggregate entries and content before persistence', () => {
    const manyPacks = Array.from({ length: 10 }, (_, packIndex) => ({
        id: 'pack-' + packIndex,
        name: 'Pack ' + packIndex,
        entries: Array.from({ length: 200 }, (_, entryIndex) => ({
            id: 'entry-' + entryIndex,
            name: 'Entry ' + entryIndex,
            content: 'x',
        })),
    }));
    manyPacks.push({ id: 'pack-overflow', name: 'Overflow', entries: [{ id: 'entry-overflow', name: 'Overflow', content: 'x' }] });
    assert.throws(() => normalizePromptPacks(manyPacks), /条目总数超过上限/);

    const largePack = {
        id: 'large-pack',
        name: 'Large pack',
        entries: Array.from({ length: 167 }, (_, index) => ({
            id: 'entry-' + index,
            name: 'Entry ' + index,
            content: 'x'.repeat(24000),
        })),
    };
    assert.throws(() => normalizePromptPacks([largePack]), /内容总量超过/);
});

test('prompt library rejects oversized import text before JSON parsing', () => {
    assert.throws(() => parsePromptPackImport(' '.repeat(5_000_001)), /导入文件超过/);
});
