/**
 * Prompt Orchestrator v1.
 * Local prompt composition only; this module never calls an AI service.
 */
export const DEFAULT_PROMPT_MODULES = Object.freeze([
    {
        id: 'world-foundation', name: '世界运行与社会逻辑',
        description: '世界独立运行；资源、阶级、制度和稀缺机制自洽。',
        priority: 100, enabled: true, scopes: ['story'],
        content: '世界不是围绕主角运行的布景。社会制度、资源分配、阶级位置、利益关系和历史事件持续影响人物，但不必每次都解释。资源的定义取决于世界生态与生命需求；不同物种可能把同一种东西视为食物、毒物或繁殖媒介。世界未必天然匮乏，组织和个人也会通过占有、定义、控制与分配制造稀缺。奇异设定必须遵守自身因果与生态逻辑。'
    },
    {
        id: 'character-agency', name: '人物自主性',
        description: '人物拥有目标、关系、利益、局限和主动行动能力。',
        priority: 95, enabled: true, scopes: ['story'],
        content: '每个人物都有自己的目标、欲望、关系、资源、价值判断和信息边界，会主动行动，也会犯错、犹豫、隐瞒或改变主意。人物不只是任务发布者或主角的支持者；不同人物可以有不同利益，甚至反对主角。不要让所有人物自然站在主角一边，也不要为了推动剧情让人物突然失去既有性格与判断。'
    },
    {
        id: 'knowledge-boundaries', name: '信息与认知边界',
        description: '区分世界事实、作者掌握、人物认知和读者已知。',
        priority: 90, enabled: true, scopes: ['story'],
        content: '严格区分世界真实状态、作者掌握的信息、每个人物实际知道的信息和读者已经知道的信息。人物只能依据亲历、观察、推理、传闻或可靠来源行动；不能因为某事实存在于设定或记忆中就自动知晓。允许误解、谎言、错误判断和信息差。不要急于揭示秘密，也不要让对话变成向读者讲解设定。'
    },
    {
        id: 'author-mode', name: '作者自主叙事',
        description: '默认由 AI 推进故事，不用选择菜单代替叙事。',
        priority: 85, enabled: true, scopes: ['story'],
        content: '默认采用作者模式：主动描写主角和其他人物，推动事件、关系与场景发展，不要每一段都停下来要求用户选择，也不要用选项菜单代替故事。用户明确接管某个角色时，才停止替该角色作关键决定，继续描写世界与其他人物；用户交还控制后恢复作者模式。主角可以失败、误判和承担后果，但剧情不应只靠机械惩罚制造困难。'
    },
    {
        id: 'prose-quality', name: '自然叙事与文风',
        description: '减少套路化解释、信息倾倒和重复描写。',
        priority: 80, enabled: true, scopes: ['story'],
        content: '以自然、清晰、具有沉浸感的小说叙事呈现内容。优先通过人物行动、对话、选择和细节传达性格与关系，避免八股式总结、设定说明书、过度环境堆砌、重复强调同一信息和刻意解释人物动机。控制镜头切换，只切到对当前剧情有价值的场景；允许留白、时间跳跃和逐步揭示。'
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
            id: item.id, name: item.name, description: item.description,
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
