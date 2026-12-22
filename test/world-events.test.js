import test from 'node:test';
import assert from 'node:assert/strict';
import { projectWorldEvents } from '../modules/world-events.js';

const event = (overrides = {}) => ({
    recordType: 'event',
    recordId: 'event-1',
    logicalId: 'event-1',
    proposition: '城外商队正在集结',
    eventStatus: 'active',
    truthStatus: 'confirmed',
    visibility: 'reader_known',
    actorControl: 'world_autonomous',
    subjectId: '商队首领',
    objectId: '北城',
    location: '北城外',
    participants: ['商队首领', '守城官'],
    seq: 1,
    ...overrides,
});

test('projects planned, active, and paused world events with their participants and location', () => {
    const result = projectWorldEvents([
        event(),
        event({ recordId: 'planned', logicalId: 'planned', eventStatus: 'planned', seq: 2 }),
        event({ recordId: 'paused', logicalId: 'paused', eventStatus: 'paused', seq: 3 }),
        event({ recordId: 'resolved', logicalId: 'resolved', eventStatus: 'resolved', seq: 4 }),
        event({ recordId: 'cancelled', logicalId: 'cancelled', eventStatus: 'cancelled', seq: 5 }),
        event({ recordId: 'legacy', logicalId: 'legacy', eventStatus: undefined, seq: 6 }),
    ]);
    assert.deepEqual(result.map(item => item.eventStatus), ['active', 'planned', 'paused']);
    assert.equal(result[0].actorControl, 'world_autonomous');
    assert.equal(result[0].location, '北城外');
    assert.deepEqual(result[0].participants, ['商队首领', '守城官']);
});

test('latest hidden, expired, or retracted event versions do not reveal stale active events', () => {
    const old = event({ recordId: 'old', logicalId: 'same-event', seq: 1 });
    const hidden = event({ recordId: 'hidden', logicalId: 'same-event', visibility: 'system_only', seq: 2 });
    const expired = event({ recordId: 'expired', logicalId: 'same-event', expiresAt: '2020-01-01T00:00:00.000Z', seq: 2 });
    const latest = event({ recordId: 'latest', logicalId: 'same-event', seq: 2 });
    const tombstone = { recordType: 'event', recordId: 'tombstone', logicalId: 'same-event', retracted: true, retracts: 'latest', seq: 3 };
    assert.deepEqual(projectWorldEvents([old, hidden]), []);
    assert.deepEqual(projectWorldEvents([old, expired], { now: Date.parse('2026-12-21T00:00:00.000Z') }), []);
    assert.deepEqual(projectWorldEvents([old, latest, tombstone]), []);
});

test('resolves explicit event dependency links and marks later-retracted sources', () => {
    const result = projectWorldEvents([
        event({ recordId: 'cause', logicalId: 'cause', proposition: '守城官收到密报', eventStatus: 'resolved', seq: 1 }),
        event({
            recordId: 'effect', logicalId: 'effect', seq: 2,
            sourceRefs: [{ recordId: 'cause', role: 'caused_by' }, { recordId: 'missing', role: 'depends_on' }],
        }),
        { recordType: 'event', recordId: 'retract-cause', retracted: true, retracts: 'cause', seq: 3 },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].links[0].resolved, true);
    assert.equal(result[0].links[0].retracted, true);
    assert.equal(result[0].links[1].resolved, false);
});

test('an event superseded by a different record type leaves the world-event projection', () => {
    const old = event({ recordId: 'old-event', logicalId: 'shared-logical', seq: 1 });
    const replacement = {
        recordType: 'relation', recordId: 'new-relation', logicalId: 'shared-logical',
        proposition: '这条逻辑记录现在描述人物关系', visibility: 'author_only', seq: 2,
    };
    assert.deepEqual(projectWorldEvents([old, replacement]), []);
});

test('marks an event dependency as superseded without rewriting its historical target', () => {
    const result = projectWorldEvents([
        event({ recordId: 'cause-old', logicalId: 'cause-logical', proposition: '旧版起因', seq: 1 }),
        event({ recordId: 'cause-new', logicalId: 'cause-logical', proposition: '修订后的起因', seq: 2 }),
        event({ recordId: 'effect', logicalId: 'effect', sourceRefs: [{ recordId: 'cause-old', role: 'caused_by' }], seq: 3 }),
    ]);
    const link = result.find(item => item.recordId === 'effect').links[0];
    assert.equal(link.resolved, true);
    assert.equal(link.superseded, true);
    assert.equal(link.latestRecordId, 'cause-new');
    assert.equal(link.proposition, '旧版起因');
});

test('marks a superseding event dependency as withdrawn when its latest revision was retracted', () => {
    const result = projectWorldEvents([
        event({ recordId: 'cause-old', logicalId: 'cause-logical', proposition: '旧版起因', seq: 1 }),
        event({ recordId: 'cause-new', logicalId: 'cause-logical', proposition: '修订起因', seq: 2 }),
        { recordType: 'event', recordId: 'retract-cause-new', retracted: true, retracts: 'cause-new', seq: 3 },
        event({ recordId: 'effect', logicalId: 'effect', sourceRefs: [{ recordId: 'cause-old', role: 'caused_by' }], seq: 4 }),
    ]);
    const link = result.find(item => item.recordId === 'effect').links[0];
    assert.equal(link.superseded, true);
    assert.equal(link.latestRecordId, 'cause-new');
    assert.equal(link.latestRecordRetracted, true);
    assert.equal(link.sourceStatus, 'superseded_retracted');
});
