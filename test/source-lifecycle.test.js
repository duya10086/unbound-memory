import test from 'node:test';
import assert from 'node:assert/strict';
import {
    filterRecordsByCurrentSources,
    filterRecordsAfterDirtyIndex,
    getEarliestDirtyMessageIndex,
    hasCapturedSourceTurn,
    isSourceRefCurrent,
    rebuildRecordProjection,
    appendSourceRevision,
    isUnselectedSwipeDeletion,
    canRebaseDeletedSwipe,
    resolveSourceSwipeId,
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
    db.ledger.push({
        role: 'user', messageIndex: 2, swipeId: null, contentHash: 'user-hash',
        source: 'chat_message_reference',
    });
    assert.equal(hasCapturedSourceTurn(db, {
        role: 'user', messageIndex: 2, swipeId: null, contentHash: 'user-hash',
    }), true);
});

test('journal replay rebuilds the record projection after an edited or deleted source', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            before: { recordId: 'before', proposition: '保留的早期事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0 }] },
            edited: { recordId: 'edited', proposition: '已编辑消息产生的旧事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }] },
            later: { recordId: 'later', proposition: '后续消息产生的事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'before', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 1, swipeId: 0 } },
            { seq: 2, operation: { op: 'add_record', data: { recordId: 'edited', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 2, swipeId: 0 } },
            { seq: 3, operation: { op: 'add_record', data: { recordId: 'later', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 4, swipeId: 0 } },
        ],
    };
    const chat = Array.from({ length: 5 }, (_, messageIndex) => ({ mes: 'message ' + messageIndex, swipe_id: 0 }));
    const result = rebuildRecordProjection(db, { chat, chatId: 'chat-a', dirtyIndex: 2 });
    assert.deepEqual(Object.keys(result.records), ['before']);
    assert.deepEqual(result.invalidRecordIds.sort(), ['edited', 'later']);
    assert.deepEqual(result.invalidJournalSequences, [2, 3]);
    assert.equal(Object.keys(db.records).length, 3, 'replay must not mutate the audit database');
});

test('journal replay invalidates dependent operations even when their own source is unchanged', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            base: { recordId: 'base', proposition: '原始事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0 }] },
            correction: { recordId: 'correction', proposition: '依赖原始事实的修正', supersedes: 'base', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'base', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 1, swipeId: 0 } },
            { seq: 2, operation: { op: 'supersede_record', data: { recordId: 'correction', supersedes: 'base', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 4, swipeId: 0 } },
        ],
    };
    const chat = Array.from({ length: 5 }, (_, messageIndex) => ({ mes: 'message ' + messageIndex, swipe_id: 0 }));
    const result = rebuildRecordProjection(db, { chat, chatId: 'chat-a', dirtyIndex: 1 });
    assert.deepEqual(result.records, {});
    assert.deepEqual(result.invalidRecordIds.sort(), ['base', 'correction']);
    assert.deepEqual(result.invalidJournalSequences, [1, 2]);
});

test('journal replay restores the selected swipe and excludes the alternate version', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            old: { recordId: 'old', proposition: '旧版本事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }] },
            current: { recordId: 'current', proposition: '当前版本事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 1 }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'old', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 2, swipeId: 0 } },
            { seq: 2, operation: { op: 'add_record', data: { recordId: 'current', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 1 }] } }, source: { chatId: 'chat-a', messageIndex: 2, swipeId: 1 } },
        ],
    };
    const chat = [{ mes: 'user' }, { mes: 'user' }, { mes: 'selected', swipe_id: 1 }];
    const result = rebuildRecordProjection(db, { chat, chatId: 'chat-a' });
    assert.deepEqual(Object.keys(result.records), ['current']);
    assert.equal(isSourceRefCurrent({ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }, chat, 'chat-a'), false);
});

test('journal replay keeps legacy records without journal entries and enforces session identity', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            legacy: { recordId: 'legacy', proposition: '旧版手工记录', sourceRefs: [] },
        },
        journal: [],
    };
    const result = rebuildRecordProjection(db, { chat: [], chatId: 'chat-a' });
    assert.deepEqual(Object.keys(result.records), ['legacy']);
    assert.throws(() => rebuildRecordProjection(db, { chat: [], chatId: 'chat-b' }), /会话隔离/);
});

