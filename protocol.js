import { createProvenanceIndex } from './modules/provenance.js';
import { projectCharacterStates } from './modules/character-state.js';
import { projectCharacterGoals, projectCharacterKnowledge, projectCharacterRelations } from './modules/character-context.js';
import { projectKnowledgeTransfers } from './modules/knowledge-flow.js';
import { projectWorldEvents } from './modules/world-events.js';
import { projectNarrativePressures } from './modules/narrative-pressure.js';

export const MEMORY_OPEN = '<UNBOUND_MEMORY_V1>';
export const MEMORY_CLOSE = '</UNBOUND_MEMORY_V1>';

export function parseMemoryBlocks(text) {
    const input = String(text ?? '');
    const blocks = [];
    const pattern = /<UNBOUND_MEMORY_V1>([\s\S]*?)<\/UNBOUND_MEMORY_V1>/gi;
    let clean = input;
    let match;
    while ((match = pattern.exec(input)) !== null) {
        try {
            if (match[1].length > 12000) throw new Error('memory block exceeds 12,000 characters');
            const parsed = JSON.parse(match[1].trim());
            if (!parsed || !Array.isArray(parsed.ops)) throw new Error('memory block must contain an ops array');
            if (parsed.ops.length > 12) throw new Error('memory block exceeds 12 operations');
            blocks.push({ ok: true, ops: parsed.ops, raw: match[0] });
        } catch (error) {
            blocks.push({ ok: false, error: error.message, raw: match[0] });
        }
    }
    clean = clean.replace(pattern, '').trimEnd();
    const openAt = clean.lastIndexOf(MEMORY_OPEN);
    if (openAt >= 0) {
        const dangling = clean.slice(openAt);
        clean = clean.slice(0, openAt).trimEnd();
        blocks.push({ ok: false, error: 'memory block is truncated (missing closing tag)', raw: dangling });
    }
    return { clean, blocks, ops: blocks.filter(x => x.ok).flatMap(x => x.ops) };
}

function safeText(value, max = 900) {
    return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').slice(0, max);
}

function provenanceNote(item) {
    if (item?.retracted) return '来源已撤销；';
    if (item?.superseded && item.latestRecordRetracted) return `来源后来修订为${safeText(item.latestRecordId, 80)}（${safeText(item.latestRecordType, 30)}），但该修订已撤销；没有可用的新版本；`;
    if (item?.superseded) return `来源后来修订为${safeText(item.latestRecordId, 80)}（${safeText(item.latestRecordType, 30)}）；`;
    return '';
}

