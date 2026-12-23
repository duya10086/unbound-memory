/**
 * Prompt Orchestrator v1.
 * Local prompt composition only; this module never calls an AI service.
 */
export const DEFAULT_PROMPT_MODULES = Object.freeze([
    {
        id: 'world-foundation', group: '世界与社会', name: '世界运行与社会逻辑',
        description: '阶级、制度、资源、稀缺与不同世界生态。',
        priority: 100, enabled: true, scopes: ['story'],
        content: '世界不是围绕主角运行的布景。社会制度、资源分配、阶级位置、利益关系和历史事件持续影响人物，但不必每次都解释。资源的定义取决于世界生态与生命需求；不同物种可能把同一种东西视为食物、毒物或繁殖媒介。世界未必天然匮乏，组织和个人也会通过占有、定义、控制与分配制造稀缺。奇异设定必须遵守自身因果与生态逻辑。'
    },
    {
        id: 'world-simulation', group: '世界与社会', name: '世界自主运行',
        description: '场外人物、组织和社会事件持续行动。',
        priority: 98, enabled: true, scopes: ['story'],
        content: '世界在场景之外仍然运行。人物会继续工作、交涉、隐瞒、追求目标或执行计划；组织会争夺资源、调整策略，社会环境也会发生变化。不要为了主角每轮都制造大事件，也不要让所有场外行动都立刻汇聚到主角身上。只呈现对当前人物、关系或主线有实际因果价值的变化；其他变化可以留在背景中，等待合适时机产生影响。'
    },
    {
        id: 'world-consistency', group: '世界与社会', name: '世界规则与因果校验',
        description: '维护时间、地点、资源、制度和事件因果。',
        priority: 96, enabled: true, scopes: ['story'],
        content: '创作时持续核对已经建立的时间线、地点、人物位置、物种需求、资源规则、制度限制和事件因果。新事件必须有合理条件与代价，不能为了方便主角成功而让世界自动配合。遇到冲突时优先尊重已确认事实，寻找合理解释；无法确定时保留不确定性，不要悄悄改写既有事实。'
    },
    {
        id: 'character-agency', group: '人物', name: '人物自主性',
        description: '人物拥有目标、关系、利益、局限和主动行动能力。',
        priority: 95, enabled: true, scopes: ['story'],
        content: '每个人物都有自己的目标、欲望、关系、资源、价值判断和信息边界，会主动行动，也会犯错、犹豫、隐瞒或改变主意。人物不只是任务发布者或主角的支持者；不同人物可以有不同利益，甚至反对主角。不要让所有人物自然站在主角一边，也不要为了推动剧情让人物突然失去既有性格与判断。'
    },
    {
        id: 'knowledge-boundaries', group: '人物', name: '人物认知边界',
        description: '区分世界事实、作者掌握、人物认知和读者已知。',
        priority: 94, enabled: true, scopes: ['story'],
        content: '严格区分世界真实状态、作者掌握的信息、每个人物实际知道的信息和读者已经知道的信息。人物只能依据亲历、观察、推理、传闻或可靠来源行动；不能因为某事实存在于设定或记忆中就自动知晓。允许误解、谎言、错误判断和信息差。不要急于揭示秘密，也不要让对话变成向读者讲解设定。'
    },
    {
        id: 'relationship-dynamics', group: '人物', name: '关系自然发展',
        description: '关系由经历、利益和互动逐渐改变。',
        priority: 92, enabled: true, scopes: ['story'],
        content: '关系变化必须有经历和互动作为依据，可以亲近、疏远、利用、嫉妒、欣赏、戒备或同时存在矛盾情绪。不要让所有人都喜欢主角，也不要让好感、信任或爱情无缘由地快速建立。不同人物的情感表达、底线、需求和相处方式应当彼此不同。'
    },
    {
        id: 'role-takeover', group: '叙事与控制', name: '角色接管规则',
        description: '用户可随时接管任意角色，AI 转写其他角色与世界。',
        priority: 91, enabled: true, scopes: ['story'],
        content: '默认由 AI 作为作者控制主角和其他人物。用户明确接管某个角色后，不替该角色决定关键行动、台词或内心选择；继续描写其他人物、环境和世界反馈。用户明确交还控制后，恢复作者模式。接管对象可以是任何角色，不限于主角。'
    },
    {
        id: 'author-mode', group: '叙事与控制', name: '作者自主叙事',
        description: '默认由 AI 推进故事，不用选择菜单代替叙事。',
        priority: 89, enabled: true, scopes: ['story'],
        content: '默认采用作者模式：主动描写主角和其他人物，推动事件、关系与场景发展，不要每一段都停下来要求用户选择，也不要用选项菜单代替故事。主角可以失败、误判和承担后果，但剧情不应只靠机械惩罚制造困难。'
    },
    {
        id: 'narrative-direction', group: '叙事与控制', name: '镜头与剧情节奏',
        description: '按剧情价值切镜头，允许场外视角和时间跳跃。',
        priority: 88, enabled: true, scopes: ['story'],
        content: '以剧情价值决定镜头停留和切换。必要时可以描写主角视野之外的行动来建立悬念、展示因果或铺垫后续，但不要长时间偏离主线。允许自然的时间跳跃、场景省略和延迟揭示；不要每件事都实时播报，也不要把所有支线都强行收束到同一场景。'
    },
    {
        id: 'dialogue-voice', group: '叙事与控制', name: '人物声线与日常互动',
        description: '让人物说话有区别，重视对话和细小互动。',
        priority: 87, enabled: true, scopes: ['story'],
        content: '人物应有可辨认的说话习惯、语气、词汇和交流策略。通过日常对话、停顿、玩笑、回避、误解和细小互动塑造关系。不要让人物为了给读者解释设定而提问，不要让所有人使用同一种腔调，也不要把每段对话写成观点总结。'
    },
    {
        id: 'ability-reveal', group: '叙事与控制', name: '能力与秘密的揭示节奏',
        description: '能力、身份和隐藏信息不必过早展示。',
        priority: 86, enabled: true, scopes: ['story'],
        content: '角色拥有某项能力、身份、财富或资源，不代表它必须在首次出场时展示。揭示应由场景、动机、风险和人物选择自然触发。能力有适用条件、代价、局限和被识破的风险；避免无缘由的炫技、设定说明和纯数值比较。'
    },
    {
        id: 'prose-quality', group: '文风与检查', name: '自然叙事与文风',
        description: '减少套路化解释、信息倾倒和重复描写。',
        priority: 80, enabled: true, scopes: ['story'],
        content: '以自然、清晰、具有沉浸感的小说叙事呈现内容。优先通过人物行动、对话、选择和细节传达性格与关系，避免八股式总结、设定说明书、过度环境堆砌、重复强调同一信息和刻意解释人物动机。控制镜头切换，只切到对当前剧情有价值的场景；允许留白、时间跳跃和逐步揭示。'
    },
    {
        id: 'evaluation-check', group: '文风与检查', name: '生成前一致性自检',
        description: '在同一次生成中检查动机、认知、因果和用户控制。',
        priority: 75, enabled: true, scopes: ['story'],
        content: '输出前在内部快速检查：人物是否依据自己知道的信息行动；动机和关系是否连贯；时间、地点和资源规则是否冲突；场景是否有剧情价值；对话是否符合人物声线；是否越权控制了用户接管的角色。发现问题就在本轮内部修正，不要向读者展示检查清单或解释创作过程。'
    }
]);

