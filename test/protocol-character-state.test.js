import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMemoryInjection } from '../protocol.js';
import { projectCharacterStates } from '../modules/character-state.js';

test('injects layered character states grouped by subject, not as a flat list', () => {
    const output = buildMemoryInjection([], [], {
        autoCapture: false,
        liveState: [
            { recordId: 'r1', logicalId: 'l1', recordType: 'state', subjectId: '林', stateLayer: 'stable', stateKey: '性格底色', stateValue: '外松内谨慎', truthStatus: 'confirmed', confidence: 0.9, knowledgeStatus: 'observed', seq: 1 },
            { recordId: 'r2', logicalId: 'l2', recordType: 'state', subjectId: '林', stateLayer: 'adaptive', stateKey: '对掌柜的态度', stateValue: '开始戒备', truthStatus: 'disputed', confidence: 0.7, knowledgeStatus: 'inferred', seq: 2 },
            { recordId: 'r3', logicalId: 'l3', recordType: 'state', subjectId: '苏', stateLayer: 'context', stateKey: '当前情绪', stateValue: '焦躁', truthStatus: 'confirmed', confidence: 0.8, knowledgeStatus: 'observed', seq: 3 },
        ],
    });
    assert.match(output, /【林】/);
    assert.match(output, /稳定性格与长期倾向/);
    assert.match(output, /适应性状态与关系变化/);
    assert.match(output, /【苏】/);
    assert.match(output, /当前情境状态/);
    assert.match(output, /disputed/);
});

test('does not inject system-only character state', () => {
    const output = buildMemoryInjection([], [], {
        autoCapture: false,
        liveState: [
            { recordId: 'secret', logicalId: 'secret', recordType: 'state', subjectId: '林', stateLayer: 'stable', stateKey: '秘密', stateValue: '不应出现', visibility: 'system_only', seq: 1 },
        ],
    });
    assert.doesNotMatch(output, /不应出现/);
});


test('live character-state projections are reused until the earliest expiry', () => {
    const records = [
        { recordId: 'stable', logicalId: 'stable', recordType: 'state', subjectId: '林', stateLayer: 'stable', stateKey: '底色', stateValue: '谨慎', seq: 1 },
        { recordId: 'temporary', logicalId: 'temporary', recordType: 'state', subjectId: '林', stateLayer: 'context', stateKey: '情绪', stateValue: '焦躁', expiresAt: '1970-01-01T00:00:00.150Z', seq: 2 },
    ];
    const first = projectCharacterStates(records, { currentProjection: true, now: 100 });
    const second = projectCharacterStates(records, { currentProjection: true, now: 149 });
    assert.equal(first, second);
    assert.equal(first[0].context.length, 1);

    const afterExpiry = projectCharacterStates(records, { currentProjection: true, now: 150 });
    assert.notEqual(afterExpiry, first);
    assert.equal(afterExpiry[0].context.length, 0);
    assert.equal(afterExpiry[0].stable.length, 1);
});

test('general character-state projections do not use the live-view cache', () => {
    const records = [
        { recordId: 'state', logicalId: 'state', recordType: 'state', subjectId: '林', stateLayer: 'stable', stateKey: '底色', stateValue: '谨慎', seq: 1 },
    ];
    const first = projectCharacterStates(records, { now: 100 });
    const second = projectCharacterStates(records, { now: 100 });
    assert.notEqual(first, second);
});
