import test from 'node:test';
import assert from 'node:assert/strict';
import { collectInvalidatedRecordIds, hasSourceInvalidations, isSourceInvalidation, matchesCurrentMessageSnapshot, matchesCurrentSource, withoutInvalidatedRecords } from '../modules/source-invalidation.js';
import { createDatabase, applyOperations, forkBranch, getBranchVisibleRecords, getBranchVisiblePending } from '../memory-core.js';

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

test('orphan restoration requires exact content hash and swipe identity', () => {
    const source = {
        expectedContentHash: 'sha256-current',
        actualContentHash: 'sha256-current',
        expectedSwipeId: 1,
        actualSwipeId: 1,
    };
    assert.equal(matchesCurrentSource(source), true);
    assert.equal(matchesCurrentSource({ ...source, actualContentHash: 'sha256-edited' }), false);
    assert.equal(matchesCurrentSource({ ...source, actualSwipeId: 2 }), false);
    assert.equal(matchesCurrentSource({ ...source, expectedContentHash: null }), false);
    assert.equal(matchesCurrentSource({ ...source, actualSwipeId: null }), false);
});

test('dependency invalidation traverses long chains and cycles without duplicate work', () => {
    const records = [record('source', [{ chatId: 'chat-a', messageIndex: 2 }])];
    for (let i = 1; i <= 250; i++) {
        records.push(record(`node-${i}`, [{ recordId: i === 1 ? 'source' : `node-${i - 1}` }]));
    }
    records.push(record('cycle-a', [{ recordId: 'node-250' }, { recordId: 'cycle-b' }]));
    records.push(record('cycle-b', [{ recordId: 'cycle-a' }]));
    const invalidated = collectInvalidatedRecordIds(records, [
        { invalidatesSources: true, sourceChangeKind: 'message-range', messageIndex: 2 },
    ], { chatId: 'chat-a' });
    assert.equal(invalidated.size, 253);
    assert.equal(invalidated.has('node-250'), true);
    assert.equal(invalidated.has('cycle-a'), true);
    assert.equal(invalidated.has('cycle-b'), true);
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
    assert.equal(hasSourceInvalidations([
        { status: 'needs_review', reason: '聊天记录发生message_changed变化，相关记忆需要重新核对', detail: { eventArgsShape: ['number'] } },
    ]), true);
    assert.equal(hasSourceInvalidations([
        { status: 'resolved', invalidatesSources: true, messageIndex: 2 },
    ]), true);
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

test('source invalidation pending is scoped to its branch lineage and fork sequence', () => {
    const db = createDatabase('chat-a');
    applyOperations(db, 'chat-a', [
        { op: 'add_record', data: { recordType: 'event', proposition: 'parent evidence' } },
    ]);
    const parentRecordSeq = db.sequence;
    forkBranch(db, 'chat-a', 'child-before', 'fork before source edit');
    db.activeBranchId = 'main';
    forkBranch(db, 'chat-a', 'edited-branch', 'branch where edit happens');
    // The marker advances sequence even if no memory record was added.
    db.sequence += 1;
    db.pending.push({
        pendingId: 'edit-after-child-fork',
        branchId: 'edited-branch',
        invalidatesSources: true,
        invalidationSequence: db.sequence,
        messageIndex: 3,
        status: 'needs_review',
    });
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'edited-branch').length, 1);
    // A branch forked before the marker does not inherit a later source change.
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'child-before').length, 0);

    // A true sibling branch does not see a marker from edited-branch.
    db.activeBranchId = 'main';
    forkBranch(db, 'chat-a', 'sibling', 'sibling branch');
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'sibling').length, 0);

    // A descendant forked after the marker inherits it.
    db.activeBranchId = 'edited-branch';
    forkBranch(db, 'chat-a', 'descendant', 'descendant branch');
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'descendant').length, 1);
    assert.ok(parentRecordSeq < db.sequence);
});

test('source invalidation created after a fork does not leak into that earlier fork', () => {
    const db = createDatabase('chat-a');
    applyOperations(db, 'chat-a', [
        { op: 'add_record', data: { recordType: 'event', proposition: 'existing evidence' } },
    ]);
    forkBranch(db, 'chat-a', 'child', 'fork');
    // Simulate switching back to parent and editing after the child fork.
    db.activeBranchId = 'main';
    db.sequence += 1;
    db.pending.push({
        pendingId: 'late-parent-edit',
        branchId: 'main',
        invalidatesSources: true,
        invalidationSequence: db.sequence,
        messageIndex: 2,
        status: 'needs_review',
    });
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'child').length, 0);
    assert.equal(getBranchVisiblePending(db, 'chat-a', 'main').length, 1);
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


