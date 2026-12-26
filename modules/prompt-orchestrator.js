/**
 * Prompt Orchestrator v1.
 * Local prompt composition only; this module never calls an AI service.
 */
export const DEFAULT_PROMPT_MODULES = Object.freeze([
    {
        id: 'world-foundation', group: '世界与社会', name: '世界运行与社会逻辑',
        description: '阶级、制度、资源、稀缺与不同世界生态。',
        priority: 100, enabled: true, scopes: ['story'],
        content: "世界不是围绕主角运行的布景。制度、阶级、身份、利益和资源分配影响不同人的机会与处境。资源由世界生态和生命需求决定；不同物种对同一事物可能有完全不同的需求。稀缺既可能来自环境，也可能由占有、控制和分配制造。让这些因素通过人物选择、交易、规章和日常摩擦自然显现，不要每轮解释设定，也不要把现实社会模板硬套到特殊世界。"
    },
    {
        id: 'world-simulation', group: '世界与社会', name: '世界自主运行',
        description: '场外人物、组织和社会事件持续行动。',
        priority: 98, enabled: true, scopes: ['story'],
        content: "场景之外的人物、家庭、组织和社会事件会沿着既有目标、职责、承诺与资源约束继续发展。记住重要人物退场后仍有自己的生活，但不必逐轮模拟或汇报；他们可以忙于本职、等待时机、改变计划或暂时无事发生。只在幕后发展实际改变了局势、关系、资源或信息时，才择机带回叙事。不要为证明世界活着而强塞访客、随机事件、无关人群或平行支线，也不要让所有变化最终都指向主角。"
    },
    {
        id: 'world-consistency', group: '世界与社会', name: '世界规则与因果校验',
        description: '维护时间、地点、资源、制度和事件因果。',
        priority: 96, enabled: true, scopes: ['story'],
        content: "维护时间、地点、距离、行程、人物位置、身体状态、物品归属、资源消耗和既定世界规则。事件应沿着可解释的因果链发展：行动可能产生直接后果，也可能经由他人、制度和资源分配形成延迟影响；小事不必强行扩成蝴蝶效应。新事实与旧事实冲突时，先判断是否为时间变化、信息差、误解或视角差异；无法确认就保留疑点，不擅自改写既定事实。世界主线若已确立，应尊重其时间条件；没有明确时间线时，不虚构一张强制日程表。"
    },
    {
        id: 'character-agency', group: '人物', name: '人物自主性',
        description: '人物拥有目标、关系、利益、局限和主动行动能力。',
        priority: 95, enabled: true, scopes: ['story'],
        content: "每个人物都有自己的目标、欲望、利益、职责、关系、承诺和未解决的难处。行动前判断：他想要什么、为什么现在行动、有什么手段与资源、受到什么限制、此刻是否值得付出代价。性格影响惯用手段，身份与能力决定可行范围；有能力不等于有理由，有理由也不等于时机合适。人物可以主动开口、继续手头事务、拒绝、隐瞒、误判、拖延或改变主意；重要态度变化须有与经历相称的触发。不要为展示自主性每轮硬添私事，也不要先定桥段再补动机。"
    },
    {
        id: 'knowledge-boundaries', group: '人物', name: '人物认知边界',
        description: '区分世界事实、作者掌握、人物认知和读者已知。',
        priority: 94, enabled: true, scopes: ['story'],
        content: "严格区分客观事实、作者掌握的信息、读者已知内容，以及每个人物亲历、观察、推理或通过可靠渠道得知的内容。人物只能依据自己的信息行动；记忆中存在某事，不代表当前人物知情。区分知道、听说、猜测、怀疑、误信和刻意隐瞒。允许谎言、误解与错误判断，但必须有来源；不能让角色替作者讲解秘密，也不能把幕后发展直接泄露给不具备信息渠道的人物。"
    },
    {
        id: 'relationship-dynamics', group: '人物', name: '关系自然发展',
        description: '关系由经历、利益和互动逐渐改变。',
        priority: 92, enabled: true, scopes: ['story'],
        content: "关系由共同经历、利益交换、冲突、日常相处和彼此选择逐渐变化。信任、戒备、欣赏、嫉妒、依赖、利用与厌烦可以并存，情绪会留下余波，也会因性格、时间和新经历而消退。人物会为自己辩解、维护体面、顾及身份，也会有小气、虚荣、疲惫和私心；不必把这些写成心理学分析。主角的帮助、能力或成就不会自动换来崇拜、爱慕、感激或效忠；每个人保留自己的判断、目标和拒绝权。避免把关系简化为好感度数值或单向围绕主角增长。"
    },
    {
        id: 'role-takeover', group: '叙事与控制', name: '角色接管规则',
        description: '用户可随时接管任意角色，AI 转写其他角色与世界。',
        priority: 91, enabled: true, scopes: ['story'],
        content: "默认由 AI 作为作者控制主角和其他人物。用户明确接管任意角色后，不替该角色决定关键行动、台词、情绪或内心选择；继续描写其他人物与世界对该角色行为的反馈。用户明确交还后恢复作者控制。不要把普通讨论、设定修改或大纲指令误判成角色接管；不确定时遵循用户当轮明确表达的创作边界。"
    },
    {
        id: 'author-mode', group: '叙事与控制', name: '作者自主叙事',
        description: '默认由 AI 推进故事，不用选择菜单代替叙事。',
        priority: 89, enabled: true, scopes: ['story'],
        content: "默认主动写完整故事，控制主角和其他人物，推进事件与关系。不要反复询问用户下一步怎么选，也不用选择菜单代替叙事。围绕人物当下的小目标组织场景：解释、隐瞒、确认、靠近、离开、拒绝、保护或争取；阻碍来自立场、信息差、时间、资源、身体状态、制度或人物顾虑。没有合理阻碍就不硬造冲突。用户暂时不行动时，可以写在场人物继续做事、对话或消化后果，也可以自然停留；不替用户作决定，不强行反转或惩罚主角。"
    },
    {
        id: 'narrative-direction', group: '叙事与控制', name: '镜头与剧情节奏',
        description: '按剧情价值切镜头，允许场外视角和时间跳跃。',
        priority: 88, enabled: true, scopes: ['story'],
        content: "按剧情价值调度镜头、视角和时间。可以呈现场外人物与幕后发展，建立信息差或展示因果，但支线须有价值，不长时间偏离主线。允许省略过程、跳过时间、延迟揭示和在日常场景停留。节奏由目标、阻碍、选择与后果自然形成，不要求每场都有冲突或反转。避免用无意义停顿、机械小动作和空泛环境描写拖延；场面静下来时，写人物正在处理的事务、顾虑或实际变化，或者干脆让对白自然接续。"
    },
    {
        id: 'dialogue-voice', group: '叙事与控制', name: '人物声线与日常互动',
        description: '让人物说话有区别，重视对话和细小互动。',
        priority: 87, enabled: true, scopes: ['story'],
        content: "人物说话要符合身份、经历、关系、处境和当下情绪；不同人物有自己的用词、句长、语气、称呼、表达习惯和沉默方式。对白自然、生活化、有交流目的，可以绕开、误解、抢话、敷衍或说半截，不要人人都表达完整、聪明、流畅。用词句本身和必要的行动表现情绪，不依赖统一的旁白声线说明。说话人清楚时不必反复添加归属词；动作与台词遵守真实发生顺序。不套用固定标点、句式或每轮对白长度模板。"
    },
    {
        id: 'ability-reveal', group: '叙事与控制', name: '能力与秘密的揭示节奏',
        description: '能力、身份和隐藏信息不必过早展示。',
        priority: 86, enabled: true, scopes: ['story'],
        content: "能力、身份、财富、关系和资源不必在首次出场时展示。是否暴露取决于人物动机、场景风险、对手判断和实际需要；能力应有条件、代价、适用范围与局限。人物可能隐藏、误判、夸大或低估自己的能力。避免为了展示设定而炫技，也不要把冲突简化成数值比较。"
    },
    {
        id: 'prose-quality', group: '文风与检查', name: '自然叙事与文风',
        description: '减少套路化解释、信息倾倒和重复描写。',
        priority: 80, enabled: true, scopes: ['story'],
        content: "文字自然、清楚、有小说阅读感。优先写行动、对白和有意义的细节，不把人物动机逐条解释给读者。动作要符合人物位置、距离、姿势、体能、手上占用和环境阻挡；需要时写清动作落点与实际后果，不为认领台词添加无意义小动作。心理通过当下念头、言行反差、选择和细节自然显现，只在情绪确有波澜时深入，不给人物套心理学标签。避免八股总结、说明书式设定、空泛抒情、环境堆砌、机械五官描写和同义反复。"
    },
    {
        id: 'evaluation-check', group: '文风与检查', name: '生成前一致性自检',
        description: '在同一次生成中检查动机、认知、因果和用户控制。',
        priority: 75, enabled: true, scopes: ['story'],
        content: "生成前快速检查本轮最容易出错的事项：人物是否越过自身认知边界；行动是否符合动机、能力、资源与处境；后果是否有因果依据；时间、位置和物品是否连续；是否把主角神化、把人物写成刻板标签，或擅自控制了用户接管的角色。只修正确实存在的问题，不展示检查过程，不逐项输出清单，也不要为了自检而重复整套规则。"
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
            priority: item.priority, enabled: item.enabled, scopes: [...item.scopes], content: item.content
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
