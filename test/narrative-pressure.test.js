import test from 'node:test';
import assert from 'node:assert/strict';
import { projectNarrativePressures } from '../modules/narrative-pressure.js';
import { createProvenanceIndex } from '../modules/provenance.js';
import { projectCharacterGoals } from '../modules/character-context.js';
import { projectWorldEvents } from '../modules/world-events.js';

test('surfaces only explicitly linked goal conflicts', () => {
    const result = projectNarrativePressures([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', objectId: '密信', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only', seq: 1,
            sourceRefs: [{ recordId: 'goal-b', role: 'conflicts_with' }],
        },
        {
            recordType: 'goal', recordId: 'goal-b', logicalId: 'goal-b',
            subjectId: '苏', objectId: '密信', proposition: '苏想拿到密信',
            goalStatus: 'active', visibility: 'author_only', seq: 2,
        },
        {
            recordType: 'goal', recordId: 'goal-c', logicalId: 'goal-c',
            subjectId: '周', objectId: '密信', proposition: '周想研究密信',
            goalStatus: 'active', visibility: 'author_only', seq: 3,
        },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].kind, 'goal_conflict');
    assert.equal(result[0].fromId, 'goal-a');
    assert.equal(result[0].toId, 'goal-b');
});

test('surfaces an active event that explicitly blocks a character goal', () => {
    const result = projectNarrativePressures([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', proposition: '林想离开北城',
            goalStatus: 'active', visibility: 'author_only', seq: 1,
        },
        {
            recordType: 'event', recordId: 'event-a', logicalId: 'event-a',
            proposition: '北城城门因戒严关闭',
            eventStatus: 'active', visibility: 'reader_known',
            sourceRefs: [{ recordId: 'goal-a', role: 'blocks_goal' }], seq: 2,
        },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].kind, 'event_blocks_goal');
    assert.equal(result[0].fromId, 'event-a');
    assert.equal(result[0].toId, 'goal-a');
});

test('does not infer pressure from matching targets or unresolved references', () => {
    const result = projectNarrativePressures([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', objectId: '密信', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only', seq: 1,
        },
        {
            recordType: 'goal', recordId: 'goal-b', logicalId: 'goal-b',
            subjectId: '苏', objectId: '密信', proposition: '苏想拿到密信',
            goalStatus: 'active', visibility: 'author_only', seq: 2,
            sourceRefs: [{ recordId: 'missing-goal', role: 'conflicts_with' }],
        },
    ]);
    assert.deepEqual(result, []);
});


test('shared projection index and precomputed goal/event projections preserve pressure output', () => {
    const records = [
        {
            recordType: 'goal', recordId: 'shared-goal-a', logicalId: 'shared-goal-a',
            subjectId: '林', proposition: '林想保护密信', goalStatus: 'active',
            visibility: 'author_only', seq: 1,
            sourceRefs: [{ recordId: 'shared-goal-b', role: 'conflicts_with' }],
        },
        {
            recordType: 'goal', recordId: 'shared-goal-b', logicalId: 'shared-goal-b',
            subjectId: '苏', proposition: '苏想拿到密信', goalStatus: 'active',
            visibility: 'author_only', seq: 2,
        },
        {
            recordType: 'event', recordId: 'shared-event-a', logicalId: 'shared-event-a',
            proposition: '城门戒严', eventStatus: 'active', visibility: 'reader_known',
            sourceRefs: [{ recordId: 'shared-goal-a', role: 'blocks_goal' }], seq: 3,
        },
    ];
    const expected = projectNarrativePressures(records);
    const provenanceIndex = createProvenanceIndex(records);
    const goalsByCharacter = projectCharacterGoals(records, { provenanceIndex });
    const worldEvents = projectWorldEvents(records, { provenanceIndex });
    const actual = projectNarrativePressures(records, {
        provenanceIndex, goalsByCharacter, worldEvents,
    });
    assert.deepEqual(actual, expected);
});
