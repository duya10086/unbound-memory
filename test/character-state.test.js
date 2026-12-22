import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCharacterStates } from '../modules/character-state.js';

const state = (overrides = {}) => ({
    recordType: 'state',
    recordId: 'r1',
    logicalId: 'l1',
    subjectId: '林',
    proposition: '林暂时信任掌柜',
    stateLayer: 'adaptive',
    stateKey: '对掌柜的信任',
    stateValue: '暂时信任掌柜，但仍保留戒心',
    truthStatus: 'confirmed',
    confidence: 0.8,
    sourceRefs: [{ messageIndex: 12 }],
    seq: 1,
    ...overrides,
});

test('groups state records by character and separates the three layers', () => {
    const result = projectCharacterStates([
        state({ recordId: 'stable', logicalId: 'stable', stateLayer: 'stable', stateKey: '性格底色', seq: 1 }),
        state({ recordId: 'adaptive', logicalId: 'adaptive', stateLayer: 'adaptive', seq: 2 }),
        state({ recordId: 'context', logicalId: 'context', stateLayer: 'context', subjectId: '苏', seq: 3 }),
    ]);
    assert.equal(result.length, 2);
    assert.equal(result.find(x => x.characterId === '林').stable.length, 1);
    assert.equal(result.find(x => x.characterId === '林').adaptive.length, 1);
    assert.equal(result.find(x => x.characterId === '苏').context.length, 1);
});

test('keeps only the latest version of a logical state without mutating source records', () => {
    const oldRecord = state({ recordId: 'old', seq: 1 });
    const newRecord = state({ recordId: 'new', stateValue: '开始怀疑掌柜', seq: 4 });
    const result = projectCharacterStates([oldRecord, newRecord]);
    assert.equal(result[0].adaptive.length, 1);
    assert.equal(result[0].adaptive[0].recordId, 'new');
    assert.equal(oldRecord.recordId, 'old');
});

test('filters expired contextual states and retains records with unknown expiry', () => {
    const result = projectCharacterStates([
        state({ recordId: 'expired', expiresAt: '2020-01-01T00:00:00.000Z' }),
        state({ recordId: 'active', logicalId: 'active', expiresAt: '2035-01-01T00:00:00.000Z' }),
        state({ recordId: 'no-expiry', logicalId: 'no-expiry', expiresAt: null }),
    ], { now: Date.parse('2026-12-21T00:00:00.000Z') });
    assert.deepEqual(result[0].adaptive.map(x => x.recordId), ['active', 'no-expiry']);
});

test('does not project retracted, non-state, or missing-ID records', () => {
    const result = projectCharacterStates([
        state({ recordId: 'retracted', retracted: true }),
        state({ recordId: 'event', recordType: 'event', logicalId: 'event' }),
        state({ recordId: null, logicalId: null }),
    ]);
    assert.deepEqual(result, []);
});

test('preserves source refs and marks legacy state records as unclassified', () => {
    const result = projectCharacterStates([state({ stateLayer: undefined, stateKey: undefined })]);
    assert.equal(result[0].unclassified[0].stateKey, '未分类状态');
    assert.deepEqual(result[0].unclassified[0].sourceRefs, [{ messageIndex: 12 }]);
});

test('does not resurrect an older state when the latest version expires, is hidden, or is retracted', () => {
    const base = state({ recordId: 'old', logicalId: 'same-state', seq: 1 });
    const expired = state({ recordId: 'expired', logicalId: 'same-state', expiresAt: '2020-01-01T00:00:00.000Z', seq: 2 });
    const hidden = state({ recordId: 'hidden', logicalId: 'same-state', visibility: 'system_only', seq: 2 });
    const retracted = state({ recordId: 'new', logicalId: 'same-state', seq: 2 });
    const tombstone = { recordType: 'state', recordId: 'tombstone', logicalId: 'same-state', retracted: true, retracts: 'new', seq: 3 };
    assert.deepEqual(projectCharacterStates([base, expired], { now: Date.parse('2026-12-21T00:00:00.000Z') }), []);
    assert.deepEqual(projectCharacterStates([base, hidden]), []);
    assert.deepEqual(projectCharacterStates([base, retracted, tombstone]), []);
});


test('a state superseded by another record type leaves the character-state projection', () => {
    const oldState = state({ recordId: 'old-state', logicalId: 'shared-logical', seq: 1 });
    const replacement = {
        recordType: 'event', recordId: 'replacement-event', logicalId: 'shared-logical',
        proposition: '这条逻辑记录现在描述事件', visibility: 'author_only', seq: 2,
    };
    assert.deepEqual(projectCharacterStates([oldState, replacement]), []);
});


test('current live-state projection skips redundant version resolution without changing output', () => {
    const current = [
        state({ recordId: 'current-a', logicalId: 'logical-a', seq: 4 }),
        state({ recordId: 'current-b', logicalId: 'logical-b', subjectId: '苏', stateLayer: 'stable', seq: 7 }),
    ];
    const regular = projectCharacterStates(current, { now: Date.parse('2026-12-21T00:00:00.000Z') });
    const optimized = projectCharacterStates(current, {
        now: Date.parse('2026-12-21T00:00:00.000Z'),
        currentProjection: true,
    });
    assert.deepEqual(optimized, regular);
});
