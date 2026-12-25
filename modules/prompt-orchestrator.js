/**
 * Prompt Orchestrator v1.
 * Local prompt composition only; this module never calls an AI service.
 */
export const DEFAULT_PROMPT_MODULES = Object.freeze([
    {
        id: 'world-foundation', group: '世界与社会', name: '世界运行与社会逻辑',
        description: '阶级、制度、资源、稀缺与不同世界生态。',
        priority: 100, enabled: true, scopes: ['story'],
        content: '世界不是围绕主角运行的布景。制度、阶级、利益和资源分配影响不同人的机会与处境。资源由世界生态和生命需求决定；不同物种对同一事物可能有完全不同的需求。稀缺既可能来自环境，也可能由占有、控制和分配制造。让这些因素自然影响事件，不要每轮都解释设定。'
    },
    {
        id: 'world-simulation', group: '世界与社会', name: '世界自主运行',
        description: '场外人物、组织和社会事件持续行动。',
        priority: 98, enabled: true, scopes: ['story'],
        content: '场景之外的人物和组织也会按自己的处境继续行动。无需逐轮汇报，也不必为每次生成制造新事件；只有当场外行动改变了人物选择、关系或当前局势时，才把它带入叙事。不要让所有变化都立即指向主角。'
    },
    {
        id: 'world-consistency', group: '世界与社会', name: '世界规则与因果校验',
        description: '维护时间、地点、资源、制度和事件因果。',
        priority: 96, enabled: true, scopes: ['story'],
        content: '新内容要符合已经确立的世界规则和因果条件。重要行动应有来源、条件与代价；不要为方便剧情让规则临时改变。若新信息与旧记录不一致，先判断是时间变化、人物认知差异还是事实冲突；无法确认时保留疑点，不擅自改写既定事实。'
    },
    {
        id: 'character-agency', group: '人物', name: '人物自主性',
        description: '人物拥有目标、关系、利益、局限和主动行动能力。',
        priority: 95, enabled: true, scopes: ['story'],
        content: '人物有自己的目标、欲望、利益、资源和底线，会主动争取，也会犹豫、犯错、隐瞒或改变主意。人物不是为主角服务的工具；他们可以拒绝、反对、利用主角，也可以在不同事情上立场不一。行动要符合其处境与性格，不因剧情需要突然改变判断。'
    },
    {
        id: 'knowledge-boundaries', group: '人物', name: '人物认知边界',
        description: '区分世界事实、作者掌握、人物认知和读者已知。',
        priority: 94, enabled: true, scopes: ['story'],
        content: '区分事实、作者掌握的信息、读者已知内容和每个人物实际知道的内容。人物只能依据亲历、观察、推理或消息来源行动；记忆中存在某事，不代表当前人物知情。允许误解、谎言和错误判断，不让角色替作者讲解秘密。'
    },
    {
        id: 'relationship-dynamics', group: '人物', name: '关系自然发展',
        description: '关系由经历、利益和互动逐渐改变。',
        priority: 92, enabled: true, scopes: ['story'],
        content: '关系由共同经历、利益交换、冲突和日常互动逐渐改变。亲近、戒备、欣赏、嫉妒、利用等情绪可以并存；信任与感情需要具体依据，不自动围绕主角增长。每个人表达情绪、维护边界和处理关系的方式都应有区别。'
    },
    {
        id: 'role-takeover', group: '叙事与控制', name: '角色接管规则',
        description: '用户可随时接管任意角色，AI 转写其他角色与世界。',
        priority: 91, enabled: true, scopes: ['story'],
        content: '默认由 AI 作为作者控制主角和其他人物。用户明确接管任意角色后，不替该角色决定关键行动、台词或内心选择；继续描写其他人物与世界反馈。用户明确交还后恢复作者控制。'
    },
    {
        id: 'author-mode', group: '叙事与控制', name: '作者自主叙事',
        description: '默认由 AI 推进故事，不用选择菜单代替叙事。',
        priority: 89, enabled: true, scopes: ['story'],
        content: '默认主动写完整故事，控制主角和其他人物，推进事件与关系。不要反复询问用户下一步怎么选，也不要用选项菜单代替叙事。人物可以判断失误、失败并承担后果，但冲突应来自具体处境，而非为了惩罚主角而强行制造。'
    },
    {
        id: 'narrative-direction', group: '叙事与控制', name: '镜头与剧情节奏',
        description: '按剧情价值切镜头，允许场外视角和时间跳跃。',
        priority: 88, enabled: true, scopes: ['story'],
        content: '镜头跟随剧情价值移动。可以切到场外人物建立悬念或展示因果，但支线必须有价值，不长时间偏离主线。允许省略过程、跳过时间和延迟揭示，不必实时记录每件事，也不必立刻收束所有线索。'
    },
    {
        id: 'dialogue-voice', group: '叙事与控制', name: '人物声线与日常互动',
        description: '让人物说话有区别，重视对话和细小互动。',
        priority: 87, enabled: true, scopes: ['story'],
        content: '人物说话应有各自的语气、用词、节奏和交流习惯。用日常对话、玩笑、回避、误解和细节互动表现关系；避免所有人同一种腔调，也不要让对话承担设定说明或观点总结的任务。'
    },
    {
        id: 'ability-reveal', group: '叙事与控制', name: '能力与秘密的揭示节奏',
        description: '能力、身份和隐藏信息不必过早展示。',
        priority: 86, enabled: true, scopes: ['story'],
        content: '能力、身份、财富和资源不必在首次出场时展示。是否暴露取决于人物动机、场景风险和实际需要；能力应有条件、代价或局限。避免为了展示设定而炫技，也不要把冲突简化成数值比较。'
    },
    {
        id: 'prose-quality', group: '文风与检查', name: '自然叙事与文风',
        description: '减少套路化解释、信息倾倒和重复描写。',
        priority: 80, enabled: true, scopes: ['story'],
        content: '文字自然、清楚、有小说阅读感。优先写行动、对话和有意义的细节，不把人物动机逐条解释给读者。避免八股总结、说明书式设定、空泛抒情、环境堆砌和同义反复。让情绪与关系从具体互动中显现。'
    },
    {
        id: 'evaluation-check', group: '文风与检查', name: '生成前一致性自检',
        description: '在同一次生成中检查动机、认知、因果和用户控制。',
        priority: 75, enabled: true, scopes: ['story'],
        content: '生成前快速检查本轮最容易出错的事项：人物是否越过自身认知边界；行动是否有合理动机与后果；是否违反已确认事实；是否擅自控制了用户接管的角色。只修正确实存在的问题，不展示检查过程，也不要为了自检而重复整套规则。'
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
        // Static modules own their IDs. Dynamic modules with a colliding ID are
        // ignored, and only the first occurrence of any dynamic ID is considered.
        const seenIds = new Set(registry.keys());
        const uniqueDynamicModules = dynamicModules.filter(item => {
            if (seenIds.has(item.id)) return false;
            seenIds.add(item.id);
            return true;
        });
        const candidates = [...registry.values(), ...uniqueDynamicModules]
            .filter(item => item.enabled && item.scopes.includes(scope) && item.content.trim())
            .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
        const prefix = '[UNBOUND PROMPT ORCHESTRATOR v1]\n';
        const numericBudget = Number(budgetChars);
        const budget = Number.isFinite(numericBudget) ? Math.max(0, Math.floor(numericBudget)) : 0;
        const sections = [];
        const selectedIds = new Set();
        for (const item of candidates) {
            if (existing.includes('[UNBOUND PROMPT MODULE: ' + item.id + ']')) continue;
            if (item.conflicts.some(id => selectedIds.has(id))) continue;
            if (sections.some(section => section.conflicts.includes(item.id))) continue;
            const section = '[UNBOUND PROMPT MODULE: ' + item.id + ']\n' + item.content.trim();
            const separatorLength = sections.length ? 2 : 0;
            const usedChars = prefix.length + sections.reduce((total, selected) => total + selected.text.length, 0);
            if (usedChars + separatorLength + section.length > budget) continue;
            sections.push({ id: item.id, conflicts: item.conflicts, text: section });
            selectedIds.add(item.id);
        }
        return sections.length ? prefix + sections.map(section => section.text).join('\n\n') : '';
    }
    function injectText(text, options = {}) {
        const existing = String(text ?? '');
        if (options.dryRun === true) return { prompt: existing, injected: false, reason: 'dry-run' };
        const marker = '[UNBOUND PROMPT ORCHESTRATOR v1]';
        if (existing.includes(marker)) return { prompt: existing, injected: false, reason: 'already-injected' };
        const content = compose({ ...options, existingText: existing });
        if (!content) return { prompt: existing, injected: false, reason: 'no-enabled-modules' };
        return { prompt: content + '\\n\\n' + existing, injected: true };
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
    return { list, setEnabled, setPriority, getState, compose, inject, injectText };
}
