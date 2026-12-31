import { mountLibraryCenter } from './modules/library-center.js';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from './modules/prompt-orchestrator.js';
import { githubService } from './core/github-service.js';
import { createModuleManager } from './core/module-manager.js';
import { createSillyTavernAdapter } from './adapters/sillytavern-1.19.1.js';
import { createMemoryEngine } from './modules/memory/index.js';
import { getOrCreateMemoryChatId, getCurrentRawChat, injectMemoryMessage } from './modules/memory/sillytavern-bridge.js';
import { mountMemoryPanel } from './modules/memory/memory-panel.js';

const EXT_ID = 'unbound-memory';
const CURRENT_VERSION = '0.5.15-beta';
const UPDATE_REPOSITORY = 'https://github.com/duya10086/unbound-memory';
const UPDATE_MANIFEST_API = 'https://api.github.com/repos/duya10086/unbound-memory/contents/manifest.json?ref=main';
const UPDATE_ARCHIVE_URL = githubService.archiveUrl('duya10086/unbound-memory', 'main');
let updateAvailable = false;
let updatePackageUrl = '';
let updateAdapter;
const DEFAULT_SETTINGS = {
    promptModuleStates: {},
    promptBudgetChars: 10000,
    memoryBudgetChars: 6000,
};

let ctx;
let eventSource;
let eventTypes;
let settings = { ...DEFAULT_SETTINGS };
let panel;
let promptOrchestrator;
let moduleManager;
let promptListeners = [];
let memoryEngine;
let memoryPanel;
let memoryListeners = [];
let memorySyncQueue = Promise.resolve();
let memoryPromptTask = Promise.resolve();
let lastStatus = '等待初始化';

async function loadSettings() {
    const saved = ctx?.extensionSettings?.[EXT_ID];
    if (saved && typeof saved === 'object') settings = { ...DEFAULT_SETTINGS, ...saved };
}

async function saveSettings() {
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[EXT_ID] = { ...settings };
        ctx.saveSettingsDebounced?.();
    }
}

function stripLegacyMemoryProtocol(chat) {
    if (!Array.isArray(chat)) return 0;
    let stripped = 0;
    const clean = value => {
        if (typeof value !== 'string') return value;
        return value.replace(/<UNBOUND_MEMORY_V1>[\s\S]*?(?:<\/UNBOUND_MEMORY_V1>|$)/g, () => {
            stripped++;
            return '';
        });
    };
    for (const message of chat) {
        if (!message || typeof message !== 'object') continue;
        if (typeof message.content === 'string') message.content = clean(message.content);
        else if (Array.isArray(message.content)) {
            for (const part of message.content) {
                if (part && typeof part === 'object' && typeof part.text === 'string') part.text = clean(part.text);
            }
        }
    }
    return stripped;
}

async function onPromptReady(eventData) {
    if (!Array.isArray(eventData?.chat) || eventData?.dryRun === true) return;
    // Compatibility guard: old chats may contain machine-only memory blocks.
    // The parked memory database is never loaded, written, or queried here.
    stripLegacyMemoryProtocol(eventData.chat);
    promptOrchestrator?.inject(eventData.chat, {
        scope: 'story',
        budgetChars: settings.promptBudgetChars ?? 10000,
    });
    updatePanel();
}

function bindPromptEvents() {
    const eventName = eventTypes?.CHAT_COMPLETION_PROMPT_READY;
    if (!eventName) return;
    const handler = async eventData => {
        try { await onPromptReady(eventData); }
        catch (error) { setStatus('提示词编排失败：' + error.message, false); }
    };
    eventSource.on(eventName, handler);
    promptListeners.push([eventName, handler]);
}

function unbindPromptEvents() {
    if (eventSource) for (const [eventName, handler] of promptListeners) eventSource.removeListener?.(eventName, handler);
    promptListeners = [];
}

function currentSillyTavernContext() {
    return globalThis.SillyTavern?.getContext?.() ?? ctx;
}