test('content hash changes invalidate an edited source even when the swipe ID is unchanged', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            edited: { recordId: 'edited', proposition: '编辑前事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' }] },
            stable: { recordId: 'stable', proposition: '未变化事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0, contentHash: 'stable-hash' }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'edited', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' }] } }, source: { chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' } },
            { seq: 2, operation: { op: 'add_record', data: { recordId: 'stable', sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0, contentHash: 'stable-hash' }] } }, source: { chatId: 'chat-a', messageIndex: 2, swipeId: 0, contentHash: 'stable-hash' } },
        ],
    };
    const chat = [{ mes: 'user' }, { mes: 'edited text', swipe_id: 0 }, { mes: 'stable text', swipe_id: 0 }];
    const result = rebuildRecordProjection(db, {
        chat,
        chatId: 'chat-a',
        contentHashes: new Map([[1, 'new-hash'], [2, 'stable-hash']]),
    });
    assert.deepEqual(Object.keys(result.records), ['stable']);
    assert.deepEqual(result.invalidRecordIds, ['edited']);
});

test('retraction operations are invalidated when their target record was invalidated', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            target: { recordId: 'target', proposition: '旧事实', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' }] },
            tombstone: { recordId: 'tombstone', retracts: 'target', retracted: true, seq: 2, sourceRefs: [{ chatId: 'chat-a', messageIndex: 2, swipeId: 0 }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'target', sourceRefs: [{ chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' }] } }, source: { chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: 'old-hash' } },
            { seq: 2, operation: { op: 'retract_record', recordId: 'target' }, source: { chatId: 'chat-a', messageIndex: 2, swipeId: 0 } },
        ],
    };
    const chat = [{ mes: 'user' }, { mes: 'edited', swipe_id: 0 }, { mes: 'later', swipe_id: 0 }];
    const result = rebuildRecordProjection(db, {
        chat,
        chatId: 'chat-a',
        contentHashes: new Map([[1, 'changed']]),
    });
    assert.deepEqual(result.records, {});
    assert.deepEqual(result.invalidRecordIds.sort(), ['target', 'tombstone']);
    assert.deepEqual(result.invalidJournalSequences, [1, 2]);
});

test('context dependencies invalidate stale downstream memories but allow regenerated turns', () => {
    const db = {
        chatId: 'chat-a',
        records: {
            stale: { recordId: 'stale', proposition: '旧上下文下生成的结论', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0, contentHash: 'old-assistant' }] },
            regenerated: { recordId: 'regenerated', proposition: '新上下文下重新生成的结论', sourceRefs: [{ chatId: 'chat-a', messageIndex: 5, swipeId: 0, contentHash: 'new-assistant' }] },
        },
        journal: [
            {
                seq: 1,
                operation: { op: 'add_record', data: { recordId: 'stale', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0, contentHash: 'old-assistant' }] } },
                source: {
                    chatId: 'chat-a', messageIndex: 4, swipeId: 0, contentHash: 'old-assistant',
                    dependencies: [{ chatId: 'chat-a', messageIndex: 1, swipeId: null, contentHash: 'before-edit' }],
                },
            },
            {
                seq: 2,
                operation: { op: 'add_record', data: { recordId: 'regenerated', sourceRefs: [{ chatId: 'chat-a', messageIndex: 5, swipeId: 0, contentHash: 'new-assistant' }] } },
                source: {
                    chatId: 'chat-a', messageIndex: 5, swipeId: 0, contentHash: 'new-assistant',
                    dependencies: [{ chatId: 'chat-a', messageIndex: 1, swipeId: null, contentHash: 'after-edit' }],
                },
            },
        ],
    };
    const chat = Array.from({ length: 6 }, (_, index) => ({ mes: 'message ' + index, swipe_id: 0 }));
    const result = rebuildRecordProjection(db, {
        chat,
        chatId: 'chat-a',
        contentHashes: new Map([
            [1, 'after-edit'],
            [4, 'old-assistant'],
            [5, 'new-assistant'],
        ]),
    });
    assert.deepEqual(Object.keys(result.records), ['regenerated']);
    assert.deepEqual(result.invalidRecordIds, ['stale']);
    assert.deepEqual(result.invalidJournalSequences, [1]);
});

