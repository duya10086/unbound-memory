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


test('dynamic memory context joins the same prompt composition by priority', () => {
    const manager = createPromptOrchestrator();
    const prompt = manager.compose({
        budgetChars: 10000,
        extraModules: [{
            id: 'memory-context',
            name: '会话记忆',
            priority: 120,
            scopes: ['story'],
            content: '[UNBOUND MEMORY SYSTEM v1]\\n当前人物正在寻找失踪的同伴。'
        }]
    });
    assert.ok(prompt.indexOf('[UNBOUND PROMPT MODULE: memory-context]') < prompt.indexOf('[UNBOUND PROMPT MODULE: world-foundation]'));
    assert.ok(prompt.includes('[UNBOUND MEMORY SYSTEM v1]'));
});

test('dynamic prompt modules obey scope, conflict, and duplicate markers', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'base', priority: 1, enabled: true, scopes: ['story'], content: 'base' }
    ] });
    const extra = [{ id: 'memory-context', priority: 5, enabled: true, scopes: ['story'], conflicts: ['base'], content: 'memory' }];
    const prompt = manager.compose({ extraModules: extra });
    assert.ok(prompt.includes('[UNBOUND PROMPT MODULE: memory-context]'));
    assert.ok(!prompt.includes('[UNBOUND PROMPT MODULE: base]'));
    const chat = [{ role: 'user', content: '[UNBOUND PROMPT MODULE: memory-context]\\nprevious' }];
    const next = manager.compose({ extraModules: extra, existingText: chat[0].content });
    assert.ok(!next.includes('[UNBOUND PROMPT MODULE: memory-context]'));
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
    assert.match(byId['knowledge-boundaries'].content, /人物实际知道/);
    assert.match(byId['role-takeover'].content, /用户明确接管/);
    assert.match(byId['author-mode'].content, /不要反复询问用户/);
    assert.match(byId['narrative-direction'].content, /镜头/);
    assert.match(byId['prose-quality'].content, /文字自然/);
    assert.match(byId['evaluation-check'].content, /本轮最容易出错/);
    assert.ok(byId['evaluation-check'].content.length < 300);
    assert.ok(byId['prose-quality'].content.length < 300);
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


test('dynamic modules cannot shadow static IDs or duplicate another dynamic module', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'foundation', priority: 1, enabled: true, scopes: ['story'], content: 'trusted static content' }
    ] });
    const prompt = manager.compose({ extraModules: [
        { id: 'foundation', priority: 100, content: 'shadow content' },
        { id: 'memory-context', priority: 90, content: 'first memory' },
        { id: 'memory-context', priority: 80, content: 'duplicate memory' }
    ] });
    assert.ok(prompt.includes('trusted static content'));
    assert.ok(!prompt.includes('shadow content'));
    assert.ok(prompt.includes('first memory'));
    assert.ok(!prompt.includes('duplicate memory'));
    assert.equal((prompt.match(/UNBOUND PROMPT MODULE: memory-context/g) ?? []).length, 1);
});

test('prompt budget includes headers and separators exactly', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'a', priority: 2, content: 'A', enabled: true, scopes: ['story'] },
        { id: 'b', priority: 1, content: 'B', enabled: true, scopes: ['story'] }
    ] });
    const full = manager.compose({ budgetChars: 1000 });
    assert.equal(manager.compose({ budgetChars: full.length }), full);
    const shorter = manager.compose({ budgetChars: full.length - 1 });
    assert.ok(shorter.length <= full.length - 1);
    assert.notEqual(shorter, full);
    assert.ok(full.length <= 1000);
});

test('a module skipped for budget does not block a smaller conflicting fallback', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'large', priority: 10, content: 'x'.repeat(200), enabled: true, scopes: ['story'], conflicts: ['fallback'] },
        { id: 'fallback', priority: 1, content: 'small fallback', enabled: true, scopes: ['story'] }
    ] });
    const prompt = manager.compose({ budgetChars: 120 });
    assert.ok(!prompt.includes('[UNBOUND PROMPT MODULE: large]'));
    assert.ok(prompt.includes('[UNBOUND PROMPT MODULE: fallback]'));
});


test('text completion injection is supported and idempotent', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'story-rule', name: '叙事规则', priority: 10, enabled: true, scopes: ['story'], content: '保持人物认知边界。' }
    ] });
    const first = manager.injectText('故事正文提示词');
    assert.equal(first.injected, true);
    assert.ok(first.prompt.startsWith('[UNBOUND PROMPT ORCHESTRATOR v1]'));
    assert.ok(first.prompt.includes('故事正文提示词'));
    const second = manager.injectText(first.prompt);
    assert.equal(second.injected, false);
    assert.equal(second.prompt, first.prompt);
});

test('text completion injection supports dynamic memory context in the same budget', () => {
    const manager = createPromptOrchestrator({ modules: [
        { id: 'story-rule', priority: 10, enabled: true, scopes: ['story'], content: '叙事规则' }
    ] });
    const result = manager.injectText('原始提示词', {
        budgetChars: 2000,
        extraModules: [{ id: 'memory-context', priority: 120, scopes: ['story'], content: '当前状态：人物正在寻找同伴。' }]
    });
    assert.equal(result.injected, true);
    assert.ok(result.prompt.indexOf('[UNBOUND PROMPT MODULE: memory-context]') < result.prompt.indexOf('[UNBOUND PROMPT MODULE: story-rule]'));
});