async function syncActiveChat(full = false) {
    if (!memoryEngine) return;
    const context = currentSillyTavernContext();
    if (!context?.chatMetadata || !Array.isArray(context?.chat)) {
        setStatus('记忆引擎已启动；打开一个聊天后会自动建立历史索引。');
        return;
    }
    const chatId = await getOrCreateMemoryChatId(context);
    const chat = getCurrentRawChat(context);
    if (full) await memoryEngine.indexChat(chat, { chatId });
    else await memoryEngine.syncChat(chat, { chatId });
    memoryPanel?.setStatus('当前聊天历史已同步：' + chat.length + ' 条消息。');
}

function enqueueMemorySync(full = false) {
    memorySyncQueue = memorySyncQueue
        .then(() => syncActiveChat(full))
        .catch(error => setStatus('记忆索引失败：' + error.message, false));
    return memorySyncQueue;
}

async function onMemoryPromptReady(eventData) {
    if (!memoryEngine || !Array.isArray(eventData?.chat) || eventData?.dryRun === true) return;
    await enqueueMemorySync(false);
    const context = currentSillyTavernContext();
    const chatId = await getOrCreateMemoryChatId(context);
    const prepared = await memoryEngine.prepareContext(eventData.chat, {
        chatId,
        budgetChars: settings.memoryBudgetChars ?? 6000,
        recentCount: 8,
        memoryLimit: 8,
        historyLimit: 4,
    });
    memoryPanel?.setPreview(prepared.content);
    if (prepared.content && injectMemoryMessage(eventData.chat, prepared.content)) {
        memoryPanel?.setStatus('本轮已预载 ' + prepared.result.memories.length + ' 条记忆、' + prepared.result.messages.length + ' 条历史原文。');
    }
}

function bindMemoryEvents() {
    const bind = (eventName, handler) => {
        if (!eventName) return;
        eventSource.on(eventName, handler);
        memoryListeners.push([eventName, handler]);
    };
    const syncHandler = () => enqueueMemorySync(false);
    bind(eventTypes?.MESSAGE_SENT, syncHandler);
    bind(eventTypes?.MESSAGE_RECEIVED, syncHandler);
    bind(eventTypes?.CHAT_CHANGED, () => enqueueMemorySync(false));
    bind(eventTypes?.CHAT_COMPLETION_PROMPT_READY, eventData => {
        memoryPromptTask = memoryPromptTask.then(() => onMemoryPromptReady(eventData))
            .catch(error => setStatus('记忆预加载失败：' + error.message, false));
        return memoryPromptTask;
    });
}

function unbindMemoryEvents() {
    if (eventSource) for (const [eventName, handler] of memoryListeners) eventSource.removeListener?.(eventName, handler);
    memoryListeners = [];
    memorySyncQueue = Promise.resolve();
}

function setStatus(message, good = true) {
    lastStatus = message;
    if (panel) {
        const el = panel.querySelector('#ubm-status');
        if (el) {
            el.textContent = message;
            el.dataset.state = good ? 'good' : 'bad';
        }
    }
}

function addText(parent, tag, text, className = '') {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    parent.append(el);
    return el;
}

function setUpdateInfo(message, state = 'neutral') {
    const info = document.getElementById('ubm-update-info');
    if (!info) return;
    info.textContent = message;
    info.dataset.state = state;
}

function decodeBase64Utf8(value) {
    const binary = atob(String(value ?? '').replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

function compareVersions(left, right) {
    const parse = value => {
        const match = String(value).trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
        return match ? { numbers: match.slice(1, 4).map(Number), prerelease: match[4] ?? null } : null;
    };
    const a = parse(left);
    const b = parse(right);
    if (!a || !b) return null;
    for (let index = 0; index < 3; index++) {
        if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] > b.numbers[index] ? 1 : -1;
    }
    if (a.prerelease === b.prerelease) return 0;
    if (a.prerelease === null) return 1;
    if (b.prerelease === null) return -1;
    return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true });
}