test('a newly captured source with an unavailable hash fails closed during recovery', () => {
    const source = { chatId: 'chat-a', messageIndex: 1, swipeId: 0, contentHash: null };
    const chat = [{ mes: 'user' }, { mes: 'edited', swipe_id: 0 }];
    assert.equal(isSourceRefCurrent(source, chat, 'chat-a', null, new Map([[1, 'current-hash']])), false);
});

test('source revision history keeps legacy downstream operations invalid after review while allowing new turns', () => {
    const db = {
        chatId: 'chat-a',
        sourceRevisions: [{ messageIndex: 1, sequence: 2, eventType: 'MESSAGE_EDITED' }],
        records: {
            old: { recordId: 'old', proposition: '旧版本下游结论', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] },
            old2: { recordId: 'old2', proposition: '另一条旧版本下游结论', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] },
            fresh: { recordId: 'fresh', proposition: '编辑后新生成结论', sourceRefs: [{ chatId: 'chat-a', messageIndex: 5, swipeId: 0 }] },
        },
        journal: [
            { seq: 1, operation: { op: 'add_record', data: { recordId: 'old', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 4, swipeId: 0 } },
            { seq: 2, operation: { op: 'add_record', data: { recordId: 'old2', sourceRefs: [{ chatId: 'chat-a', messageIndex: 4, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 4, swipeId: 0 } },
            { seq: 3, operation: { op: 'add_record', data: { recordId: 'fresh', sourceRefs: [{ chatId: 'chat-a', messageIndex: 5, swipeId: 0 }] } }, source: { chatId: 'chat-a', messageIndex: 5, swipeId: 0 } },
        ],
    };
    const chat = Array.from({ length: 6 }, (_, index) => ({ mes: 'message ' + index, swipe_id: 0 }));
    const result = rebuildRecordProjection(db, { chat, chatId: 'chat-a' });
    assert.deepEqual(Object.keys(result.records), ['fresh']);
    assert.deepEqual(result.invalidJournalSequences, [1, 2]);
});

test('source revision markers compact repeated edits at the same message index', () => {
    const db = { sourceRevisions: [
        { messageIndex: 2, sequence: 4, eventType: 'MESSAGE_UPDATED' },
        { messageIndex: 5, sequence: 6, eventType: 'MESSAGE_DELETED' },
    ] };
    appendSourceRevision(db, { messageIndex: 2, sequence: 9, eventType: 'MESSAGE_EDITED' });
    assert.deepEqual(db.sourceRevisions, [
        { messageIndex: 2, sequence: 9, eventType: 'MESSAGE_EDITED' },
        { messageIndex: 5, sequence: 6, eventType: 'MESSAGE_DELETED' },
    ]);
    appendSourceRevision(db, { messageIndex: 2, sequence: 8, eventType: 'older-event' });
    assert.equal(db.sourceRevisions.find(item => item.messageIndex === 2).sequence, 9);
});


test('only a swipe strictly after the captured version is ignored on deletion', () => {
    assert.equal(isUnselectedSwipeDeletion(3, 1), true);
    assert.equal(isUnselectedSwipeDeletion(1, 1), false);
    assert.equal(isUnselectedSwipeDeletion(0, 1), false);
    assert.equal(isUnselectedSwipeDeletion(3, null), false);
    assert.equal(isUnselectedSwipeDeletion(null, 1), false);
});


test('deleting an earlier alternate swipe creates a hash-proven index rebase', () => {
    const mapping = canRebaseDeletedSwipe({
        chatId: 'chat-a', messageIndex: 3, deletedSwipeId: 0,
        capturedSwipeId: 2, newSelectedSwipeId: 1,
        capturedContentHash: 'same-hash', selectedContentHash: 'same-hash',
    });
    assert.deepEqual(mapping, {
        kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 3,
        fromSwipeId: 2, toSwipeId: 1, contentHash: 'same-hash',
    });
});

test('swipe rebase rejects selected deletion, later deletion, missing hashes and mismatches', () => {
    const base = {
        chatId: 'chat-a', messageIndex: 3, deletedSwipeId: 0,
        capturedSwipeId: 2, newSelectedSwipeId: 1,
        capturedContentHash: 'same-hash', selectedContentHash: 'same-hash',
    };
    assert.equal(canRebaseDeletedSwipe({ ...base, deletedSwipeId: 2 }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, deletedSwipeId: 3 }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, selectedContentHash: 'different' }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, capturedContentHash: null }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, newSelectedSwipeId: 2 }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, chatId: null }), null);
    assert.equal(canRebaseDeletedSwipe({ ...base, messageIndex: null }), null);
});

