import { CREATIVE_ENGINE_CORE } from './creative-engine.js';
import { UNBOUND_ADAPTER } from './adapters/unbound.js';

/**
 * Prompt Orchestrator v1.
 * Author cognition and creative knowledge modules. Local composition; no AI service calls.
 */
export const DEFAULT_PROMPT_MODULES = Object.freeze([
    CREATIVE_ENGINE_CORE,
    UNBOUND_ADAPTER,
    {
        id: 'world-perspectives', group: '世界与社会', name: '世界多面性与阶层视野',
        description: '理解同一社会中不同群体所经历的不同生活现实。',
        priority: 100, enabled: true, scopes: ['story'],
        content: "世界的整体环境不等于每个人实际生活的环境。一个社会可以同时存在残酷竞争、贫困与剥削，也可以存在安逸、繁荣、温情和稳定的生活区域；这些面向并不互相抵消。阶层、财富、权力、职业、地域、教育、社交圈和个人经历，会影响一个人接触到的机会、风险、服务、秩序与信息。资源和关系能够隔离、转移或隐藏一部分风险，但不意味着拥有资源的人没有烦恼，也不意味着资源较少的人必然痛苦、麻木或充满敌意。人物首先是具体的人，其性格、道德、情感、兴趣和生活方式不能由阶层身份直接推导。不要把富人、穷人、官员、商人或普通人写成固定模板，也不要让每个场景都承担展示社会阴暗面的任务。写哪些社会侧面取决于故事、人物和场景本身；无需为了平衡而平均展示，更不能为了证明某种理论而强行安排人物。作者掌握的社会机制不代表人物都理解它；人物只能根据自己的经历、信息渠道和认知能力理解世界。"
    },
    {
        id: 'naming-and-address', group: '人物与文化', name: '人物命名与称谓认知',
        description: '让姓名、别名和称谓符合人物所处的时代与文化环境。',
        priority: 95, enabled: true, scopes: ['story'],
        content: "人物姓名应像社会生活中自然形成的名字，而不是根据人物的叙事重要性、戏剧功能、性格或身份标签套用小说命名模板。命名时结合已知的出生年代、地域、语言文化、家庭背景、父母所处时代的审美与命名习惯，以及当地真实或合理的姓名分布。时代感很重要：不同年代流行的字、组合和命名风格会变化；不能不看出生年代就随手使用带有明显时代印象的名字，也不能仅凭财富、阶层或职业推断名字必然雅致、传统或霸气。一个社会中的名字应有自然分布：常见与少见并存，朴素、时髦、传统、普通甚至不够悦耳的名字都可能存在；不要让所有人都像精心设计过的小说主角，也不要为了避开常见名而堆砌生僻字。名字不必暗示性格、命运、能力或善恶。背景资料不足时，只依据已知信息作轻量、合理的判断，不要为了取名虚构整套家族史。不同世界、地域和文化应遵循各自的语言与命名传统，不要把现代汉语或单一仙侠命名模板套用到所有地方。称谓、昵称、绰号和敬称应随关系、身份、场合与时代自然变化；注意同一人物姓名和称谓的一致性。避免在同一批新人物中无意识地反复使用相同姓名组合或高度相似的命名套路，但不必禁止现实中合理存在的重名。"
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
            if (existing.includes('[CREATIVE ENGINE MODULE: ' + item.id + ']') || existing.includes('[UNBOUND PROMPT MODULE: ' + item.id + ']')) continue;
            if (item.conflicts.some(id => selectedIds.has(id))) continue;
            if (selected.some(other => other.conflicts.includes(item.id))) continue;
            selected.push(item);
            selectedIds.add(item.id);
        }
        const prefix = '[CREATIVE ENGINE PROMPT v1]\n';
        let remaining = Math.max(0, (Number(budgetChars) || 0) - prefix.length);
        const sections = [];
        for (const item of selected) {
            const section = '[CREATIVE ENGINE MODULE: ' + item.id + ']\n' + item.content.trim();
            if (section.length > remaining) continue;
            sections.push(section);
            remaining -= section.length + 2;
        }
        return sections.length ? prefix + sections.join('\n\n') : '';
    }
    function inject(chat, options = {}) {
        if (!Array.isArray(chat) || options.dryRun === true) return { injected: false, reason: 'invalid-or-dry-run' };
        const marker = '[CREATIVE ENGINE PROMPT v1]';
        const legacyMarker = '[UNBOUND PROMPT ORCHESTRATOR v1]';
        if (chat.some(item => typeof item?.content === 'string' && (item.content.includes(marker) || item.content.includes(legacyMarker)))) return { injected: false, reason: 'already-injected' };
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