async function fetchLatestManifest() {
    const response = await githubService.fetch(UPDATE_MANIFEST_API);
    if (!response.ok) {
        const detail = response.status === 403 || response.status === 429
            ? 'GitHub API 请求次数受限，请稍后再试。'
            : 'GitHub 版本接口返回 HTTP ' + response.status;
        throw new Error(detail);
    }
    const file = await response.json();
    if (file.type !== 'file' || typeof file.content !== 'string') throw new Error('GitHub 返回的 manifest.json 格式不正确。');
    const manifest = JSON.parse(decodeBase64Utf8(file.content));
    if (typeof manifest.version !== 'string' || !manifest.version.trim()) throw new Error('远程 manifest.json 缺少有效版本号。');
    const homePage = String(manifest.homePage || '').replace(/\.git$/i, '').replace(/\/$/, '').toLowerCase();
    if (homePage && homePage !== UPDATE_REPOSITORY.toLowerCase()) throw new Error('远程版本清单的仓库地址不匹配，已停止更新。');
    return manifest;
}

async function checkForUpdates() {
    const checkButton = document.getElementById('ubm-check-updates');
    const updateLink = document.getElementById('ubm-install-update');
    const updateButton = document.getElementById('ubm-update-now');
    if (!checkButton || !updateLink || !updateButton) return;
    checkButton.disabled = true;
    updateLink.hidden = true;
    updateButton.hidden = true;
    updateAvailable = false;
    updatePackageUrl = '';
    setUpdateInfo('正在通过 GitHub API 检查官方版本……');
    try {
        const remoteManifest = await fetchLatestManifest();
        const latestVersion = remoteManifest.version.trim();
        const comparison = compareVersions(latestVersion, CURRENT_VERSION);
        if (comparison === null) throw new Error('无法比较版本号：本地或远程版本格式不受支持。');
        if (comparison > 0) {
            updateAvailable = true;
            updatePackageUrl = UPDATE_ARCHIVE_URL;
            updateLink.href = updatePackageUrl;
            updateLink.hidden = false;
            updateButton.hidden = false;
            setUpdateInfo('发现新版本：当前 ' + CURRENT_VERSION + ' → 最新 ' + latestVersion + '。可以先尝试酒馆服务器更新；如果 Git 拉取超时，可下载 ZIP 备用。', 'update');
        } else if (comparison === 0) {
            setUpdateInfo('已是最新版本：' + CURRENT_VERSION + '。', 'good');
        } else {
            setUpdateInfo('远程版本 ' + latestVersion + ' 低于当前版本 ' + CURRENT_VERSION + '；为避免降级，未提供更新包。', 'neutral');
        }
    } catch (error) {
        setUpdateInfo('检查更新失败：' + error.message, 'bad');
    } finally {
        checkButton.disabled = false;
    }
}


async function runExtensionUpdate() {
    const button = document.getElementById('ubm-update-now');
    const zipLink = document.getElementById('ubm-install-update');
    const scope = document.getElementById('ubm-update-scope')?.value ?? 'user';
    if (!button || !updateAvailable) return;
    button.disabled = true;
    const previous = button.textContent;
    button.textContent = '正在更新…';
    setUpdateInfo('正在请求酒馆服务器更新插件，请稍候……');
    try {
        updateAdapter ??= createSillyTavernAdapter();
        const result = await updateAdapter.updateExtension(EXT_ID, { global: scope === 'global' });
        if (result.isUpToDate) {
            setUpdateInfo('酒馆服务器报告当前 Git 版本已是最新（' + result.shortCommitHash + '）。如果版本清单仍显示有更新，请检查安装分支。', 'good');
        } else {
            setUpdateInfo('插件文件已由酒馆服务器更新到 ' + result.shortCommitHash + '。请刷新酒馆页面加载新版本；不要清除浏览器站点数据。', 'good');
            updateAvailable = false;
            button.hidden = true;
        }
    } catch (error) {
        setUpdateInfo('酒馆自动更新失败：' + error.message + '。可以使用 ZIP 备用包；下载后备份并替换插件目录，再刷新酒馆。', 'bad');
        if (zipLink) zipLink.hidden = false;
    } finally {
        button.disabled = false;
        button.textContent = previous;
    }
}

function initializePromptOrchestrator() {
    promptOrchestrator = createPromptOrchestrator({
        modules: DEFAULT_PROMPT_MODULES,
        state: settings.promptModuleStates ?? {},
        maxChars: settings.promptBudgetChars ?? 10000,
    });
}

