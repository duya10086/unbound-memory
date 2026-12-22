import test from 'node:test';
import assert from 'node:assert/strict';
import { collectInvalidatedRecordIds, hasSourceInvalidations, isSourceInvalidation, withoutInvalidatedRecords } from '../modules/source-invalidation.js';
import { createDatabase, applyOperations, forkBranch, getBranchVisibleRecords } from '../memory-core.js';

const record = (recordId, sourceRefs = [], seq = 0) => ({ recordId, sourceRefs, seq });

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

test('resolving a review does not restore invalidated source records', () => {
    const records = [
        record('source', [{ chatId: 'chat-a', messageIndex: 4 }], 4),
        record('dependent', [{ recordId: 'source' }], 5),
        record('fresh-current-evidence', [{ chatId: 'chat-a', messageIndex: 4 }], 5),
    ];
    const pending = [{ status: 'resolved', invalidatesSources: true, messageIndex: 4, invalidationSequence: 4 }];
    assert.equal(hasSourceInvalidations(pending), true);
    assert.equal(isSourceInvalidation(pending[0]), true);
    const invalidated = collectInvalidatedRecordIds(records, pending, { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['dependent', 'source']);
    assert.deepEqual(withoutInvalidatedRecords(records, invalidated).map(item => item.recordId), ['fresh-current-evidence']);
});

test('unknown event index withholds chat-sourced records but retains manual records', () => {
    const records = [
        record('chat-source', [{ chatId: 'chat-a', messageIndex: 1 }]),
        record('dependent', [{ recordId: 'chat-source' }]),
        record('other-chat', [{ chatId: 'chat-b', messageIndex: 1 }]),
        record('manual'),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, messageIndex: null },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['chat-source', 'dependent']);
});

test('recognizes unresolved source-change reviews created by older plugin versions', () => {
    assert.equal(hasSourceChangesPending([
        { status: 'needs_review', reason: '聊天记录发生message_changed变化，相关记忆需要重新核对', detail: { eventArgsShape: ['number'] } },
    ]), true);
    assert.equal(hasSourceChangesPending([
        { status: 'resolved', invalidatesSources: true, messageIndex: 2 },
    ]), false);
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

test('branch-visible dependency scan excludes records created only on sibling branches', () => {
    const db = createDatabase('chat-a');
    const first = applyOperations(db, 'chat-a', [{
        op: 'add_record',
        data: { recordType: 'knowledge', proposition: '父分支来源', visibility: 'character_scoped', subjectId: 'A', sourceRefs: [{ chatId: 'chat-a', messageIndex: 3 }] },
    }]);
    const sourceId = first[0].recordId;
    forkBranch(db, 'chat-a', 'child-a', '子分支 A');
    applyOperations(db, 'chat-a', [{
        op: 'add_record',
        data: { recordType: 'knowledge', proposition: '子分支依赖', visibility: 'character_scoped', subjectId: 'B', sourceRefs: [{ recordId: sourceId }] },
    }]);
    db.activeBranchId = 'main';
    const mainRecords = getBranchVisibleRecords(db, 'chat-a', 'main');
    assert.equal(mainRecords.length, 1);
    assert.equal(mainRecords[0].proposition, '父分支来源');
    const childRecords = getBranchVisibleRecords(db, 'chat-a', 'child-a');
    assert.equal(childRecords.length, 2);
});

test('deleting one swipe invalidates only records from that message branch', () => {
    const records = [
        record('deleted-swipe', [{ chatId: 'chat-a', messageIndex: 7, swipeId: 1 }]),
        record('active-swipe', [{ chatId: 'chat-a', messageIndex: 7, swipeId: 2 }]),
        record('later-message', [{ chatId: 'chat-a', messageIndex: 8, swipeId: 0 }]),
        record('dependent', [{ recordId: 'deleted-swipe' }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, sourceChangeKind: 'swipe-deleted', messageIndex: 7, swipeId: 1 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['deleted-swipe', 'dependent']);
});

test('selecting another swipe preserves active-branch memories only', () => {
    const records = [
        record('old-swipe', [{ chatId: 'chat-a', messageIndex: 7, swipeId: 0 }]),
        record('new-swipe', [{ chatId: 'chat-a', messageIndex: 7, swipeId: 1 }]),
        record('later-message', [{ chatId: 'chat-a', messageIndex: 8, swipeId: 0 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', invalidatesSources: true, sourceChangeKind: 'swipe-selected', messageIndex: 7, activeSwipeId: 1 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated], ['old-swipe']);
});

test('legacy MESSAGE_DELETED pending records do not mistake chat length for deleted index', () => {
    const records = [
        record('early', [{ chatId: 'chat-a', messageIndex: 1 }]),
        record('late', [{ chatId: 'chat-a', messageIndex: 9 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { status: 'needs_review', reason: '聊天记录发生message_deleted变化，相关记忆需要重新核对', messageIndex: 10, detail: { eventArgsShape: ['number'] } },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['early', 'late']);
});
