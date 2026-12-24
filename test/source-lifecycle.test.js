import test from 'node:test';
import assert from 'node:assert/strict';
import {
    filterRecordsByCurrentSources,
    filterRecordsAfterDirtyIndex,
    getEarliestDirtyMessageIndex,
    hasCapturedSourceTurn,
} from '../source-lifecycle.js';

const record = (recordId, messageIndex, swipeId, chatId = 'chat-a') => ({
    recordId,
    sourceRefs: [{ chatId, messageIndex, swipeId, contentHash: 'hash-' + recordId }],
});

test('only memory records from the currently selected swipe remain eligible', () => {
    const chat = [
        { mes: 'user' },
        { mes: 'new version', swipe_id: 1, swipes: ['old version', 'new version'] },
    ];
    const records = [
        record('old-swipe', 1, 0),
        record('selected-swipe', 1, 1),
        record('other-chat', 1, 0, 'chat-b'),
        record('earlier', 0, null),
    ];
    assert.deepEqual(
        filterRecordsByCurrentSources(records, chat, 'chat-a').map(item => item.recordId),
        ['selected-swipe', 'other-chat', 'earlier'],
    );
});

test('records whose source message was deleted are excluded', () => {
    const records = [record('deleted-source', 4, 0), record('unrelated-chat', 4, 0, 'chat-b')];
    assert.deepEqual(
        filterRecordsByCurrentSources(records, [], 'chat-a').map(item => item.recordId),
        ['unrelated-chat'],
    );
});

test('dirty source indices quarantine records at and after the changed message', () => {
    const records = [record('before', 1, 0), record('at', 2, 0), record('after', 3, 0)];
    assert.deepEqual(
        filterRecordsAfterDirtyIndex(records, 2).map(item => item.recordId),
        ['before'],
    );
    assert.deepEqual(filterRecordsAfterDirtyIndex(records, null), records);
});

test('earliest unresolved source change determines the quarantine boundary', () => {
    assert.equal(getEarliestDirtyMessageIndex([
        { status: 'resolved', messageIndex: 1 },
        { status: 'needs_review', messageIndex: 8 },
        { status: 'needs_review', messageIndex: 3 },
    ]), 3);
    assert.equal(getEarliestDirtyMessageIndex([{ status: 'resolved', messageIndex: 1 }]), null);
});

test('assistant source turns can be identified to prevent duplicate commits', () => {
    const db = { ledger: [
        { role: 'assistant', messageIndex: 4, swipeId: 1, contentHash: 'same', source: 'chat_message_reference:swipe' },
        { role: 'assistant', messageIndex: 4, swipeId: 0, contentHash: 'other', source: 'chat_message_reference:normal' },
    ] };
    assert.equal(hasCapturedSourceTurn(db, { messageIndex: 4, swipeId: 1, contentHash: 'same' }), true);
    assert.equal(hasCapturedSourceTurn(db, { messageIndex: 4, swipeId: 0, contentHash: 'same' }), false);
    assert.equal(hasCapturedSourceTurn(db, { messageIndex: 4, swipeId: 1, contentHash: 'different' }), false);
});
