import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_PROMPT_PACKS_KEY, readChatPromptPackIds, withChatPromptPackIds } from '../core/chat-prompt-selection.js';

test('chat prompt pack selections are isolated in each chat metadata object', () => {
    const firstChat = withChatPromptPackIds({}, ['cyberpunk-author'], ['cyberpunk-author', 'fantasy-author']);
    const secondChat = withChatPromptPackIds({}, ['fantasy-author'], ['cyberpunk-author', 'fantasy-author']);
    assert.deepEqual(readChatPromptPackIds(firstChat, ['cyberpunk-author', 'fantasy-author']), ['cyberpunk-author']);
    assert.deepEqual(readChatPromptPackIds(secondChat, ['cyberpunk-author', 'fantasy-author']), ['fantasy-author']);
});

test('chat prompt selection preserves unrelated extension metadata and memory lineage', () => {
    const metadata = {
        extensions: {
            'unbound-memory': { snapshotId: 'snapshot-1', snapshotSequence: 8 },
            otherExtension: { enabled: true },
        },
    };
    const next = withChatPromptPackIds(metadata, ['work-pack'], ['work-pack']);
    assert.deepEqual(next.extensions['unbound-memory'], metadata.extensions['unbound-memory']);
    assert.deepEqual(next.extensions.otherExtension, metadata.extensions.otherExtension);
    assert.deepEqual(next.extensions[CHAT_PROMPT_PACKS_KEY].selectedPackIds, ['work-pack']);
    assert.deepEqual(metadata.extensions[CHAT_PROMPT_PACKS_KEY], undefined);
});

test('chat prompt selection removes unknown and duplicate pack IDs', () => {
    const metadata = withChatPromptPackIds({}, ['one', 'one', 'missing', 'two'], ['one', 'two']);
    assert.deepEqual(readChatPromptPackIds(metadata, ['one', 'two']), ['one', 'two']);
    assert.deepEqual(readChatPromptPackIds(metadata, ['two']), ['two']);
});

test('chat prompt selection tolerates absent legacy metadata', () => {
    assert.deepEqual(readChatPromptPackIds({}, ['known']), []);
    assert.deepEqual(readChatPromptPackIds(null, ['known']), []);
});