function renderPromptModules() {
    const container = document.getElementById('ubt-prompt-module-list');
    if (!container) return;
    container.replaceChildren();
    if (!promptOrchestrator) {
        addText(container, 'p', '先启用上方的「创作引擎」，再管理创作原则模块。', 'ubm-note');
        return;
    }
    const modules = promptOrchestrator.list();
    const groups = new Map();
    for (const module of modules) {
        if (!groups.has(module.group)) groups.set(module.group, []);
        groups.get(module.group).push(module);
    }
    for (const [groupName, items] of groups) {
        const section = document.createElement('details');
        section.className = 'ubt-prompt-category';
        const summary = document.createElement('summary');
        const heading = document.createElement('span');
        heading.className = 'ubt-prompt-category-name';
        heading.textContent = groupName;
        const count = document.createElement('span');
        count.className = 'ubt-prompt-category-count';
        count.textContent = items.filter(item => item.enabled).length + ' / ' + items.length + ' 已启用';
        summary.append(heading, count);
        section.append(summary);
        const list = document.createElement('div');
        list.className = 'ubt-prompt-rule-list';
        for (const module of items) {
            const card = document.createElement('article');
            card.className = 'ubt-prompt-rule';
            const details = document.createElement('details');
            details.className = 'ubt-prompt-rule-details';
            const ruleSummary = document.createElement('summary');
            const copy = document.createElement('span');
            copy.className = 'ubt-prompt-rule-copy';
            addText(copy, 'strong', module.name);
            addText(copy, 'small', module.description);
            const priority = document.createElement('span');
            priority.className = 'ubt-prompt-rule-priority';
            priority.textContent = module.priority >= 90 ? '高优先级' : module.priority >= 80 ? '普通优先级' : '低优先级';
            ruleSummary.append(copy, priority);
            ruleSummary.setAttribute('aria-label', '展开查看规则内容和高级设置');
            details.append(ruleSummary);
            const ruleContent = document.createElement('p');
            ruleContent.className = 'ubt-prompt-rule-content';
            ruleContent.textContent = module.content;
            details.append(ruleContent);
            const advanced = document.createElement('div');
            advanced.className = 'ubt-prompt-rule-advanced';
            const label = document.createElement('label');
            label.textContent = '注入优先级';
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '0';
            input.max = '200';
            input.step = '1';
            input.value = String(module.priority);
            input.setAttribute('aria-label', module.name + '的注入优先级');
            const save = document.createElement('button');
            save.type = 'button';
            save.textContent = '保存优先级';
            save.addEventListener('click', async () => {
                const value = Number(input.value);
                if (!Number.isInteger(value) || value < 0 || value > 200) {
                    setStatus('优先级请输入 0 到 200 的整数', false);
                    return;
                }
                promptOrchestrator.setPriority(module.id, value);
                settings.promptModuleStates = promptOrchestrator.getState();
                await saveSettings();
                renderPromptModules();
                setStatus(module.name + '的注入优先级已保存');
            });
            label.append(input);
            advanced.append(label, save);
            details.append(advanced);
            const control = document.createElement('label');
            control.className = 'ubt-switch-control ubt-prompt-rule-switch';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = module.enabled;
            checkbox.setAttribute('aria-label', (module.enabled ? '停用' : '启用') + module.name);
            const track = document.createElement('span');
            track.className = 'ubt-switch-track';
            control.append(checkbox, track);
            checkbox.addEventListener('change', async () => {
                checkbox.disabled = true;
                promptOrchestrator.setEnabled(module.id, checkbox.checked);
                settings.promptModuleStates = promptOrchestrator.getState();
                try {
                    await saveSettings();
                    renderPromptModules();
                    setStatus(module.name + (checkbox.checked ? '已加入提示词' : '已从提示词中停用'));
                } catch (error) {
                    setStatus('保存失败：' + error.message, false);
                    renderPromptModules();
                }
            });
            card.append(details, control);
            list.append(card);
        }
        section.append(list);
        container.append(section);
    }
}


