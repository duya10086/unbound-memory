import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMemoryInjection } from '../protocol.js';

test('injects directional relationships and knowledge under the correct character', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'relation', recordId: 'r1', logicalId: 'r1',
            subjectId: '林', objectId: '苏',
            proposition: '林欣赏苏的能力，但对她仍有戒心',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'author_only', confidence: 0.85, seq: 1,
        },
        {
            recordType: 'knowledge', recordId: 'k1', logicalId: 'k1',
            subjectId: '林', objectId: '北境经历',
            proposition: '林听说苏曾经去过北境',
            truthStatus: 'rumor', knowledgeStatus: 'told',
            visibility: 'character_scoped', confidence: 0.45, seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /林 → 苏/);
    assert.match(injection, /知情者:林/);
    assert.match(injection, /真伪:rumor/);
    assert.match(injection, /来源方式:told/);
    assert.match(injection, /没有反向记录就不能推断/);
});

test('injects only explicitly sourced knowledge transfer paths', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'knowledge', recordId: 'source-1', logicalId: 'source-1',
            subjectId: '苏', objectId: '北境经历',
            proposition: '苏亲眼见过北境旧城',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'character_scoped', seq: 1,
        },
        {
            recordType: 'knowledge', recordId: 'recipient-1', logicalId: 'recipient-1',
            subjectId: '林', objectId: '北境经历',
            proposition: '林听苏说她见过北境旧城',
            truthStatus: 'rumor', knowledgeStatus: 'told',
            visibility: 'character_scoped',
            sourceRefs: [{ recordId: 'source-1', fromCharacterId: '苏', toCharacterId: '林', channel: 'told' }],
            seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /已记录的信息传播路径/);
    assert.match(injection, /苏 → 林/);
    assert.match(injection, /传播前:confirmed\/传播后:rumor/);
});

test('injects explicit event evidence alongside directional relationships', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'event', recordId: 'event-1', logicalId: 'event-1',
            proposition: '苏在争执中替林承担了责任',
            truthStatus: 'confirmed', visibility: 'reader_known', seq: 1,
        },
        {
            recordType: 'relation', recordId: 'relation-1', logicalId: 'relation-1',
            subjectId: '林', objectId: '苏',
            proposition: '林对苏多了一份信任',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'author_only', confidence: 0.8,
            sourceRefs: [{ recordId: 'event-1', role: 'caused_by' }],
            seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /事件依据:caused_by:event-1/);
    assert.match(injection, /苏在争执中替林承担了责任/);
});

test('does not duplicate relation, knowledge, or state records across prompt sections', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'relation', recordId: 'r1', logicalId: 'rel-1',
            subjectId: '林', objectId: '苏', proposition: '林开始信任苏',
            truthStatus: 'confirmed', visibility: 'author_only', seq: 1,
        },
        {
            recordType: 'knowledge', recordId: 'k1', logicalId: 'know-1',
            subjectId: '林', objectId: '密信', proposition: '林看过密信',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'character_scoped', seq: 2,
        },
        {
            recordType: 'state', recordId: 's1', logicalId: 'state-1',
            subjectId: '林', stateLayer: 'adaptive', stateKey: '对苏的态度',
            stateValue: '开始信任苏', proposition: '林开始信任苏',
            truthStatus: 'confirmed', visibility: 'author_only', seq: 3,
        },
    ], [], {
        autoCapture: false,
        liveState: [{
            recordType: 'state', recordId: 's1', logicalId: 'state-1',
            subjectId: '林', stateLayer: 'adaptive', stateKey: '对苏的态度',
            stateValue: '开始信任苏', proposition: '林开始信任苏',
            truthStatus: 'confirmed', visibility: 'author_only', seq: 3,
        }],
    });
    for (const id of ['r1', 'k1', 's1']) {
        assert.equal((injection.match(new RegExp(`ID:${id}\\b`, 'g')) ?? []).length, 1);
    }
});

