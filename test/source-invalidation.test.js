import test from 'node:test';
import assert from 'node:assert/strict';
import { collectInvalidatedRecordIds, withoutInvalidatedRecords } from '../modules/source-invalidation.js';

const record = (recordId, sourceRefs = []) => ({ recordId, sourceRefs });

test('invalidates direct records from the changed message and later source messages', () => {
    const records = [
        record('before', [{ chatId: 'chat-a', messageIndex: 2 }]),
        record('changed', [{ chatId: 'chat-a', messageIndex: 5 }]),
        record('later', [{ chatId: 'chat-a', messageIndex: 8 }]),
        record('other-chat', [{ chatId: 'chat-b', messageIndex: 9 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, messageIndex: 5 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['changed', 'later']);
});

test('propagates invalidation through explicit record dependencies', () => {
    const records = [
        record('source', [{ chatId: 'chat-a', messageIndex: 4 }]),
        record('transferred-knowledge', [{ recordId: 'source', role: 'evidence' }]),
        record('relationship', [{ recordId: 'transferred-knowledge', role: 'evidence' }]),
        record('unrelated', [{ chatId: 'chat-a', messageIndex: 2 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, messageIndex: 4 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['relationship', 'source', 'transferred-knowledge']);
    assert.deepEqual(withoutInvalidatedRecords(records, invalidated).map(item => item.recordId), ['unrelated']);
});

test('does not propagate a resolved source-change review', () => {
    const records = [record('source', [{ chatId: 'chat-a', messageIndex: 4 }])];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'resolved', invalidatesSources: true, messageIndex: 4 },
    ], { chatId: 'chat-a' });
    assert.equal(invalidated.size, 0);
});

test('fails closed when the changed message index is unavailable', () => {
    const records = [record('one'), record('two', [{ messageIndex: 1 }])];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, messageIndex: null },
    ]);
    assert.deepEqual([...invalidated].sort(), ['one', 'two']);
});

test('ignores source references explicitly belonging to another chat', () => {
    const records = [
        record('same-chat', [{ chatId: 'chat-a', messageIndex: 6 }]),
        record('other-chat', [{ chatId: 'chat-b', messageIndex: 6 }]),
        record('legacy-ref', [{ messageIndex: 6 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, messageIndex: 6 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['legacy-ref', 'same-chat']);
});