function registerApplicationModules() {
    moduleManager = createModuleManager({
        onError: (message, error) => console.error(message, error),
    });
    moduleManager.register({
        id: 'prompt-orchestrator',
        name: '创作引擎',
        description: '管理作者核心认知与专项创作知识。',
        enabled: settings.moduleStates?.['prompt-orchestrator'] !== false,
        start: () => { initializePromptOrchestrator(); bindPromptEvents(); },
        stop: () => { unbindPromptEvents(); promptOrchestrator = null; },
        getStatus: () => promptOrchestrator ? '运行中' : '已停用',
    });
    moduleManager.register({
        id: 'memory-engine',
        name: '记忆引擎',
        description: '本地保存聊天历史，自动预载相关记忆并提供历史检索。',
        enabled: settings.moduleStates?.['memory-engine'] === true,
        start: async () => {
            memoryEngine = await createMemoryEngine();
            try {
                bindMemoryEvents();
                await enqueueMemorySync(false);
                const container = document.querySelector('#ubt-memory-center');
                if (!container) throw new Error('记忆面板容器尚未挂载。');
                memoryPanel = mountMemoryPanel(container, {
                    engine: memoryEngine,
                    getChatId: () => getOrCreateMemoryChatId(currentSillyTavernContext()),
                    getCurrentChat: () => getCurrentRawChat(currentSillyTavernContext()),
                });
                await memoryPanel.refresh();
            } catch (error) {
                const pending = Promise.allSettled([memorySyncQueue, memoryPromptTask]);
                unbindMemoryEvents();
                await pending;
                memoryEngine.close();
                memoryEngine = null;
                memoryPromptTask = Promise.resolve();
                throw error;
            }
        },
        stop: async () => {
            const pending = Promise.allSettled([memorySyncQueue, memoryPromptTask]);
            unbindMemoryEvents();
            await pending;
            memoryPanel?.destroy();
            memoryPanel = null;
            memoryEngine?.close();
            memoryEngine = null;
            memoryPromptTask = Promise.resolve();
        },
        getStatus: () => memoryEngine ? '运行中' : '未启动',
    });
    moduleManager.register({
        id: 'resource-center',
        name: '资源中心',
        description: '通过统一终端入口管理 GitHub 资源。',
        enabled: settings.moduleStates?.['resource-center'] !== false,
        start: () => {
            const container = document.querySelector('#ubt-library-center');
            if (!container) throw new Error('资源中心容器尚未挂载。');
            mountLibraryCenter(container);
        },
        stop: () => document.querySelector('#ubt-library-center')?.replaceChildren(),
        getStatus: () => document.querySelector('#ubt-library-center')?.childElementCount ? '运行中' : '未挂载',
    });
}

function renderApplicationModules() {
    const container = document.getElementById('ubt-app-module-list');
    if (!container || !moduleManager) return;
    container.replaceChildren();
    for (const module of moduleManager.list()) {
        const card = document.createElement('article');
        card.className = 'ubt-app-module-card';
        const copy = document.createElement('div');
        copy.className = 'ubt-app-module-copy';
        addText(copy, 'strong', module.name);
        addText(copy, 'small', module.description);
        const status = document.createElement('span');
        status.className = 'ubt-app-module-status';
        status.textContent = module.enabled ? (module.started ? '运行中' : '已启用，等待运行') : '已停用';
        status.dataset.state = module.enabled ? (module.started ? 'active' : 'pending') : 'off';
        const control = document.createElement('label');
        control.className = 'ubt-switch-control';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = module.enabled;
        checkbox.setAttribute('aria-label', (module.enabled ? '停用' : '启用') + module.name);
        const track = document.createElement('span');
        track.className = 'ubt-switch-track';
        control.append(checkbox, track);
        checkbox.addEventListener('change', async () => {
            const next = checkbox.checked;
            checkbox.disabled = true;
            card.classList.add('is-busy');
            try {
                await moduleManager.setEnabled(module.id, next, { context: ctx });
                settings.moduleStates = Object.fromEntries(moduleManager.list().map(item => [item.id, item.enabled]));
                await saveSettings();
                renderApplicationModules();
                renderPromptModules();
                setStatus(module.name + (next ? '已启用' : '已停用'));
            } catch (error) {
                setStatus(module.name + '切换失败：' + error.message, false);
                renderApplicationModules();
            }
        });
        const top = document.createElement('div');
        top.className = 'ubt-app-module-top';
        top.append(copy, control);
        card.append(top, status);
        container.append(card);
    }
}