test('retains actor control labels in specialized context instead of losing them during deduplication', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'relation', recordId: 'r-user', logicalId: 'r-user',
            subjectId: '林', objectId: '苏', proposition: '林决定暂时信任苏',
            truthStatus: 'confirmed', visibility: 'author_only',
            actorControl: 'user_directed', seq: 1,
        },
        {
            recordType: 'knowledge', recordId: 'k-ai', logicalId: 'k-ai',
            subjectId: '林', objectId: '密信', proposition: '林亲眼看过密信',
            truthStatus: 'confirmed', knowledgeStatus: 'observed',
            visibility: 'character_scoped', actorControl: 'ai_authored', seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /控制:user_directed/);
    assert.match(injection, /控制:ai_authored/);
});

test('prioritizes structured relationship context over lower-priority generic records under a tight budget', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'event', recordId: 'long-event', logicalId: 'long-event',
            proposition: '背景事件'.repeat(500),
            truthStatus: 'confirmed', visibility: 'reader_known', seq: 1,
        },
        {
            recordType: 'relation', recordId: 'important-relation', logicalId: 'important-relation',
            subjectId: '林', objectId: '苏', proposition: '林开始信任苏',
            truthStatus: 'confirmed', visibility: 'author_only', seq: 2,
        },
    ], [], { autoCapture: false, maxChars: 900 });
    assert.match(injection, /important-relation/);
    assert.doesNotMatch(injection, /long-event/);
});

test('injects current goals by character and avoids duplicating them in generic retrieval', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'goal', recordId: 'goal-su', logicalId: 'goal-su',
            subjectId: '苏', objectId: '失踪的哥哥',
            proposition: '苏想找到哥哥，但不愿暴露家族秘密',
            goalStatus: 'active', truthStatus: 'plan',
            visibility: 'author_only', actorControl: 'ai_authored', seq: 1,
        },
        {
            recordType: 'goal', recordId: 'goal-lin', logicalId: 'goal-lin',
            subjectId: '林', objectId: '密信',
            proposition: '林想查清密信的来历',
            goalStatus: 'blocked', truthStatus: 'plan',
            visibility: 'author_only', actorControl: 'user_directed', seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /【人物当前目标】/);
    assert.match(injection, /持有人:苏/);
    assert.match(injection, /持有人:林/);
    assert.match(injection, /状态:blocked/);
    assert.match(injection, /控制:user_directed/);
    assert.equal((injection.match(/ID:goal-su/g) ?? []).length, 1);
});

test('injects ongoing world events once and leaves completed events as ordinary history', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'event', recordId: 'ongoing-event', logicalId: 'ongoing-event',
            proposition: '商队正在北城外集结',
            eventStatus: 'active', truthStatus: 'confirmed',
            visibility: 'reader_known', actorControl: 'world_autonomous',
            subjectId: '商队首领', objectId: '北城',
            location: '北城外', participants: ['商队首领', '守城官'], seq: 1,
        },
        {
            recordType: 'event', recordId: 'closed-event', logicalId: 'closed-event',
            proposition: '上一场争端已经结束',
            eventStatus: 'resolved', truthStatus: 'confirmed',
            visibility: 'reader_known', actorControl: 'world_autonomous', seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /【持续中的世界事件】/);
    assert.match(injection, /地点:北城外/);
    assert.match(injection, /参与者:商队首领、守城官/);
    assert.equal((injection.match(/ID:ongoing-event/g) ?? []).length, 1);
    assert.match(injection, /closed-event/);
});

test('injects explicit causal links between ongoing world events', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'event', recordId: 'cause', logicalId: 'cause',
            proposition: '守城官收到密报',
            eventStatus: 'resolved', truthStatus: 'confirmed',
            visibility: 'reader_known', seq: 1,
        },
        {
            recordType: 'event', recordId: 'effect', logicalId: 'effect',
            proposition: '守城官开始秘密调兵',
            eventStatus: 'active', truthStatus: 'confirmed',
            visibility: 'reader_known',
            sourceRefs: [{ recordId: 'cause', role: 'caused_by' }],
            seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /事件关联:caused_by:cause/);
    assert.match(injection, /守城官收到密报/);
});

