import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCharacterGoals, projectCharacterKnowledge, projectCharacterRelations } from '../modules/character-context.js';

const relation = (overrides = {}) => ({
    recordType: 'relation',
    recordId: 'rel-1',
    logicalId: 'rel-a-b',
    subjectId: '林',
    objectId: '苏',
    proposition: '林欣赏苏的能力，但对她有所戒备',
    truthStatus: 'confirmed',
    knowledgeStatus: 'observed',
    visibility: 'author_only',
    confidence: 0.8,
    sourceRefs: [{ messageIndex: 12 }],
    seq: 1,
    ...overrides,
});

const knowledge = (overrides = {}) => ({
    recordType: 'knowledge',
    recordId: 'know-1',
    logicalId: 'know-secret',
    subjectId: '林',
    objectId: '秘密',
    proposition: '林听说苏曾经去过北境',
    truthStatus: 'rumor',
    knowledgeStatus: 'told',
    visibility: 'character_scoped',
    confidence: 0.45,
    sourceRefs: [{ messageIndex: 18 }],
    seq: 2,
    ...overrides,
});

test('keeps relationship direction independent and never synthesizes the reverse edge', () => {
    const result = projectCharacterRelations([relation()]);
    assert.equal(result.length, 1);
    assert.equal(result[0].fromCharacterId, '林');
    assert.equal(result[0].toCharacterId, '苏');
    assert.equal(result.some(item => item.fromCharacterId === '苏' && item.toCharacterId === '林'), false);
});

test('keeps the latest relationship revision and filters retracted, expired, and system-only records', () => {
    const result = projectCharacterRelations([
        relation({ recordId: 'old', seq: 1 }),
        relation({ recordId: 'new', proposition: '林开始信任苏', seq: 3 }),
        relation({ recordId: 'expired', logicalId: 'expired', expiresAt: '2020-01-01T00:00:00.000Z' }),
        relation({ recordId: 'private', logicalId: 'private', visibility: 'system_only' }),
        { recordType: 'relation', recordId: 'tombstone', logicalId: 'old', retracted: true, retracts: 'old', seq: 4 },
    ], { now: Date.parse('2026-12-21T00:00:00.000Z') });
    assert.equal(result.length, 1);
    assert.equal(result[0].recordId, 'new');
    assert.equal(result[0].proposition, '林开始信任苏');
});

test('groups knowledge by the character who knows it and preserves rumor/source metadata', () => {
    const result = projectCharacterKnowledge([
        knowledge(),
        knowledge({ recordId: 'know-2', logicalId: 'know-other', subjectId: '苏', objectId: '林', truthStatus: 'hypothesis', knowledgeStatus: 'guessed', proposition: '苏怀疑林隐瞒了某事', seq: 3 }),
    ]);
    assert.equal(result.length, 2);
    const lin = result.find(item => item.characterId === '林');
    assert.equal(lin.knownItems[0].truthStatus, 'rumor');
    assert.equal(lin.knownItems[0].knowledgeStatus, 'told');
    assert.deepEqual(lin.knownItems[0].sourceRefs, [{ messageIndex: 18 }]);
});

test('does not promote rumors or guesses and ignores knowledge without a knower or character scope', () => {
    const result = projectCharacterKnowledge([
        knowledge({ truthStatus: 'rumor', knowledgeStatus: 'told' }),
        knowledge({ recordId: 'guess', logicalId: 'guess', truthStatus: 'hypothesis', knowledgeStatus: 'guessed', seq: 3 }),
        knowledge({ recordId: 'no-knower', logicalId: 'no-knower', subjectId: null, seq: 4 }),
        knowledge({ recordId: 'author-only', logicalId: 'author-only', visibility: 'author_only', seq: 5 }),
    ]);
    const items = result[0].knownItems;
    assert.deepEqual(items.map(item => item.truthStatus), ['rumor', 'hypothesis']);
    assert.deepEqual(items.map(item => item.knowledgeStatus), ['told', 'guessed']);
});

test('does not mutate source records and honors superseded logical records', () => {
    const old = relation({ recordId: 'old', seq: 1 });
    const current = relation({ recordId: 'current', proposition: '林已不再信任苏', seq: 2 });
    const result = projectCharacterRelations([old, current]);
    assert.equal(result.length, 1);
    assert.equal(result[0].recordId, 'current');
    assert.equal(old.recordId, 'old');
});

test('resolves relationship evidence only to explicit event record references', () => {
    const result = projectCharacterRelations([
        {
            recordType: 'event', recordId: 'event-1', logicalId: 'event-1',
            proposition: '苏在争执中替林承担了责任',
            truthStatus: 'confirmed', actorControl: 'ai_authored',
            visibility: 'reader_known', seq: 1,
        },
        relation({
            sourceRefs: [
                { recordId: 'event-1', role: 'caused_by' },
                { chatId: 'chat-1', messageIndex: 12, swipeId: 0 },
                { recordId: 'missing-event', role: 'evidence' },
            ],
        }),
    ]);
    assert.equal(result[0].evidence.length, 2);
    assert.equal(result[0].evidence[0].resolved, true);
    assert.equal(result[0].evidence[0].proposition, '苏在争执中替林承担了责任');
    assert.equal(result[0].evidence[1].resolved, false);
});

