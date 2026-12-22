import { projectCharacterGoals } from './character-context.js';
import { projectWorldEvents } from './world-events.js';

/**
 * Build a compact pressure map only from explicit record references.
 * It never infers conflict from matching names, targets, or prose.
 */
export function projectNarrativePressures(records, options = {}) {
    const goals = options.goalsByCharacter ?? projectCharacterGoals(records, options);
    const events = options.worldEvents ?? projectWorldEvents(records, options);
    const goalMap = new Map(goals.flatMap(character => character.goals.map(goal => [goal.recordId, {
        ...goal,
        characterId: character.characterId,
    }])));
    const eventMap = new Map(events.map(event => [event.recordId, event]));
    const pressures = [];
    const seen = new Set();

    const add = pressure => {
        const key = [pressure.kind, pressure.fromId, pressure.toId, pressure.role].join('|');
        if (seen.has(key)) return;
        seen.add(key);
        pressures.push(pressure);
    };

    for (const character of goals) {
        for (const goal of character.goals) {
            for (const link of goal.links ?? []) {
                const target = goalMap.get(link.recordId);
                if (!link.resolved || link.retracted || !target) continue;
                if (link.role === 'conflicts_with') {
                    add({
                        kind: 'goal_conflict',
                        role: link.role,
                        fromId: goal.recordId,
                        toId: target.recordId,
                        fromLabel: character.characterId,
                        toLabel: target.characterId,
                        description: '两个人物的目标存在显式冲突',
                        seq: Math.max(goal.seq ?? 0, target.seq ?? 0),
                    });
                } else if (link.role === 'blocks' || link.role === 'depends_on') {
                    add({
                        kind: 'goal_dependency',
                        role: link.role,
                        fromId: goal.recordId,
                        toId: target.recordId,
                        fromLabel: character.characterId,
                        toLabel: target.characterId,
                        description: '一个人物目标明确依赖或阻碍另一个目标',
                        seq: Math.max(goal.seq ?? 0, target.seq ?? 0),
                    });
                }
            }
        }
    }

    for (const event of events) {
        for (const link of event.links ?? []) {
            if (!link.resolved || link.retracted) continue;
            if (link.sourceType === 'goal') {
                const goal = goalMap.get(link.recordId);
                if (!goal || !['blocks_goal', 'advances_goal'].includes(link.role)) continue;
                add({
                    kind: link.role === 'blocks_goal' ? 'event_blocks_goal' : 'event_advances_goal',
                    role: link.role,
                    fromId: event.recordId,
                    toId: goal.recordId,
                    fromLabel: event.recordId,
                    toLabel: goal.characterId,
                    description: link.role === 'blocks_goal' ? '事件明确阻碍该人物目标' : '事件明确推进该人物目标',
                    seq: Math.max(event.seq ?? 0, goal.seq ?? 0),
                });
            } else if (link.sourceType === 'event' && ['blocks', 'depends_on'].includes(link.role)) {
                const sourceEvent = eventMap.get(link.recordId);
                if (!sourceEvent) continue;
                add({
                    kind: 'event_dependency',
                    role: link.role,
                    fromId: event.recordId,
                    toId: sourceEvent.recordId,
                    fromLabel: event.recordId,
                    toLabel: sourceEvent.recordId,
                    description: '两个事件存在明确依赖或阻碍关系',
                    seq: Math.max(event.seq ?? 0, sourceEvent.seq ?? 0),
                });
            }
        }
    }

    return pressures.sort((a, b) => a.seq - b.seq);
}
