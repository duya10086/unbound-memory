import test from 'node:test';
import assert from 'node:assert/strict';
import { searchChatMessages } from '../modules/history-search.js';

test('local history search ranks relevant original messages and respects scan bounds', () => {
    const chat = [
        { is_user: true, mes: '很久以前，我们在旧城讨论过那把钥匙。' },
        { is_user: true, mes: '这条消息不应被扫描。' },
        { is_user: false, name: '林月', mes: '林月后来在旧城找到了钥匙。' },
        { is_user: true, mes: '现在先聊别的事情。' },
    ];
    const results = searchChatMessages(chat, '旧城钥匙', {
        limit: 5,
        filters: { endIndex: 2, scanLimit: 3 },
    });
    assert.equal(results.length, 2);
    assert.equal(results[0].index, 2);
    assert.equal(results[0].role, 'assistant');
    assert.equal(results[0].name, '林月');
    assert.equal(results.some(item => item.index === 3), false);
});

test('history token cache refreshes after a message is edited', () => {
    const message = { is_user: false, mes: '旧城发生了一场争执。' };
    const chat = [message];
    assert.equal(searchChatMessages(chat, '旧城争执').length, 1);
    message.mes = '新港发生了一场交易。';
    assert.equal(searchChatMessages(chat, '旧城争执').length, 0);
    assert.equal(searchChatMessages(chat, '新港交易').length, 1);
});

test('history search strips protocol blocks without mutating original chat text', () => {
    const original = '她把钥匙交给林月。<UNBOUND_MEMORY_V1>{"ops":[]}</UNBOUND_MEMORY_V1>';
    const chat = [{ is_user: false, mes: original }];
    const results = searchChatMessages(chat, '钥匙 林月');
    assert.equal(results.length, 1);
    assert.equal(results[0].text.includes('UNBOUND_MEMORY_V1'), false);
    assert.equal(chat[0].mes, original);
});

test('history search is local, bounded, and returns no hits for empty queries', () => {
    const chat = Array.from({ length: 20 }, (_, index) => ({ mes: `旧城钥匙记录 ${index}` }));
    assert.deepEqual(searchChatMessages(chat, ''), []);
    const results = searchChatMessages(chat, '旧城钥匙', { filters: { scanLimit: 3 } });
    assert.equal(results.length, 3);
    assert.deepEqual(results.map(item => item.index), [19, 18, 17]);
});

test('history search does not surface system messages as chat evidence', () => {
    const chat = [
        { is_system: true, mes: '旧城的秘密系统提示' },
        { is_user: true, mes: '我记得旧城那把钥匙。' },
    ];
    const results = searchChatMessages(chat, '旧城钥匙');
    assert.equal(results.length, 1);
    assert.equal(results[0].role, 'user');
    assert.equal(results[0].index, 1);
});


test('history token-frequency cache preserves repeated-token weights', () => {
    const chat = [
        { is_user: true, mes: '火火火山' },
        { is_user: false, mes: '火火山' },
    ];
    const results = searchChatMessages(chat, '火火', { limit: 2 });
    assert.equal(results[0].index, 0);
    assert.ok(results[0].score > results[1].score);
});