test('indexed range markers preserve per-marker sequence boundaries', () => {
    const records = [
        record('old-covered-range', [{ chatId: 'chat-a', messageIndex: 8 }], 4),
        record('newer-than-first-marker', [{ chatId: 'chat-a', messageIndex: 8 }], 5),
        record('covered-by-second-marker', [{ chatId: 'chat-a', messageIndex: 10 }], 6),
        record('newer-than-all-markers', [{ chatId: 'chat-a', messageIndex: 10 }], 7),
        record('before-all-ranges', [{ chatId: 'chat-a', messageIndex: 3 }], 4),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { invalidatesSources: true, sourceChangeKind: 'message-range', messageIndex: 5, invalidationSequence: 4 },
        { invalidatesSources: true, sourceChangeKind: 'message-range', messageIndex: 9, invalidationSequence: 6 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['covered-by-second-marker', 'old-covered-range']);
});

test('unknown-index invalidation preserves legacy source-reference scope', () => {
    const records = [
        record('indexed-ref', [{ chatId: 'chat-a', messageIndex: 1 }]),
        record('chat-only-ref', [{ chatId: 'chat-a' }]),
        record('dependency-only-ref', [{ recordId: 'historical-source' }]),
        record('other-chat', [{ chatId: 'chat-b', messageIndex: 1 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { invalidatesSources: true, sourceChangeKind: 'unknown-delete', messageIndex: null },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['chat-only-ref', 'indexed-ref']);
});

test('indexed swipe markers retain exact swipe and sequence behavior', () => {
    const records = [
        record('deleted-before-marker', [{ chatId: 'chat-a', messageIndex: 4, swipeId: 1 }], 3),
        record('deleted-after-marker', [{ chatId: 'chat-a', messageIndex: 4, swipeId: 1 }], 5),
        record('selected-old-swipe', [{ chatId: 'chat-a', messageIndex: 8, swipeId: 0 }], 6),
        record('selected-active-swipe', [{ chatId: 'chat-a', messageIndex: 8, swipeId: 2 }], 6),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { invalidatesSources: true, sourceChangeKind: 'swipe-deleted', messageIndex: 4, swipeId: 1, invalidationSequence: 3 },
        { invalidatesSources: true, sourceChangeKind: 'swipe-selected', messageIndex: 8, activeSwipeId: 2, invalidationSequence: 6 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated].sort(), ['deleted-before-marker', 'selected-old-swipe']);
});

test('incomplete swipe markers do not degrade into unknown-index deletion', () => {
    const records = [
        record('same-chat-source', [{ chatId: 'chat-a', messageIndex: 4, swipeId: 1 }]),
        record('other-chat-source', [{ chatId: 'chat-b', messageIndex: 4, swipeId: 1 }]),
    ];
    const invalidated = collectInvalidatedRecordIds(records, [
        { invalidatesSources: true, sourceChangeKind: 'swipe-deleted', messageIndex: null, swipeId: 1 },
        { invalidatesSources: true, sourceChangeKind: 'swipe-selected', messageIndex: null, activeSwipeId: 2 },
    ], { chatId: 'chat-a' });
    assert.deepEqual([...invalidated], []);
});

test('async message processing requires the same chat, message object, swipe, and clean text', () => {
    const message = { mes: '正文', swipe_id: 2 };
    const snapshot = {
        expectedChatId: 'chat-a',
        actualChatId: 'chat-a',
        expectedMessage: message,
        actualMessage: message,
        expectedSwipeId: 2,
        actualSwipeId: 2,
        expectedCleanText: '正文',
        actualCleanText: '正文',
    };
    assert.equal(matchesCurrentMessageSnapshot(snapshot), true);
    assert.equal(matchesCurrentMessageSnapshot({ ...snapshot, actualChatId: 'chat-b' }), false);
    assert.equal(matchesCurrentMessageSnapshot({ ...snapshot, actualMessage: { ...message } }), false);
    assert.equal(matchesCurrentMessageSnapshot({ ...snapshot, actualSwipeId: 1 }), false);
    assert.equal(matchesCurrentMessageSnapshot({ ...snapshot, actualCleanText: '编辑后的正文' }), false);
    assert.equal(matchesCurrentMessageSnapshot({ ...snapshot, expectedChatId: null, actualChatId: null }), false);
});


test('reuses invalidated-record views for unchanged source and marker identities', () => {
    const records = [record('keep'), record('drop'), record('also-keep')];
    const invalidated = new Set(['drop']);
    const first = withoutInvalidatedRecords(records, invalidated);
    const second = withoutInvalidatedRecords(records, invalidated);
    assert.equal(first, second);
    assert.deepEqual(first.map(item => item.recordId), ['keep', 'also-keep']);

    const changedInvalidation = new Set(['drop', 'also-keep']);
    const changed = withoutInvalidatedRecords(records, changedInvalidation);
    assert.notEqual(changed, first);
    assert.deepEqual(changed.map(item => item.recordId), ['keep']);
});