test('does not treat non-event or system-only records as relationship evidence', () => {
    const result = projectCharacterRelations([
        { recordType: 'knowledge', recordId: 'knowledge-1', proposition: '私下消息', visibility: 'character_scoped' },
        { recordType: 'event', recordId: 'hidden-event', proposition: '内部事件', visibility: 'system_only' },
        relation({ sourceRefs: [
            { recordId: 'knowledge-1', role: 'evidence' },
            { recordId: 'hidden-event', role: 'caused_by' },
        ] }),
    ]);
    assert.equal(result[0].evidence.every(item => !item.resolved), true);
});

test('keeps a retracted event link but marks it as retracted evidence', () => {
    const result = projectCharacterRelations([
        {
            recordType: 'event', recordId: 'event-1', logicalId: 'event-1',
            proposition: '据说苏曾经背叛林',
            truthStatus: 'rumor', visibility: 'reader_known', seq: 1,
        },
        { recordType: 'event', recordId: 'retract-1', logicalId: 'event-1', retracted: true, retracts: 'event-1', seq: 3 },
        relation({ sourceRefs: [{ recordId: 'event-1', role: 'evidence' }], seq: 4 }),
    ]);
    assert.equal(result[0].evidence[0].resolved, true);
    assert.equal(result[0].evidence[0].retracted, true);
    assert.equal(result[0].evidence[0].truthStatus, 'rumor');
});

test('latest hidden or expired relationship and knowledge versions do not reveal older versions', () => {
    const oldRelation = relation({ recordId: 'old-rel', logicalId: 'same-rel', seq: 1 });
    const hiddenRelation = relation({ recordId: 'hidden-rel', logicalId: 'same-rel', visibility: 'system_only', seq: 2 });
    const oldKnowledge = knowledge({ recordId: 'old-know', logicalId: 'same-know', seq: 1 });
    const hiddenKnowledge = knowledge({ recordId: 'hidden-know', logicalId: 'same-know', visibility: 'system_only', seq: 2 });
    const expiredKnowledge = knowledge({ recordId: 'expired-know', logicalId: 'same-know', expiresAt: '2020-01-01T00:00:00.000Z', seq: 2 });
    assert.deepEqual(projectCharacterRelations([oldRelation, hiddenRelation]), []);
    assert.deepEqual(projectCharacterKnowledge([oldKnowledge, hiddenKnowledge]), []);
    assert.deepEqual(projectCharacterKnowledge([oldKnowledge, expiredKnowledge], { now: Date.parse('2026-12-21T00:00:00.000Z') }), []);
});

test('groups active character goals by owner and excludes completed or abandoned goals', () => {
    const goals = projectCharacterGoals([
        {
            recordType: 'goal', recordId: 'g1', logicalId: 'g1',
            subjectId: '苏', objectId: '失踪的哥哥',
            proposition: '苏想找到哥哥，但不愿暴露家族秘密',
            goalStatus: 'active', truthStatus: 'plan',
            visibility: 'author_only', actorControl: 'ai_authored', seq: 1,
        },
        {
            recordType: 'goal', recordId: 'g2', logicalId: 'g2',
            subjectId: '林', objectId: '密信',
            proposition: '林想弄清密信的来历',
            goalStatus: 'blocked', truthStatus: 'plan',
            visibility: 'author_only', seq: 2,
        },
        {
            recordType: 'goal', recordId: 'g3', logicalId: 'g3',
            subjectId: '苏', proposition: '苏已找到哥哥',
            goalStatus: 'completed', truthStatus: 'confirmed', seq: 3,
        },
    ]);
    assert.equal(goals.length, 2);
    assert.equal(goals.find(x => x.characterId === '苏').goals[0].goalStatus, 'active');
    assert.equal(goals.find(x => x.characterId === '苏').goals[0].actorControl, 'ai_authored');
    assert.equal(goals.find(x => x.characterId === '林').goals[0].goalStatus, 'blocked');
});

test('latest hidden, expired, or retracted goal versions do not reveal stale active goals', () => {
    const old = { recordType: 'goal', recordId: 'old', logicalId: 'same-goal', subjectId: '苏', proposition: '寻找哥哥', goalStatus: 'active', visibility: 'author_only', seq: 1 };
    const hidden = { ...old, recordId: 'hidden', visibility: 'system_only', seq: 2 };
    const expired = { ...old, recordId: 'expired', expiresAt: '2020-01-01T00:00:00.000Z', seq: 2 };
    const latest = { ...old, recordId: 'latest', seq: 2 };
    const tombstone = { recordType: 'goal', recordId: 'tombstone', retracted: true, retracts: 'latest', seq: 3 };
    assert.deepEqual(projectCharacterGoals([old, hidden]), []);
    assert.deepEqual(projectCharacterGoals([old, expired], { now: Date.parse('2026-12-21T00:00:00.000Z') }), []);
    assert.deepEqual(projectCharacterGoals([old, latest, tombstone]), []);
});

