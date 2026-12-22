import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectionContextRecords, createProjectionContextIndex, getCachedProjectionProvenanceIndex } from '../modules/projection-context.js';

test('expands only explicit references and includes later revisions and retractions', () => {
    const selected = [{
        recordId: 'recipient',
        sourceRefs: [{ recordId: 'source-old' }],
    }];
    const visible = [
        { recordId: 'unrelated', logicalId: 'unrelated', recordType: 'event' },
        { recordId: 'source-old', logicalId: 'source-logical', recordType: 'knowledge' },
        { recordId: 'source-new', logicalId: 'source-logical', recordType: 'event' },
        { recordId: 'source-retraction', logicalId: 'source-logical', recordType: 'knowledge', retracted: true, retracts: 'source-old' },
    ];

    const result = buildProjectionContextRecords(selected, visible);
    const ids = new Set(result.map(record => record.recordId));
    assert.deepEqual(ids, new Set(['recipient', 'source-old', 'source-new', 'source-retraction']));
    assert.equal(ids.has('unrelated'), false);
});

test('does not reintroduce records withheld by source invalidation', () => {
    const selected = [{ recordId: 'recipient', sourceRefs: [{ recordId: 'source' }] }];
    const visible = [
        { recordId: 'source', logicalId: 'source', recordType: 'knowledge' },
        { recordId: 'recipient', logicalId: 'recipient', recordType: 'knowledge' },
        { recordId: 'retraction', logicalId: 'source', recordType: 'knowledge', retracted: true, retracts: 'source' },
    ];
    const result = buildProjectionContextRecords(selected, visible, new Set(['source']));
    assert.deepEqual(result.map(record => record.recordId), ['recipient']);
});

test('uses only the supplied branch-visible record set', () => {
    const selected = [{ recordId: 'recipient', sourceRefs: [{ recordId: 'parent-only' }] }];
    const visibleChildRecords = [{ recordId: 'recipient', logicalId: 'recipient', recordType: 'knowledge' }];
    const result = buildProjectionContextRecords(selected, visibleChildRecords);
    assert.deepEqual(result.map(record => record.recordId), ['recipient']);
});


test('caches provenance indexes by branch projection and invalidation set identity', () => {
    const branchIndex = createProjectionContextIndex([
        { recordId: 'source', logicalId: 'source', recordType: 'knowledge' },
        { recordId: 'recipient', logicalId: 'recipient', recordType: 'knowledge' },
    ]);
    const noneInvalidated = new Set();
    const first = getCachedProjectionProvenanceIndex(branchIndex, noneInvalidated);
    const second = getCachedProjectionProvenanceIndex(branchIndex, noneInvalidated);
    assert.equal(first, second);
    assert.equal(first.byId.has('source'), true);

    const sourceInvalidated = new Set(['source']);
    const filtered = getCachedProjectionProvenanceIndex(branchIndex, sourceInvalidated);
    assert.notEqual(filtered, first);
    assert.equal(filtered.byId.has('source'), false);
    assert.equal(filtered.byId.has('recipient'), true);
    assert.equal(getCachedProjectionProvenanceIndex(branchIndex, sourceInvalidated), filtered);

    const nextBranch = createProjectionContextIndex(branchIndex.records);
    assert.notEqual(getCachedProjectionProvenanceIndex(nextBranch, noneInvalidated), first);
});
