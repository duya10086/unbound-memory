import test from 'node:test';
import assert from 'node:assert/strict';
import { assertChatScope } from '../core/session-guard.js';

test('allows metadata access while the originating chat is active', () => {
    assert.equal(assertChatScope(() => 'chat-a', 'chat-a'), 'chat-a');
});

test('rejects a queued metadata write after switching chats', () => {
    assert.throws(
        () => assertChatScope(() => 'chat-b', 'chat-a'),
        /拒绝跨会话元数据操作/,
    );
});

test('rejects missing chat identity rather than guessing a target', () => {
    assert.throws(
        () => assertChatScope(() => 'chat-a', ''),
        /拒绝跨会话元数据操作/,
    );
});
