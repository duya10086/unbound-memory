import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMemoryInjection } from '../protocol.js';

test('prompt distinguishes revoked historical evidence from unresolved links', () => {
    const records = [
        {
            recordType: 'event', recordId: 'event-old', logicalId: 'event-old',
            proposition: '苏曾在争执中替林承担责任', truthStatus: 'confirmed',
            visibility: 'reader_known', eventStatus: 'resolved', seq: 1,
        },
        {
            recordType: 'event', recordId: 'event-retraction', logicalId: 'event-old',
            proposition: '撤销旧事件', retracted: true, retracts: 'event-old',
            visibility: 'system_only', seq: 3,
        },
        {
            recordType: 'relation', recordId: 'relation-1', logicalId: 'relation-1',
            subjectId: '林', objectId: '苏',
            proposition: '林因此对苏心存感激，但仍有戒心',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'author_only', seq: 4,
            sourceRefs: [
                { recordId: 'event-old', role: 'evidence' },
                { recordId: 'missing-event', role: 'evidence' },
            ],
        },
    ];
    const prompt = buildMemoryInjection(records, [], { autoCapture: false });
    assert.match(prompt, /被标记为来源已撤销的关联只能作为历史记录/);
    assert.match(prompt, /event-old\(来源已撤销；苏曾在争执中替林承担责任\)/);
    assert.match(prompt, /missing-event\(未解析\)/);
});

test('prompt does not describe a retracted latest revision as current', () => {
    const prompt = buildMemoryInjection([
        { recordType: 'event', recordId: 'event-old', logicalId: 'same-event', proposition: '旧版起因', visibility: 'reader_known', eventStatus: 'resolved', seq: 1 },
        { recordType: 'event', recordId: 'event-new', logicalId: 'same-event', proposition: '修订起因', visibility: 'reader_known', eventStatus: 'resolved', seq: 2 },
        { recordType: 'event', recordId: 'event-new-retraction', retracted: true, retracts: 'event-new', seq: 3 },
        {
            recordType: 'relation', recordId: 'relation', logicalId: 'relation',
            subjectId: '林', objectId: '苏', proposition: '林仍记得那次争执',
            visibility: 'author_only', seq: 4,
            sourceRefs: [{ recordId: 'event-old', role: 'evidence' }],
        },
    ], [], { autoCapture: false });
    assert.match(prompt, /来源后来修订为event-new（event），但该修订已撤销；没有可用的新版本；旧版起因/);
});