test('resolves explicit goal conflict and dependency links without inferring unlisted links', () => {
    const result = projectCharacterGoals([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only', seq: 1,
            sourceRefs: [{ recordId: 'goal-b', role: 'conflicts_with' }, { recordId: 'missing-goal', role: 'depends_on' }],
        },
        {
            recordType: 'goal', recordId: 'goal-b', logicalId: 'goal-b',
            subjectId: '苏', proposition: '苏想拿到密信',
            goalStatus: 'blocked', visibility: 'author_only', seq: 2,
        },
    ]);
    const links = result.find(item => item.characterId === '林').goals[0].links;
    assert.equal(links[0].resolved, true);
    assert.equal(links[0].role, 'conflicts_with');
    assert.equal(links[0].goalStatus, 'blocked');
    assert.equal(links[1].resolved, false);
    assert.equal(links.length, 2);
});

test('a relationship or knowledge record superseded by another type leaves its specialized projection', () => {
    const records = [
        relation({ recordId: 'old-relation', logicalId: 'relation-logical', seq: 1 }),
        { recordType: 'event', recordId: 'new-event', logicalId: 'relation-logical', proposition: '关系记录已改为事件', visibility: 'author_only', seq: 2 },
        knowledge({ recordId: 'old-knowledge', logicalId: 'knowledge-logical', seq: 3 }),
        { recordType: 'event', recordId: 'knowledge-event', logicalId: 'knowledge-logical', proposition: '认知记录已改为事件', visibility: 'author_only', seq: 4 },
    ];
    assert.deepEqual(projectCharacterRelations(records), []);
    assert.deepEqual(projectCharacterKnowledge(records), []);
});

test('marks historical evidence and goal links when their exact source was superseded', () => {
    const relations = projectCharacterRelations([
        { recordType: 'event', recordId: 'event-old', logicalId: 'event-logical', proposition: '旧版事件描述', visibility: 'reader_known', seq: 1 },
        { recordType: 'event', recordId: 'event-new', logicalId: 'event-logical', proposition: '修订后的事件描述', visibility: 'reader_known', seq: 2 },
        relation({ sourceRefs: [{ recordId: 'event-old', role: 'evidence' }], seq: 3 }),
    ]);
    assert.equal(relations[0].evidence[0].resolved, true);
    assert.equal(relations[0].evidence[0].superseded, true);
    assert.equal(relations[0].evidence[0].latestRecordId, 'event-new');
    assert.equal(relations[0].evidence[0].proposition, '旧版事件描述');

    const goals = projectCharacterGoals([
        { recordType: 'goal', recordId: 'goal-old', logicalId: 'goal-logical', subjectId: '苏', proposition: '旧目标', goalStatus: 'active', visibility: 'author_only', seq: 1 },
        { recordType: 'goal', recordId: 'goal-new', logicalId: 'goal-logical', subjectId: '苏', proposition: '修订目标', goalStatus: 'blocked', visibility: 'author_only', seq: 2 },
        { recordType: 'goal', recordId: 'goal-owner', logicalId: 'goal-owner', subjectId: '林', proposition: '保护密信', goalStatus: 'active', visibility: 'author_only', seq: 3, sourceRefs: [{ recordId: 'goal-old', role: 'depends_on' }] },
    ]);
    const link = goals.find(character => character.characterId === '林').goals[0].links[0];
    assert.equal(link.resolved, true);
    assert.equal(link.superseded, true);
    assert.equal(link.latestRecordId, 'goal-new');
    assert.equal(link.goalStatus, 'active');
});

test('marks a superseding event revision as withdrawn when that latest revision was retracted', () => {
    const result = projectCharacterRelations([
        { recordType: 'event', recordId: 'event-old', logicalId: 'event-logical', proposition: '旧版事实', visibility: 'reader_known', seq: 1 },
        { recordType: 'event', recordId: 'event-new', logicalId: 'event-logical', proposition: '后来修订的事实', visibility: 'reader_known', seq: 2 },
        { recordType: 'event', recordId: 'retract-new', retracted: true, retracts: 'event-new', seq: 3 },
        relation({ sourceRefs: [{ recordId: 'event-old', role: 'evidence' }], seq: 4 }),
    ]);
    const link = result[0].evidence[0];
    assert.equal(link.retracted, false);
    assert.equal(link.superseded, true);
    assert.equal(link.latestRecordId, 'event-new');
    assert.equal(link.latestRecordRetracted, true);
    assert.equal(link.sourceStatus, 'superseded_retracted');
});