test('multiple swipe deletions replay as an ordered index mapping', () => {
    const revisions = [
        { kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 3, sequence: 4, fromSwipeId: 3, toSwipeId: 2, contentHash: 'same' },
        { kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 3, sequence: 8, fromSwipeId: 2, toSwipeId: 1, contentHash: 'same' },
    ];
    const source = { chatId: 'chat-a', messageIndex: 3, swipeId: 3, contentHash: 'same' };
    assert.equal(resolveSourceSwipeId(source, 2, revisions), 1);
    assert.equal(resolveSourceSwipeId({ ...source, swipeId: 2 }, 5, revisions), 1);
    assert.equal(resolveSourceSwipeId(source, 9, revisions), 3);
    assert.equal(resolveSourceSwipeId({ ...source, contentHash: 'wrong' }, 2, revisions), 3);
    assert.equal(resolveSourceSwipeId({ ...source, chatId: 'chat-b' }, 2, revisions), 3);
    assert.equal(resolveSourceSwipeId({ ...source, messageIndex: 4 }, 2, revisions), 3);
});

test('journal replay applies swipe rebases without mutating immutable source references', () => {
    const source = { chatId: 'chat-a', messageIndex: 2, swipeId: 2, contentHash: 'same' };
    const db = {
        chatId: 'chat-a', sequence: 3,
        sourceRevisions: [{
            kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 2,
            sequence: 3, fromSwipeId: 2, toSwipeId: 1, contentHash: 'same',
        }],
        records: { kept: { recordId: 'kept', seq: 1, sourceRefs: [source] } },
        journal: [{
            seq: 1, operation: { op: 'add_record', data: { recordId: 'kept', sourceRefs: [source] } },
            source,
        }],
    };
    const chat = [{ mes: 'a' }, { mes: 'b' }, { mes: 'same selected text', swipe_id: 1 }];
    const result = rebuildRecordProjection(db, { chat, chatId: 'chat-a' });
    assert.deepEqual(Object.keys(result.records), ['kept']);
    assert.equal(db.journal[0].source.swipeId, 2);
    assert.equal(db.records.kept.sourceRefs[0].swipeId, 2);
});


test('swipe rebase revisions remain separate from edit quarantine revisions', () => {
    const db = { sourceRevisions: [] };
    appendSourceRevision(db, { messageIndex: 2, sequence: 4, eventType: 'MESSAGE_EDITED' });
    appendSourceRevision(db, {
        kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 2,
        sequence: 5, fromSwipeId: 1, toSwipeId: 0, contentHash: 'same',
    });
    assert.equal(db.sourceRevisions.length, 2);
    assert.equal(db.sourceRevisions.find(item => item.kind === 'swipe_rebase').fromSwipeId, 1);
    assert.equal(db.sourceRevisions.find(item => !item.kind).eventType, 'MESSAGE_EDITED');
});

test('captured source turn deduplication follows a verified swipe rebase', () => {
    const db = {
        chatId: 'chat-a',
        ledger: [{
            seq: 2, role: 'assistant', messageIndex: 3, swipeId: 2,
            contentHash: 'same', source: 'chat_message_reference:swipe',
        }],
        sourceRevisions: [{
            kind: 'swipe_rebase', chatId: 'chat-a', messageIndex: 3,
            sequence: 4, fromSwipeId: 2, toSwipeId: 1, contentHash: 'same',
        }],
    };
    assert.equal(hasCapturedSourceTurn(db, {
        role: 'assistant', messageIndex: 3, swipeId: 1, contentHash: 'same',
    }), true);
});