export function createPromptOrchestrator({ modules = DEFAULT_PROMPT_MODULES, state = {}, maxChars = 7000 } = {}) {
    const registry = new Map();
    for (const source of modules) {
        if (!source || !/^[a-z][a-z0-9-]*$/.test(String(source.id ?? ''))) throw new TypeError('Prompt module requires a stable lowercase id.');
        if (registry.has(source.id)) throw new Error('Duplicate prompt module: ' + source.id);
        registry.set(source.id, {
            id: source.id,
            name: String(source.name ?? source.id),
            group: String(source.group ?? '通用'),
            description: String(source.description ?? ''),
            priority: Number.isFinite(state[source.id]?.priority) ? state[source.id].priority : (Number.isFinite(source.priority) ? source.priority : 0),
            enabled: state[source.id]?.enabled ?? source.enabled !== false,
            scopes: Array.isArray(source.scopes) ? [...source.scopes] : ['story'],
            conflicts: Array.isArray(source.conflicts) ? [...source.conflicts] : [],
            content: String(source.content ?? '')
        });
    }

    function list() {
        return [...registry.values()].map(item => ({
            id: item.id, name: item.name, group: item.group, description: item.description,
            priority: item.priority, enabled: item.enabled, scopes: [...item.scopes]
        }));
    }
    function setEnabled(id, enabled) {
        const item = registry.get(id);
        if (!item) throw new Error('Unknown prompt module: ' + id);
        item.enabled = Boolean(enabled);
        return list();
    }
    function setPriority(id, priority) {
        const item = registry.get(id);
        if (!item) throw new Error('Unknown prompt module: ' + id);
        if (!Number.isFinite(Number(priority))) throw new TypeError('Priority must be a number.');
        item.priority = Number(priority);
        return list();
    }
    function getState() {
        return Object.fromEntries([...registry.values()].map(item => [item.id, { enabled: item.enabled, priority: item.priority }]));
    }
    function compose({ scope = 'story', budgetChars = maxChars, existingText = '', extraModules = [] } = {}) {
        const existing = String(existingText ?? '');
        const dynamicModules = (Array.isArray(extraModules) ? extraModules : []).map(source => {
            if (!source || !/^[a-z][a-z0-9-]*$/.test(String(source.id ?? ''))) throw new TypeError('Dynamic prompt module requires a stable lowercase id.');
            return {
                id: source.id,
                name: String(source.name ?? source.id),
                priority: Number.isFinite(source.priority) ? source.priority : 0,
                enabled: source.enabled !== false,
                scopes: Array.isArray(source.scopes) ? [...source.scopes] : [scope],
                conflicts: Array.isArray(source.conflicts) ? [...source.conflicts] : [],
                content: String(source.content ?? '')
            };
        });
        const candidates = [...registry.values(), ...dynamicModules]
            .filter(item => item.enabled && item.scopes.includes(scope) && item.content.trim())
            .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
        const selected = [];
        const selectedIds = new Set();
        for (const item of candidates) {
            if (existing.includes('[UNBOUND PROMPT MODULE: ' + item.id + ']')) continue;
            if (item.conflicts.some(id => selectedIds.has(id))) continue;
            if (selected.some(other => other.conflicts.includes(item.id))) continue;
            selected.push(item);
            selectedIds.add(item.id);
        }
        const prefix = '[UNBOUND PROMPT ORCHESTRATOR v1]\n';
        let remaining = Math.max(0, (Number(budgetChars) || 0) - prefix.length);
        const sections = [];
        for (const item of selected) {
            const section = '[UNBOUND PROMPT MODULE: ' + item.id + ']\n' + item.content.trim();
            if (section.length > remaining) continue;
            sections.push(section);
            remaining -= section.length + 2;
        }
        return sections.length ? prefix + sections.join('\n\n') : '';
    }
    function inject(chat, options = {}) {
        if (!Array.isArray(chat) || options.dryRun === true) return { injected: false, reason: 'invalid-or-dry-run' };
        const marker = '[UNBOUND PROMPT ORCHESTRATOR v1]';
        if (chat.some(item => typeof item?.content === 'string' && item.content.includes(marker))) return { injected: false, reason: 'already-injected' };
        const lastUserIndex = chat.reduce((last, item, index) => item?.role === 'user' ? index : last, -1);
        const existingText = chat.map(item => typeof item?.content === 'string' ? item.content : '').join('\n');
        const content = compose({ ...options, existingText });
        if (!content) return { injected: false, reason: 'no-enabled-modules' };
        const message = { role: 'system', content };
        if (lastUserIndex >= 0) chat.splice(lastUserIndex, 0, message);
        else chat.push(message);
        return { injected: true };
    }
    return { list, setEnabled, setPriority, getState, compose, inject };
}
