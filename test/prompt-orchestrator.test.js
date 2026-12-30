import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from '../modules/prompt-orchestrator.js';
import { CREATIVE_ENGINE_CORE } from '../modules/creative-engine.js';

test('creative engine includes its author core and independent supplements', () => {
    const manager = createPromptOrchestrator();
    assert.deepEqual(manager.list().map(item => item.id), ['author-foundation', 'unbound-interaction', 'world-perspectives', 'naming-and-address']);
    assert.ok(manager.compose().includes('[CREATIVE ENGINE MODULE: author-foundation]'));
    assert.ok(manager.compose().includes('[CREATIVE ENGINE MODULE: world-perspectives]'));
    assert.ok(manager.compose().includes('[CREATIVE ENGINE MODULE: naming-and-address]'));
});

test('creative engine provides author cognition without imposing a rigid writing formula', () => {
    const content = CREATIVE_ENGINE_CORE.content;
    assert.doesNotMatch(content, /必须选择|固定流程|每次写作前完成一套冗长检查/);
    assert.doesNotMatch(content, /《无界》|用户可以随时接管任意角色/);
    assert.match(content, /单主角、多主角、群像/);
    assert.match(content, /世界客观发生的真相/);
    assert.match(content, /初次阅读的读者位置/);
    assert.match(content, /改变环境条件、带来机会、压力/);
    assert.match(content, /相关性激活/);
    assert.match(content, /叙事声音/);
    const supplements = DEFAULT_PROMPT_MODULES.filter(item => item.id !== 'author-foundation').map(item => item.content).join('\n');
    assert.match(supplements, /不等于每个人实际生活的环境/);
    assert.match(supplements, /人物首先是具体的人/);
});


test('creative engine includes practical writing craft without hard-coded chapter formulas', () => {
    const content = CREATIVE_ENGINE_CORE.content;
    assert.match(content, /场景写作与人物表现/);
    assert.match(content, /对话不只是传递信息/);
    assert.match(content, /情节组织与因果/);
    assert.match(content, /节奏、结构与转场/);
    assert.match(content, /不是每章必备指标/);
    assert.match(content, /心理描写、动作描写和叙述解释可以并用/);
    assert.doesNotMatch(content, /作者签约|稿费|平台运营|读者数据模拟/);
});

test('naming module considers era and culture without class or narrative-role stereotypes', () => {
    const naming = DEFAULT_PROMPT_MODULES.find(item => item.id === 'naming-and-address');
    assert.ok(naming);
    assert.match(naming.content, /出生年代/);
    assert.match(naming.content, /地域、语言文化/);
    assert.match(naming.content, /叙事重要性/);
    assert.match(naming.content, /不必禁止现实中合理存在的重名/);
    assert.match(naming.content, /不要为了避开常见名而堆砌生僻字/);
});

test('module enablement and priority are serializable', () => {
    const manager = createPromptOrchestrator();
    manager.setEnabled('naming-and-address', false);
    manager.setPriority('world-perspectives', 12);
    assert.ok(!manager.compose().includes('[CREATIVE ENGINE MODULE: naming-and-address]'));
    const restored = createPromptOrchestrator({ state: manager.getState() });
    assert.ok(!restored.compose().includes('[CREATIVE ENGINE MODULE: naming-and-address]'));
    assert.equal(restored.list().find(item => item.id === 'world-perspectives').priority, 12);
});

test('priority and character budget are respected', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'low', priority: 1, content: 'low content', enabled: true, scopes: ['story'] },
        { id: 'high', priority: 10, content: 'high content', enabled: true, scopes: ['story'] }
    ] });
    const prompt = manager.compose({ budgetChars: 1000 });
    assert.ok(prompt.indexOf('high') < prompt.indexOf('low'));
    assert.equal(manager.compose({ budgetChars: 5 }), '');
});

test('injection is idempotent and dry-run does not mutate chat', () => {
    const manager = createPromptOrchestrator();
    const dryChat = [{ role: 'user', content: 'hello' }];
    assert.equal(manager.inject(dryChat, { dryRun: true }).injected, false);
    assert.equal(dryChat.length, 1);
    const chat = [{ role: 'user', content: 'hello' }];
    assert.equal(manager.inject(chat).injected, true);
    const count = chat.length;
    assert.equal(manager.inject(chat).injected, false);
    assert.equal(chat.length, count);
});

test('scope and declared conflicts are respected', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'a', priority: 2, content: 'A', enabled: true, scopes: ['story'], conflicts: ['b'] },
        { id: 'b', priority: 1, content: 'B', enabled: true, scopes: ['story'] },
        { id: 'c', priority: 3, content: 'C', enabled: true, scopes: ['other'] }
    ] });
    const prompt = manager.compose();
    assert.ok(prompt.includes('A'));
    assert.ok(!prompt.includes('\nB'));
    assert.ok(!prompt.includes('[CREATIVE ENGINE MODULE: c]'));
});

test('old saved module states are ignored without breaking the new library', () => {
    const restored = createPromptOrchestrator({
        state: {
            'author-mode': { enabled: false, priority: 1 },
            'world-foundation': { enabled: false, priority: 1 },
            'naming-and-address': { enabled: true, priority: 95 }
        }
    });
    assert.equal(restored.list().length, 4);
    assert.equal(restored.list().find(item => item.id === 'author-foundation').enabled, true);
    assert.equal(restored.list().find(item => item.id === 'naming-and-address').enabled, true);
    assert.equal(restored.list().find(item => item.id === 'world-perspectives').enabled, true);
    assert.equal(restored.list().find(item => item.id === 'unbound-interaction').enabled, false);
});