test('injects explicit goal conflict links without inventing reciprocal goals', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only',
            sourceRefs: [{ recordId: 'goal-b', role: 'conflicts_with' }], seq: 1,
        },
        {
            recordType: 'goal', recordId: 'goal-b', logicalId: 'goal-b',
            subjectId: '苏', proposition: '苏想拿到密信',
            goalStatus: 'blocked', visibility: 'author_only', seq: 2,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /目标关联:conflicts_with:goal-b/);
    assert.equal((injection.match(/目标关联:/g) ?? []).length, 1);
});

test('injects a compact pressure map from explicit goal and event links only', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'goal', recordId: 'goal-a', logicalId: 'goal-a',
            subjectId: '林', objectId: '密信', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only',
            sourceRefs: [{ recordId: 'goal-b', role: 'conflicts_with' }], seq: 1,
        },
        {
            recordType: 'goal', recordId: 'goal-b', logicalId: 'goal-b',
            subjectId: '苏', objectId: '密信', proposition: '苏想拿到密信',
            goalStatus: 'active', visibility: 'author_only', seq: 2,
        },
        {
            recordType: 'event', recordId: 'event-a', logicalId: 'event-a',
            proposition: '北城城门因戒严关闭',
            eventStatus: 'active', visibility: 'reader_known',
            sourceRefs: [{ recordId: 'goal-a', role: 'blocks_goal' }], seq: 3,
        },
    ], [], { autoCapture: false });
    assert.match(injection, /现有剧情压力线/);
    assert.match(injection, /goal_conflict/);
    assert.match(injection, /event_blocks_goal/);
});

test('omits empty state and generic retrieval sections when all records are already projected', () => {
    const injection = buildMemoryInjection([
        {
            recordType: 'goal', recordId: 'goal-only', logicalId: 'goal-only',
            subjectId: '林', proposition: '林想保护密信',
            goalStatus: 'active', visibility: 'author_only', seq: 1,
        },
    ], [], {
        autoCapture: false,
        liveState: [{
            recordType: 'state', recordId: 'hidden-state', logicalId: 'hidden-state',
            subjectId: '林', stateLayer: 'context', stateKey: '情绪',
            stateValue: '紧张', visibility: 'system_only', seq: 2,
        }],
    });
    assert.match(injection, /【人物当前目标】/);
    assert.doesNotMatch(injection, /【人物当前状态】/);
    assert.doesNotMatch(injection, /【其他检索记录】/);
});

test('preserves a historical knowledge transfer when its source was later retracted', () => {
    const { buildProjectionContextRecords } = await import('../modules/projection-context.js');
    const recipient = {
        recordType: 'knowledge', recordId: 'recipient-1', logicalId: 'recipient-1',
        subjectId: '林', objectId: '北境经历',
        proposition: '林仍记得苏曾告诉她北境旧城有人居住',
        truthStatus: 'rumor', knowledgeStatus: 'told', visibility: 'character_scoped',
        sourceRefs: [{ recordId: 'source-1', fromCharacterId: '苏', toCharacterId: '林', channel: 'told' }],
        seq: 2,
    };
    const branchVisible = [
        {
            recordType: 'knowledge', recordId: 'source-1', logicalId: 'source-1',
            subjectId: '苏', proposition: '苏听说北境旧城仍有人居住',
            truthStatus: 'rumor', knowledgeStatus: 'observed',
            visibility: 'character_scoped', seq: 1,
        },
        recipient,
        {
            recordType: 'knowledge', recordId: 'retract-1', logicalId: 'source-1',
            retracted: true, retracts: 'source-1', visibility: 'system_only', seq: 3,
        },
    ];
    // Simulate normal top-K retrieval: the recipient ranks, but its old source
    // and the retraction marker are not independently returned.
    const projectionRecords = buildProjectionContextRecords([recipient], branchVisible);
    const injection = buildMemoryInjection(projectionRecords, [], {
        autoCapture: false,
        genericRecords: [recipient],
    });
    assert.match(injection, /已记录的信息传播路径/);
    assert.match(injection, /来源后来撤销:是/);
    assert.match(injection, /苏 → 林/);
});
