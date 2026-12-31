import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageRecord, createMemoryRecord } from '../modules/memory/schema.js';
import { rankMemoryDocuments } from '../modules/memory/retriever.js';
import { buildSceneQuery, selectPreloadItems } from '../modules/memory/scheduler.js';
import { buildMemoryContext } from '../modules/memory/context.js';

test('message records preserve original text and source position', () => {
    const record = createMessageRecord({ role: 'assistant', content: '林雪发现账目异常。' }, { chatId: 'story-a', index: 17 });
    assert.equal(record.id, 'story-a:17');
    assert.equal(record.content, '林雪发现账目异常。');
    assert.equal(record.index, 17);
});

test('memory records require a supported type and source-compatible fields', () => {
    const record = createMemoryRecord({ type: 'event', chatId: 'story-a', title: '账目异常', content: '林雪发现异常支出。', confidence: 'confirmed' });
    assert.equal(record.type, 'event');
    assert.equal(record.confidence, 'confirmed');
    assert.throws(() => createMemoryRecord({ type: 'unknown', title: 'x', content: 'y' }));
});

test('retriever ranks relevant Chinese documents and filters by chat', () => {
    const docs = [
        { id: 'a', chatId: 'one', title: '林雪发现账目异常', content: '她核对公司账目时发现异常支出。' },
        { id: 'b', chatId: 'two', title: '周末聚餐', content: '大家一起吃饭。' },
    ];
    const results = rankMemoryDocuments(docs, '林雪 账目异常', { chatId: 'one' });
    assert.equal(results.length, 1);
    assert.equal(results[0].id, 'a');
});

test('scene query uses only a bounded recent window', () => {
    const chat = Array.from({ length: 12 }, (_, i) => ({ content: '消息' + i }));
    const query = buildSceneQuery(chat, { recentCount: 3 });
    assert.ok(query.includes('消息11'));
    assert.ok(!query.includes('消息0'));
});

test('preload and context respect item and character budgets', () => {
    const selected = selectPreloadItems({ memories: Array(12).fill({ id: 'm' }), messages: Array(12).fill({ id: 'h' }) });
    assert.equal(selected.memories.length, 8);
    assert.equal(selected.messages.length, 4);
    const content = buildMemoryContext({ memories: [{ type: 'event', confidence: 'confirmed', title: '账目异常', content: '林雪发现异常支出。', source: { chatId: 'a', messageIndex: 3 } }], messages: [] }, { budgetChars: 1200 });
    assert.ok(content.includes('林雪发现异常支出'));
    assert.ok(content.length <= 1200);
});


test('history retrieval streams candidates and keeps chat isolation', async () => {
    const { searchMemory } = await import('../modules/memory/retriever.js');
    const docs = [
        { id: 'story-a:2', chatId: 'story-a', index: 2, role: 'assistant', title: '', content: '林雪发现账目异常。' },
        { id: 'story-b:2', chatId: 'story-b', index: 2, role: 'assistant', title: '', content: '林雪发现账目异常。' },
    ];
    let visited = 0;
    const database = {
        getMemories: async () => [],
        iterateMessages: async visitor => {
            for (const doc of docs) { visited++; visitor(doc); }
        },
    };
    const result = await searchMemory(database, '林雪 账目异常', { chatId: 'story-a' });
    assert.equal(visited, 2);
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].chatId, 'story-a');
});


test('memory retrieval refuses to search without a story id', async () => {
    const { searchMemory } = await import('../modules/memory/retriever.js');
    let touched = false;
    const database = {
        getMemories: async () => { touched = true; return []; },
        iterateMessages: async () => { touched = true; },
    };
    const result = await searchMemory(database, '秘密');
    assert.equal(result.skippedReason, 'missing-chat-id');
    assert.equal(touched, false);
});


test('native SillyTavern chat messages using mes are indexed as original text', () => {
    const record = createMessageRecord({ name: '林雪', is_user: false, mes: '我还没有决定离职。' }, { chatId: 'story-a', index: 21 });
    assert.equal(record.role, 'assistant');
    assert.equal(record.name, '林雪');
    assert.equal(record.content, '我还没有决定离职。');
});


test('structured memories retain confidence and character knowledge boundaries', () => {
    const record = createMemoryRecord({
        chatId: 'story-a',
        type: 'event',
        title: '账目异常',
        content: '林雪发现一笔异常支出。',
        confidence: 'inferred',
        knowledgeType: 'suspects',
        knownBy: ['林雪'],
        perspective: '林雪只怀疑账目异常，不知道主角已经掌握证据。',
    });
    assert.equal(record.confidence, 'inferred');
    assert.equal(record.knowledgeType, 'suspects');
    assert.deepEqual(record.knownBy, ['林雪']);
    assert.match(record.perspective, /不知道主角/);
});


test('scene query ignores system and developer prompt blocks', () => {
    const query = buildSceneQuery([
        { role: 'system', content: '系统提示词不应该成为检索线索' },
        { role: 'user', content: '林雪又提到了账目问题。' },
        { role: 'assistant', content: '主角没有透露手中的证据。' },
    ]);
    assert.ok(query.includes('林雪'));
    assert.ok(!query.includes('系统提示词'));
});

test('memory context carries knowledge scope into the model prompt', () => {
    const content = buildMemoryContext({
        memories: [{
            type: 'event',
            confidence: 'inferred',
            knowledgeType: 'suspects',
            knownBy: ['林雪'],
            perspective: '林雪只怀疑异常，不知道主角掌握证据。',
            title: '账目异常',
            content: '林雪发现一笔异常支出。',
            source: { chatId: 'story-a', messageIndex: 9 },
        }],
        messages: [],
    }, { budgetChars: 1500 });
    assert.ok(content.includes('认知类型：suspects'));
    assert.ok(content.includes('知情者：林雪'));
    assert.ok(content.includes('不知道主角掌握证据'));
});
