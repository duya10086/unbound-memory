import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvenanceIndex, resolveProvenanceLink } from '../modules/provenance.js';

test('latest retracted revision is not described as a current valid source', () => {
    const index = createProvenanceIndex([
        { recordType: 'event', recordId: 'old', logicalId: 'same', proposition: '旧事实', visibility: 'reader_known', seq: 1 },
        { recordType: 'event', recordId: 'new', logicalId: 'same', proposition: '修订事实', visibility: 'reader_known', seq: 2 },
        { recordType: 'event', recordId: 'tombstone', retracted: true, retracts: 'new', seq: 3 },
    ]);
    const link = resolveProvenanceLink({ recordId: 'old', role: 'evidence' }, 'event', index);
    assert.equal(link.resolved, true);
    assert.equal(link.retracted, false);
    assert.equal(link.superseded, true);
    assert.equal(link.latestRecordId, 'new');
    assert.equal(link.latestRecordRetracted, true);
    assert.equal(link.sourceStatus, 'superseded_retracted');
});
