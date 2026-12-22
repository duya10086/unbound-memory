import test from 'node:test';
import assert from 'node:assert/strict';
import { projectKnowledgeTransfers } from '../modules/knowledge-flow.js';

const source = (overrides = {}) => ({
    recordType: 'knowledge',
    recordId: 'source-1',
    logicalId: 'source-1',
    subjectId: '苏',
    objectId: '北境经历',
    proposition: '苏亲眼见过北境的旧城',
    truthStatus: 'confirmed',
    knowledgeStatus: 'observed',
    visibility: 'character_scoped',
    sourceRefs: [{ messageIndex: 4 }],
    seq: 1,
    ...overrides,
});

const recipient = (overrides = {}) => ({
    recordType: 'knowledge',
    recordId: 'recipient-1',
    logicalId: 'recipient-1',
    subjectId: '林',
    objectId: '北境经历',
    proposition: '林听苏说她见过北境旧城',
    truthStatus: 'confirmed',
    knowledgeStatus: 'told',
    visibility: 'character_scoped',
    sourceRefs: [{ recordId: 'source-1', fromCharacterId: '苏', toCharacterId: '林', channel: 'told' }],
    seq: 2,
    ...overrides,
});

test('resolves only explicit character-to-character knowledge transfers', () => {
    const result = projectKnowledgeTransfers([source(), recipient()]);
    assert.equal(result.length, 1);
    assert.equal(result[0].fromCharacterId, '苏');
    assert.equal(result[0].toCharacterId, '林');
    assert.equal(result[0].channel, 'told');
    assert.equal(result[0].sourceRecordId, 'source-1');
    assert.equal(result[0].recipientRecordId, 'recipient-1');
});

test('does not mistake an ordinary chat source reference for a transfer', () => {
    const result = projectKnowledgeTransfers([
        source(),
        recipient({ sourceRefs: [{ chatId: 'chat-1', messageIndex: 12, swipeId: 0 }] }),
    ]);
    assert.deepEqual(result, []);
});

test('requires the referenced source to belong to the claimed sender', () => {
    const result = projectKnowledgeTransfers([
        source(),
        recipient({ sourceRefs: [{ recordId: 'source-1', fromCharacterId: '第三人', toCharacterId: '林', channel: 'told' }] }),
    ]);
    assert.deepEqual(result, []);
});

test('preserves conflicting rumor status instead of upgrading it during transmission', () => {
    const result = projectKnowledgeTransfers([
        source({ truthStatus: 'rumor', proposition: '苏听说北境旧城仍有人居住' }),
        recipient({ truthStatus: 'hypothesis', knowledgeStatus: 'inferred' }),
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].sourceTruthStatus, 'rumor');
    assert.equal(result[0].recipientTruthStatus, 'hypothesis');
    assert.equal(result[0].statusDiffers, true);
});

test('ignores unresolved, author-only, self, and expired transfer sources', () => {
    const result = projectKnowledgeTransfers([
        source({ visibility: 'author_only' }),
        recipient({ sourceRefs: [{ recordId: 'source-1', fromCharacterId: '苏', toCharacterId: '林', channel: 'told' }] }),
    ]);
    assert.deepEqual(result, []);
    const self = projectKnowledgeTransfers([
        source(),
        recipient({ subjectId: '苏', sourceRefs: [{ recordId: 'source-1', fromCharacterId: '苏', toCharacterId: '苏', channel: 'told' }] }),
    ]);
    assert.deepEqual(self, []);
});

test('marks a source knowledge record as later retracted without erasing the historical transfer', () => {
    const result = projectKnowledgeTransfers([
        source(),
        recipient(),
        { recordType: 'knowledge', recordId: 'retraction-1', logicalId: 'source-1', retracted: true, retracts: 'source-1', seq: 3 },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].sourceRetracted, true);
});

test('a latest hidden or expired knowledge version masks an older character-scoped transfer target', () => {
    const old = recipient({ recordId: 'old-recipient', logicalId: 'same-recipient', seq: 1 });
    const hidden = recipient({ recordId: 'hidden-recipient', logicalId: 'same-recipient', visibility: 'author_only', seq: 2 });
    const expired = recipient({ recordId: 'expired-recipient', logicalId: 'same-recipient', expiresAt: '2020-01-01T00:00:00.000Z', seq: 2 });
    assert.deepEqual(projectKnowledgeTransfers([source(), old, hidden]), []);
    assert.deepEqual(projectKnowledgeTransfers([source(), old, expired], { now: Date.parse('2026-12-21T00:00:00.000Z') }), []);
});

test('a character-scoped knowledge record superseded by another type is not a live transfer recipient', () => {
    const oldRecipient = recipient({ recordId: 'old-recipient', logicalId: 'shared-logical', seq: 2 });
    const replacement = {
        recordType: 'event', recordId: 'replacement-event', logicalId: 'shared-logical',
        proposition: '这条逻辑记录现在描述事件', visibility: 'author_only', seq: 3,
    };
    assert.deepEqual(projectKnowledgeTransfers([source(), oldRecipient, replacement]), []);
});

test('preserves the original transmitted belief while marking its source as superseded', () => {
    const original = source({ logicalId: 'sender-belief', recordId: 'source-1', seq: 1 });
    const revised = source({
        logicalId: 'sender-belief',
        recordId: 'source-2',
        proposition: '苏后来发现旧城早已荒废',
        truthStatus: 'confirmed',
        knowledgeStatus: 'observed',
        seq: 3,
    });
    const result = projectKnowledgeTransfers([original, recipient(), revised]);
    assert.equal(result.length, 1);
    assert.equal(result[0].sourceRecordId, 'source-1');
    assert.equal(result[0].sourceProposition, '苏亲眼见过北境的旧城');
    assert.equal(result[0].sourceSuperseded, true);
    assert.equal(result[0].sourceLatestRecordId, 'source-2');
    assert.equal(result[0].sourceRetracted, false);
});

test('distinguishes a retracted source from a superseded source', () => {
    const result = projectKnowledgeTransfers([
        source(),
        recipient(),
        { recordType: 'knowledge', recordId: 'retraction-1', logicalId: 'source-1', retracted: true, retracts: 'source-1', seq: 3 },
    ]);
    assert.equal(result[0].sourceRetracted, true);
    assert.equal(result[0].sourceSuperseded, false);
});

test('distinguishes a retracted latest revision from a retracted original transfer source', () => {
    const result = projectKnowledgeTransfers([
        source({ logicalId: 'sender-belief', recordId: 'source-old', seq: 1 }),
        recipient({ sourceRefs: [{ recordId: 'source-old', fromCharacterId: '苏', toCharacterId: '林', channel: 'told' }] }),
        source({ logicalId: 'sender-belief', recordId: 'source-new', proposition: '苏后来修正了说法', seq: 3 }),
        { recordType: 'knowledge', recordId: 'retract-new', retracted: true, retracts: 'source-new', seq: 4 },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].sourceRetracted, false);
    assert.equal(result[0].sourceSuperseded, true);
    assert.equal(result[0].sourceLatestRecordId, 'source-new');
    assert.equal(result[0].sourceLatestRetracted, true);
});