function setTerminalView(view) {
    const available = ['overview', 'modules', 'memory', 'resources', 'updates'];
    const target = available.includes(view) ? view : 'overview';
    const scope = document.getElementById('ubm-extension-root') ?? document;
    for (const name of available) {
        const section = scope.querySelector('#ubt-terminal-view-' + name);
        if (section) section.hidden = name !== target;
    }
    for (const button of scope.querySelectorAll('[data-terminal-view]')) {
        const active = button.dataset.terminalView === target;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    }
}

function mountPanel() {
    if (document.getElementById('ubm-extension-root')) return;
    const settingsHost = document.querySelector('#extensions_settings');
    if (!settingsHost) throw new Error('找不到酒馆扩展设置容器 #extensions_settings，无法挂载无界终端页面');

    const root = document.createElement('div');
    root.id = 'ubm-extension-root';
    root.className = 'inline-drawer';
    root.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>无界终端（Beta）</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down"></div>
      </div>
      <div class="inline-drawer-content ubm-drawer-content">
        <header class="ubt-compact-header">
          <div class="ubt-brand-mark" aria-hidden="true">U</div>
          <div class="ubt-hero-copy">
            <div class="ubt-hero-title">无界终端</div>
            <div class="ubt-hero-subtitle">创作 · 资源</div>
          </div>
          <span class="ubt-version">0.5.15-beta</span>
        </header>
        <nav class="ubt-terminal-nav" aria-label="无界终端导航">
          <button type="button" data-terminal-view="overview">工作台</button>
          <button type="button" data-terminal-view="modules">创作引擎</button>
          <button type="button" data-terminal-view="memory">记忆引擎</button>
          <button type="button" data-terminal-view="resources">资源中心</button>
          <button type="button" data-terminal-view="updates">设置与更新</button>
        </nav>
        <div id="ubm-status" class="ubt-terminal-status" role="status" aria-live="polite"></div>
        <section id="ubt-terminal-view-overview" class="ubt-terminal-view">
        <div class="ubt-module-grid" aria-label="功能模块">
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">▤</div><div class="ubt-module-name">预设管理</div>
            <div class="ubt-module-desc">预设上传 · 下载 · 酒馆导入</div><span class="ubt-module-state">已接入</span>
          </div>
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">▧</div><div class="ubt-module-name">角色卡管理</div>
            <div class="ubt-module-desc">PNG / JSON 上传 · 下载 · 导入</div><span class="ubt-module-state">已接入</span>
          </div>
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">⌘</div><div class="ubt-module-name">GitHub 资源中心</div>
            <div class="ubt-module-desc">正式资源 · 个人资源 · 插件脚本</div><span class="ubt-module-state">已接入</span>
          </div>
        </div>
        </section>
        <section id="ubt-terminal-view-modules" class="ubt-terminal-view" hidden>
        <section class="ubt-prompt-manager">
          <div class="ubt-section-caption"><span>功能模块</span><span>APP MODULES</span></div>
          <p class="ubm-note">这里控制无界终端的独立功能是否运行。停用功能不会删除已有数据。</p>
          <div id="ubt-app-module-list" class="ubt-app-module-list"></div>
          <div class="ubt-section-caption"><span>创作引擎</span><span>CREATIVE ENGINE</span></div>
          <p class="ubm-note">这里管理作者核心认知与专项创作知识。各模块可独立启停、调整注入优先级，并在当前生成请求中组合注入。</p>
          <div id="ubt-prompt-module-list" class="ubt-prompt-category-list"></div>
        </section>
        </section>
        <section id="ubt-terminal-view-memory" class="ubt-terminal-view" hidden><section id="ubt-memory-center" class="ubt-memory-center"><p class="ubm-note">请先在「创作引擎」页面的功能模块中启用记忆引擎。</p></section></section>
        <section id="ubt-terminal-view-resources" class="ubt-terminal-view" hidden><section id="ubt-library-center" class="ubt-library-center"></section></section>
        <section id="ubt-terminal-view-updates" class="ubt-terminal-view" hidden>          <section class="ubm-update-section" aria-label="插件更新">
            <div class="ubm-update-kicker">SYSTEM UPDATE</div><div class="ubm-update-heading">版本与更新</div><p class="ubm-update-lead">保持无界终端处于最新状态。检查官方仓库版本后，可直接通过酒馆更新，或使用 ZIP 备用包。</p><div class="ubm-update-current"><span class="ubm-update-current-label">当前安装版本</span><strong>0.5.15-beta</strong><span class="ubm-update-channel">BETA CHANNEL</span></div>
            <div id="ubm-update-info" class="ubm-update-info" data-state="neutral" aria-live="polite">当前版本：0.5.15-beta。通过无界终端检查 GitHub 版本。</div>
            <div class="ubm-actions ubm-update-actions">
              <button id="ubm-check-updates" type="button">检查更新</button>
              <select id="ubm-update-scope" aria-label="插件安装范围"><option value="user">当前用户安装</option><option value="global">全局安装（需要管理员权限）</option></select>
              <button id="ubm-update-now" type="button" hidden>尝试酒馆自动更新</button>
              <a id="ubm-install-update" href="#" target="_blank" rel="noopener" hidden>下载 ZIP 备用包</a>
            </div>
            <p class="ubm-note">优先调用酒馆服务器的扩展更新接口；如果 Git 拉取超时或服务器不支持，则使用 ZIP 备用包。ZIP 需要手动替换插件目录。更新时无需清除浏览器站点数据。</p>
          </section></section>
      </div>
    `;
    settingsHost.append(root);
    panel = root;
    renderPromptModules();
    renderApplicationModules();
    setTerminalView('overview');
    for (const button of root.querySelectorAll('[data-terminal-view]')) button.addEventListener('click', () => setTerminalView(button.dataset.terminalView));
    root.querySelector('#ubm-check-updates').addEventListener('click', checkForUpdates);
    root.querySelector('#ubm-update-now').addEventListener('click', runExtensionUpdate);
    
    updatePanel();
}

function updatePanel() {
    setStatus(lastStatus);
}

export async function activate() {
    if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    ctx = globalThis.SillyTavern?.getContext?.();
    eventSource = ctx?.eventSource;
    eventTypes = ctx?.event_types ?? ctx?.eventTypes;
    if (!ctx || !eventSource || !eventTypes) throw new Error('SillyTavern 1.19.1 context/event API unavailable');
    await loadSettings();
    registerApplicationModules();
    if (moduleManager.isEnabled('prompt-orchestrator')) await moduleManager.start('prompt-orchestrator', { context: ctx });
    mountPanel();
    if (moduleManager.isEnabled('resource-center')) await moduleManager.start('resource-center', { context: ctx });
    if (moduleManager.isEnabled('memory-engine')) await moduleManager.start('memory-engine', { context: ctx });
    renderApplicationModules();
    renderPromptModules();
    lastStatus = moduleManager.isStarted('memory-engine') ? '创作引擎、资源中心与记忆引擎已就绪' : '创作引擎与资源中心已就绪';
    updatePanel();
}

export async function deactivate() {
    if (moduleManager) await moduleManager.stopAll({ context: ctx });
    unbindPromptEvents();
    moduleManager = null;
    document.getElementById('ubm-extension-root')?.remove();
    document.getElementById('ubm-panel')?.remove();
    panel = null;
    promptOrchestrator = null;
    moduleManager = null;
    updateAdapter = null;
}

// SillyTavern 1.19.1 loads extension entrypoints as ES modules; bootstrap on import.
void activate().catch(error => console.error('[Unbound Memory] bootstrap failed', error));
window.addEventListener('pagehide', () => { void deactivate(); }, { once: true });
