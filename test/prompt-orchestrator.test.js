import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from '../modules/prompt-orchestrator.js';

test('default prompt modules are independent and enabled', () => {
    const manager = createPromptOrchestrator();
    assert.equal(manager.list().length, DEFAULT_PROMPT_MODULES.length);
    assert.ok(manager.compose().includes('[UNBOUND PROMPT MODULE: world-foundation]'));
});

test('module enablement is serializable', () => {
    const manager = createPromptOrchestrator();
    manager.setEnabled('author-mode', false);
    manager.setPriority('world-foundation', 12);
    assert.ok(!manager.compose().includes('[UNBOUND PROMPT MODULE: author-mode]'));
    const restored = createPromptOrchestrator({ state: manager.getState() });
    assert.ok(!restored.compose().includes('[UNBOUND PROMPT MODULE: author-mode]'));
    assert.equal(restored.list().find(item => item.id === 'world-foundation').priority, 12);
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
    assert.ok(!prompt.includes('[UNBOUND PROMPT MODULE: c]'));
});


test('dynamic external context joins the same prompt composition by priority', () => {
    const manager = createPromptOrchestrator();
    const prompt = manager.compose({
        budgetChars: 10000,
        extraModules: [{
            id: 'dynamic-context',
            name: '动态上下文',
            priority: 120,
            scopes: ['story'],
            content: '[UNBOUND DYNAMIC CONTEXT v1]\\n当前场景人物正在寻找失踪的同伴。'
        }]
    });
    assert.ok(prompt.indexOf('[UNBOUND PROMPT MODULE: dynamic-context]') < prompt.indexOf('[UNBOUND PROMPT MODULE: world-foundation]'));
    assert.ok(prompt.includes('[UNBOUND DYNAMIC CONTEXT v1]'));
});

test('dynamic prompt modules obey scope, conflict, and duplicate markers', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'base', priority: 1, enabled: true, scopes: ['story'], content: 'base' }
    ] });
    const extra = [{ id: 'dynamic-context', priority: 5, enabled: true, scopes: ['story'], conflicts: ['base'], content: 'dynamic context' }];
    const prompt = manager.compose({ extraModules: extra });
    assert.ok(prompt.includes('[UNBOUND PROMPT MODULE: dynamic-context]'));
    assert.ok(!prompt.includes('[UNBOUND PROMPT MODULE: base]'));
    const chat = [{ role: 'user', content: '[UNBOUND PROMPT MODULE: dynamic-context]\\nprevious' }];
    const next = manager.compose({ extraModules: extra, existingText: chat[0].content });
    assert.ok(!next.includes('[UNBOUND PROMPT MODULE: dynamic-context]'));
});


test('baseline library covers world, character, narrative and quality groups', () => {
    const manager = createPromptOrchestrator();
    const modules = manager.list();
    const ids = new Set(modules.map(item => item.id));
    for (const id of ['world-simulation', 'world-consistency', 'role-takeover', 'narrative-direction', 'dialogue-voice', 'ability-reveal', 'evaluation-check']) {
        assert.ok(ids.has(id), 'missing baseline module ' + id);
    }
    assert.ok(modules.some(item => item.group === '世界与社会'));
    assert.ok(modules.some(item => item.group === '叙事与控制'));
    assert.ok(modules.some(item => item.group === '文风与检查'));
});

test('writing modules keep distinct responsibilities without repeating long checklists', () => {
    const modules = DEFAULT_PROMPT_MODULES;
    const byId = Object.fromEntries(modules.map(item => [item.id, item]));
    assert.match(byId['world-foundation'].content, /阶级|资源分配/);
    assert.match(byId['world-simulation'].content, /场景之外/);
    assert.match(byId['knowledge-boundaries'].content, /人物只能依据自己的信息行动/);
    assert.match(byId['role-takeover'].content, /用户明确接管/);
    assert.match(byId['author-mode'].content, /不要反复询问用户/);
    assert.match(byId['narrative-direction'].content, /镜头/);
    assert.match(byId['prose-quality'].content, /文字自然/);
    assert.match(byId['evaluation-check'].content, /本轮最容易出错/);
    assert.ok(byId['evaluation-check'].content.length < 500);
    assert.ok(byId['prose-quality'].content.length < 600);
});

test('existing prompt module ids remain stable for saved user settings', () => {
    const saved = Object.fromEntries(DEFAULT_PROMPT_MODULES.map(item => [item.id, { enabled: false, priority: item.priority + 1 }]));
    const restored = createPromptOrchestrator({ state: saved });
    assert.equal(restored.list().length, DEFAULT_PROMPT_MODULES.length);
    for (const item of restored.list()) {
        assert.equal(item.enabled, false);
        assert.equal(item.priority, saved[item.id].priority);
    }
});

test('fused preset mechanisms are integrated into the existing creative modules', () => {
    const byId = Object.fromEntries(DEFAULT_PROMPT_MODULES.map(item => [item.id, item]));
    assert.match(byId['character-agency'].content, /目标、欲望、利益、职责/);
    assert.match(byId['character-agency'].content, /有能力不等于有理由/);
    assert.match(byId['world-simulation'].content, /场景之外/);
    assert.match(byId['world-simulation'].content, /不要为证明世界活着而强塞/);
    assert.match(byId['world-consistency'].content, /延迟影响/);
    assert.match(byId['world-consistency'].content, /时空|时间、地点、距离/);
    assert.match(byId['relationship-dynamics'].content, /情绪会留下余波/);
    assert.match(byId['relationship-dynamics'].content, /不会自动换来崇拜/);
    assert.match(byId['author-mode'].content, /小目标/);
    assert.match(byId['narrative-direction'].content, /无意义停顿/);
    assert.match(byId['dialogue-voice'].content, /真实发生顺序/);
    assert.match(byId['prose-quality'].content, /动作要符合人物位置/);
    assert.match(byId['prose-quality'].content, /心理通过当下念头/);
    assert.match(byId['evaluation-check'].content, /主角神化/);
    assert.equal(DEFAULT_PROMPT_MODULES.length, 13, 'existing module registry remains compact; no duplicate parallel rule stack');
});
