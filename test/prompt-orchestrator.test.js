import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from '../modules/prompt-orchestrator.js';

test('creative knowledge library starts with only independent supplement modules', () => {
    const manager = createPromptOrchestrator();
    assert.deepEqual(manager.list().map(item => item.id), ['world-perspectives', 'naming-and-address']);
    assert.ok(manager.compose().includes('[UNBOUND PROMPT MODULE: world-perspectives]'));
    assert.ok(manager.compose().includes('[UNBOUND PROMPT MODULE: naming-and-address]'));
});

test('creative knowledge supplements do not take over role-card or preset responsibilities', () => {
    const content = DEFAULT_PROMPT_MODULES.map(item => item.content).join('\n');
    assert.doesNotMatch(content, /用户接管|作者模式|每轮|必须选择|固定流程/);
    assert.match(content, /不等于每个人实际生活的环境/);
    assert.match(content, /人物首先是具体的人/);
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
    assert.ok(!manager.compose().includes('[UNBOUND PROMPT MODULE: naming-and-address]'));
    const restored = createPromptOrchestrator({ state: manager.getState() });
    assert.ok(!restored.compose().includes('[UNBOUND PROMPT MODULE: naming-and-address]'));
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
    assert.ok(!prompt.includes('[UNBOUND PROMPT MODULE: c]'));
});

test('old saved module states are ignored without breaking the new library', () => {
    const restored = createPromptOrchestrator({
        state: {
            'author-mode': { enabled: false, priority: 1 },
            'world-foundation': { enabled: false, priority: 1 },
            'naming-and-address': { enabled: true, priority: 95 }
        }
    });
    assert.equal(restored.list().length, 2);
    assert.equal(restored.list().find(item => item.id === 'naming-and-address').enabled, true);
    assert.equal(restored.list().find(item => item.id === 'world-perspectives').enabled, true);
});