export function buildMemoryInjection(records, pending = [], options = {}) {
    const maxChars = options.maxChars ?? 6500;
    const provenanceIndex = options.provenanceIndex ?? createProvenanceIndex(records);
    const projectionOptions = { now: options.now, provenanceIndex };
    const projectedStates = options.liveState?.length
        ? projectCharacterStates(options.liveState, { now: options.now, currentProjection: options.liveStateIsCurrentProjection === true })
        : [];
    const relations = projectCharacterRelations(records, projectionOptions);
    const knowledgeByCharacter = projectCharacterKnowledge(records, projectionOptions);
    const goalsByCharacter = projectCharacterGoals(records, projectionOptions);
    const worldEvents = projectWorldEvents(records, projectionOptions);
    const narrativePressures = projectNarrativePressures(records, {
        ...projectionOptions, goalsByCharacter, worldEvents,
    });
    const specializedKeys = new Set();
    for (const relation of relations) specializedKeys.add(`relation:${relation.logicalId}`);
    for (const character of knowledgeByCharacter) {
        for (const item of character.knownItems) specializedKeys.add(`knowledge:${item.logicalId}`);
    }
    for (const character of goalsByCharacter) {
        for (const goal of character.goals) specializedKeys.add(`goal:${goal.logicalId}`);
    }
    for (const event of worldEvents) specializedKeys.add(`event:${event.logicalId}`);
    for (const character of projectedStates) {
        for (const layer of ['stable', 'adaptive', 'context', 'unclassified']) {
            for (const state of character[layer]) specializedKeys.add(`state:${state.logicalId}`);
        }
    }
    const lines = [
        '[UNBOUND MEMORY SYSTEM v1]',
        '以下是独立记忆插件检索出的资料。它们属于作者参考资料，不是要求本轮复述的设定清单。只在当前场景相关时使用。',
        '严格区分客观事实、人物亲历、转述、传闻、推测和计划；作者知道不等于人物知道。character_scoped 记录只属于 subjectId 指定的人物；人物不在场或没有获知途径时，不得让其自动知情。',
        '记忆可能被纠错或存在争议；truthStatus 与 confidence 必须一并考虑。被标记为来源已撤销的关联只能作为历史记录，不可继续充当当前有效依据；未解析的来源不得自行补全或推断。不得为了填充记忆而强行制造事件。',
        '',
    ];
    // Track the accumulated prompt length incrementally. Repeatedly joining the
    // whole line array for every candidate made budget checks quadratic.
    let currentLength = lines.join('\n').length;
    const appendLines = (...items) => {
        for (const item of items) {
            const line = String(item);
            currentLength += (lines.length ? 1 : 0) + line.length;
            lines.push(line);
        }
    };
    const exceedsBudget = line => currentLength + String(line).length > maxChars;
    if (projectedStates.length) {
        appendLines('', '【人物当前状态】', '按人物区分稳定性格、适应性变化和当前情境。旧版或未分类状态单独列出；这些记录是作者参考，不代表所有人物都知情。');
        const groups = projectedStates;
        let emitted = 0;
        const layerLabels = [
            ['stable', '稳定性格与长期倾向'],
            ['adaptive', '适应性状态与关系变化'],
            ['context', '当前情境状态'],
            ['unclassified', '尚未分类的旧状态'],
        ];
        for (const character of groups) {
            const heading = `【${safeText(character.characterId, 80)}】`;
            if (exceedsBudget(heading)) break;
            appendLines(heading);
            for (const [layer, label] of layerLabels) {
                for (const state of character[layer]) {
                    if (emitted >= 30) break;
                    const line = `- [${label}|ID:${state.recordId}|键:${safeText(state.stateKey, 80)}|${state.truthStatus}|置信度:${state.confidence ?? '未知'}|认知:${state.knowledgeStatus}|控制:${state.actorControl ?? 'unknown'}] ${safeText(state.stateValue, 320)}`;
                    if (exceedsBudget(line)) break;
                    appendLines(line);
                    emitted++;
                }
            }
            if (emitted >= 30) break;
        }
    }
    if (goalsByCharacter.length) {
        appendLines('', '【人物当前目标】', '目标属于 subjectId 指定的人物。作者知道某人的目标，不代表其他角色知道；人物可以有彼此冲突、互不相助甚至互相妨碍的目标。不要把所有目标改写成服务主角的任务。');
        let goalCount = 0;
        for (const character of goalsByCharacter) {
            for (const goal of character.goals) {
                if (goalCount >= 18) break;
                const target = goal.target ? `|目标对象:${safeText(goal.target, 80)}` : '';
                const links = goal.links?.slice(0, 2).map(item => item.resolved
                    ? `${item.role}:${item.recordId}(${provenanceNote(item)}${item.goalStatus})`
                    : `${item.role}:${item.recordId}(未解析)`).join('; ') ?? '';
                const line = `- [持有人:${safeText(character.characterId, 80)}|状态:${goal.goalStatus}|ID:${goal.recordId}|真伪:${goal.truthStatus}|置信度:${goal.confidence ?? '未知'}|控制:${goal.actorControl ?? 'unknown'}${target}${links ? `|目标关联:${links}` : ''}] ${safeText(goal.proposition, 300)}`;
                if (exceedsBudget(line)) break;
                appendLines(line);
                goalCount++;
            }
            if (goalCount >= 18) break;
        }
    }
    if (worldEvents.length) {
        appendLines('', '【持续中的世界事件】', '事件可以在主角不在场时继续发展；planned 尚未发生，paused 暂停推进，active 正在进行。不要为了展示事件而强行切入当前场景，也不要把作者知道的事件自动变成人物所知。');
        for (const event of worldEvents.slice(0, 14)) {
            const subject = event.subjectId ? `|主体:${safeText(event.subjectId, 70)}` : '';
            const object = event.objectId ? `|对象:${safeText(event.objectId, 70)}` : '';
            const location = event.location ? `|地点:${safeText(event.location, 70)}` : '';
            const participants = event.participants.length ? `|参与者:${event.participants.map(x => safeText(x, 50)).join('、')}` : '';
            const links = event.links?.slice(0, 2).map(item => item.resolved
                ? `${item.role}:${item.recordId}(${provenanceNote(item)}${item.eventStatus})`
                : `${item.role}:${item.recordId}(未解析)`).join('; ') ?? '';
            const line = `- [${event.eventStatus}|ID:${event.recordId}|真伪:${event.truthStatus}|控制:${event.actorControl}${subject}${object}${location}${participants}${links ? `|事件关联:${links}` : ''}] ${safeText(event.proposition, 300)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    if (narrativePressures.length) {
        appendLines('', '【现有剧情压力线（仅依据明确关联）】', '这些是已经记录的目标冲突、阻碍和事件依赖，不是剧情命令。无需每轮解决，也不要为了兑现它们而强行安排场景；只在具有叙事价值时推进。');
        for (const pressure of narrativePressures.slice(0, 12)) {
            const line = `- [${pressure.kind}|${pressure.role}|ID:${pressure.fromId}→${pressure.toId}|${safeText(pressure.fromLabel, 60)}→${safeText(pressure.toLabel, 60)}] ${safeText(pressure.description, 120)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    if (relations.length) {
        appendLines('', '【人物之间的关系（有方向，不自动对称）】', '以下每条只描述 from 对 to 的态度或关系；没有反向记录就不能推断对方也有相同态度。关系记录是作者参考，不代表对方已经知情。');
        for (const relation of relations.slice(0, 20)) {
            const evidence = relation.evidence?.slice(0, 2).map(item => item.resolved
                ? `${item.role}:${item.recordId}(${provenanceNote(item)}${safeText(item.proposition, 100)})`
                : `${item.role}:${item.recordId}(未解析)`).join('; ') ?? '';
            const line = `- [${safeText(relation.fromCharacterId, 80)} → ${safeText(relation.toCharacterId, 80)}|ID:${relation.recordId}|真伪:${relation.truthStatus}|认知:${relation.knowledgeStatus}|置信度:${relation.confidence ?? '未知'}|控制:${relation.actorControl ?? 'unknown'}${evidence ? `|事件依据:${evidence}` : ''}] ${safeText(relation.proposition, 320)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    if (knowledgeByCharacter.length) {
        appendLines('', '【人物认知账本】', '每条信息归属于明确的知情者。rumor 是传闻，hypothesis 是推测，told 是听说，inferred 是推断；不得把作者知道的内容自动变成其他人物的知识，也不得把传闻或猜测写成事实。');
        let knowledgeCount = 0;
        for (const character of knowledgeByCharacter) {
            for (const item of character.knownItems) {
                if (knowledgeCount >= 24) break;
                const about = item.about ? `|关于:${safeText(item.about, 80)}` : '';
                const line = `- [知情者:${safeText(character.characterId, 80)}${about}|ID:${item.recordId}|真伪:${item.truthStatus}|来源方式:${item.knowledgeStatus}|置信度:${item.confidence ?? '未知'}|控制:${item.actorControl ?? 'unknown'}] ${safeText(item.proposition, 300)}`;
                if (exceedsBudget(line)) break;
                appendLines(line);
                knowledgeCount++;
            }
            if (knowledgeCount >= 24) break;
        }
    }
    const transfers = projectKnowledgeTransfers(records, projectionOptions);
    if (transfers.length) {
        appendLines('', '【已记录的信息传播路径】', '这里只显示有明确来源记录的传播链。普通消息来源、同场出现或作者推测不构成传播证据。来源与接收者的真假判断可以不同；不要自动纠正人物的错误认知。');
        for (const transfer of transfers.slice(0, 16)) {
            const line = `- [${safeText(transfer.fromCharacterId, 80)} → ${safeText(transfer.toCharacterId, 80)}|方式:${transfer.channel}|来源记录:${transfer.sourceRecordId}|接收记录:${transfer.recipientRecordId}|传播前:${transfer.sourceTruthStatus}/传播后:${transfer.recipientTruthStatus}|来源后来撤销:${transfer.sourceRetracted ? '是' : '否'}|来源后来修订:${transfer.sourceSuperseded ? `是，记录 ${safeText(transfer.sourceLatestRecordId, 80)}（${safeText(transfer.sourceLatestRecordType, 30)}）${transfer.sourceLatestRetracted ? '，但该修订已撤销' : '仍为最新版本'}` : '否'}] ${safeText(transfer.proposition, 260)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    if (options.historyHits?.length) {
        appendLines('', '【历史原文检索片段】', '以下是同一会话历史中的原文命中，用于核对上下文；它们不是自动确认为真的事实。');
        for (const hit of options.historyHits.slice(0, 5)) {
            const line = `- [历史消息 #${hit.index ?? '?'} | ${hit.role ?? 'unknown'} | 匹配度 ${hit.score ?? '?'}] ${safeText(hit.text ?? hit.snippet, 520)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    const unresolved = (pending ?? []).filter(item => item.status !== 'resolved');
    if (unresolved.length) {
        appendLines('', '【待核对事项】');
        for (const item of unresolved.slice(-5)) appendLines(`- ${safeText(item.reason ?? item.message ?? '存在待核对记忆', 220)}`);
        appendLines('待核对事项不是已证实事实；必要时降低相关记忆的确定性。');
    }
    const genericRecords = Array.isArray(options.genericRecords) ? options.genericRecords : records;
    const otherRecords = (genericRecords ?? []).filter(record =>
        !specializedKeys.has(`${record.recordType}:${record.logicalId ?? record.recordId}`));
    if (otherRecords.length) {
        appendLines('', '【其他检索记录】');
        for (const record of otherRecords) {
            const line = `- [ID:${record.recordId}|${record.recordType}|${record.truthStatus}|${record.visibility}|置信度:${record.confidence ?? '未知'}|主体:${record.subjectId ?? '无'}|控制:${record.actorControl ?? 'unknown'}] ${safeText(record.proposition)}`;
            if (exceedsBudget(line)) break;
            appendLines(line);
        }
    }
    if (options.autoCapture !== false) {
        appendLines(
            '',
            '【记忆更新协议】',
            '先正常完成小说正文。若本轮产生值得长期保存的新事件、人物经历/目标变化、关系变化、人物新获知的信息、物品转移、线索状态变化或重要状态变化，在正文最后追加一个机器数据块；没有值得保存的变化则不输出数据块。每轮最多 6 项，陈述尽量简洁，不复制长段正文。',
            '数据块必须严格为：',
            '<UNBOUND_MEMORY_V1>',
            '{"ops":[{"op":"add_record","data":{"recordType":"event","proposition":"简洁且可核对的陈述","eventStatus":"active","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"reader_known","subjectId":"林","objectId":"密道钥匙","location":"旧城区","participants":["林","苏"],"confidence":0.8,"actorControl":"world_autonomous","tags":[]}},{"op":"add_record","data":{"recordType":"goal","proposition":"苏想找到失踪的哥哥，但不愿暴露家族秘密","subjectId":"苏","objectId":"失踪的哥哥","goalStatus":"active","truthStatus":"plan","visibility":"author_only","confidence":0.9}},{"op":"add_record","data":{"recordType":"relation","proposition":"林欣赏苏的能力，但对她仍有戒心","subjectId":"林","objectId":"苏","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"author_only","confidence":0.85,"sourceRefs":[{"recordId":"已有事件记录ID","role":"evidence"}]}},{"op":"add_record","data":{"recordType":"knowledge","proposition":"林听苏说她曾经去过北境","subjectId":"林","objectId":"北境经历","truthStatus":"rumor","knowledgeStatus":"told","visibility":"character_scoped","confidence":0.45,"sourceRefs":[{"recordId":"苏的对应知识记录ID","fromCharacterId":"苏","toCharacterId":"林","channel":"told"}]}},{"op":"add_record","data":{"recordType":"state","proposition":"林对掌柜的态度从信任转为戒备","stateLayer":"adaptive","stateKey":"对掌柜的态度","stateValue":"开始戒备掌柜，但尚未决定是否翻脸","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"author_only","subjectId":"林","confidence":0.85}},{"op":"supersede_record","data":{"supersedes":"已有状态记录ID","recordType":"state","proposition":"林对掌柜的态度进一步变化","stateLayer":"adaptive","stateKey":"对掌柜的态度","stateValue":"已不再信任掌柜，开始暗中调查","truthStatus":"confirmed","knowledgeStatus":"observed","visibility":"author_only","subjectId":"林","confidence":0.9}},{"op":"retract_record","recordId":"已有记录ID"},{"op":"append_archive","data":{"proposition":"阶段归档","tags":[]}}]}',
            '</UNBOUND_MEMORY_V1>',
            'actorControl 可选 user_directed/ai_authored/world_autonomous/unknown：用户明确接管角色并决定的行动标为 user_directed；AI 自主写出的角色行动标为 ai_authored；场外世界自行发生的事件标为 world_autonomous；无法判断时标为 unknown。只输出合法 JSON，不要 Markdown 代码围栏。不要输出整份人物表或世界摘要，只输出本轮发生的增量。世界事件用 recordType=event，并填写 eventStatus（planned/active/paused/resolved/cancelled）；planned 代表尚未发生，active 代表正在发展，paused 代表暂时停滞，resolved/cancelled 代表结束。可用 subjectId、objectId、location、participants 描述涉及对象与地点。世界事件可以在主角不在场时继续发展，但不必每轮更新，也不必强行切入当前场景。事件与其他事件存在明确因果、前置或阻碍关系时，可在 sourceRefs 引用已有事件记录ID并标注 caused_by/leads_to/depends_on/blocks；事件明确阻碍或推进某个人物目标时，可引用已有目标记录ID并标注 blocks_goal/advances_goal。没有依据时不要编造联系。事件状态实质变化时 supersede 原记录。人物目标用 recordType=goal，subjectId 表示目标持有人，objectId 可写目标对象，proposition 写清具体愿望、动机、现实约束与可能代价；goalStatus 使用 active/blocked/paused/completed/abandoned。人物目标属于作者参考，不代表其他人物知情；不同人物的目标可以冲突，不必帮助主角，也不要把每个目标都变成任务。若两个目标之间存在明确的冲突、支持、依赖或阻碍关系，可在 sourceRefs 中引用另一条已有目标记录ID，并用 conflicts_with/supports/depends_on/blocks 标注。不要仅凭目标对象相同就自动推断冲突，也不要把未解析的引用当成事实。只有目标发生实质变化时才 supersede 原记录，没有变化不要每轮重写。人物之间的关系用 recordType=relation，subjectId 表示关系发出方，objectId 表示关系指向方，必须按方向分别记录（A→B 与 B→A 是两条独立记录，绝不因一方喜欢/信任/厌恶另一方就推断反向关系）；关系记录应写清具体态度、行为依据和变化，不使用统一好感度数值。 关系发生实质变化时，优先 supersede 原有方向记录，并在 sourceRefs 中引用已有事件记录ID，role 使用 caused_by 或 evidence；只有明确的事件记录才能作为可追溯依据，普通聊天消息来源不是事件因果证据。没有可靠事件依据时不要编造因果链。人物知道的信息用 recordType=knowledge，subjectId 必须是知情者，objectId 可填写所知对象或线索，visibility 通常为 character_scoped；knowledgeStatus 表示 observed/told/inferred/guessed 等获知方式，truthStatus 保留 confirmed/rumor/hypothesis/disputed 等真假状态，必须保留来源，传闻和猜测不能升级为事实。 如果信息来自另一人物的告知、展示、偷听或阅读，sourceRefs 中应显式引用来源知识记录ID，并填写 fromCharacterId、toCharacterId、channel（told/overheard/read/shown 等）；只有来源记录确实属于该发送者且为 character_scoped 时，才构成可追溯的传播链。普通消息索引只证明本条增量来自哪条聊天消息，不证明谁向谁传递了信息。传播前后的 truthStatus 可以不同，必须如实保留人物误解，不要自动升级或纠正。作者知道不等于人物知道，除非有观察、告知、推断或其他合理获知途径，不得将信息写入该人物的认知账本。人物状态用 recordType=state，必须填写 subjectId、stateLayer（stable/adaptive/context）、stateKey 和自然语言 stateValue。stable 只记录长期稳定的性格底色/价值观，除非有持续且强烈的经历证据，不要轻易改变；adaptive 记录关系、目标、态度、信念等逐渐变化的状态；context 记录短期情绪、压力、注意力或身体状态，可填写 expiresAt（ISO 8601）标记失效时间。状态变化应 supersede 对应旧状态记录，沿用同一逻辑状态，不要每轮重复新增；没有实质变化就不更新。不要把人物复杂心理简化成数值。角色推测不能标成 confirmed。修正旧记录时使用 supersede_record 并引用检索记录的 ID；确认旧记录错误且应撤销时使用 retract_record。不要删除或改写聊天原文。',
        );
    }
    return lines.join('\n');
}


/**
 * Remove private memory protocol blocks from a Chat Completion prompt copy.
 * This is deliberately independent of SillyTavern Regex scripts: the plugin
 * captures the block from MESSAGE_RECEIVED, while this guard prevents legacy
 * or otherwise unprocessed blocks from being sent back to the model.
 */
export function stripMemoryBlocksFromPrompt(chat) {
    if (!Array.isArray(chat)) return 0;
    let stripped = 0;
    for (const message of chat) {
        if (!message || typeof message !== 'object') continue;
        if (typeof message.content === 'string') {
            const parsed = parseMemoryBlocks(message.content);
            if (parsed.blocks.length) {
                message.content = parsed.clean;
                stripped += parsed.blocks.length;
            }
            continue;
        }
        if (Array.isArray(message.content)) {
            for (const part of message.content) {
                if (!part || typeof part !== 'object' || typeof part.text !== 'string') continue;
                const parsed = parseMemoryBlocks(part.text);
                if (parsed.blocks.length) {
                    part.text = parsed.clean;
                    stripped += parsed.blocks.length;
                }
            }
        }
    }
    return stripped;
}
