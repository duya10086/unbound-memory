import { createDatabase, appendTurn, applyOperationsAtomic, forkBranch, forkSession, rollbackTo, retrieveWithEntityExpansion, getStats, getLiveState, rebuildStateIndex } from './memory-core.js';
import { buildMemoryInjection, parseMemoryBlocks, stripMemoryBlocksFromPrompt } from './protocol.js';
import { makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from './snapshot-chain.js';
import { mountLibraryCenter } from './modules/library-center.js';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from './modules/prompt-orchestrator.js';
import { githubService } from './core/github-service.js';
import { createModuleManager } from './core/module-manager.js';
import { createSillyTavernAdapter } from './adapters/sillytavern-1.19.1.js';

const EXT_ID = 'unbound-memory';
const STORE_NS = 'unbound-memory';
const DB_KEY = 'database';
const CURRENT_VERSION = '0.5.6-beta';
const UPDATE_REPOSITORY = 'https://github.com/duya10086/unbound-memory';
const UPDATE_MANIFEST_API = 'https://api.github.com/repos/duya10086/unbound-memory/contents/manifest.json?ref=main';
const UPDATE_ARCHIVE_URL = githubService.archiveUrl('duya10086/unbound-memory', 'main');
let updateAvailable = false;
let updatePackageUrl = '';
let updateAdapter;
const DEFAULT_SETTINGS = {
    enabled: true,
    autoInject: true,
    autoCapture: true,
    topK: 12,
    maxInjectionChars: 6500,
    promptModuleStates: {},
    promptBudgetChars: 10000,
    moduleStates: { 'memory-engine': false },
    memoryEngineSeparatedV1: false,
};

let host;
let ctx;
let eventSource;
let eventTypes;
let activeHandle;
let activeChatId;
let activeDb;
let settings = { ...DEFAULT_SETTINGS };
let panel;
let promptOrchestrator;
let moduleManager;
let listeners = [];
let promptListeners = [];
let loadSerial = 0;
let saveQueue = Promise.resolve();
const snapshotStateByChat = new Map();
const SNAPSHOT_CHECKPOINT_INTERVAL = 50;
let lastStatus = '等待会话';

const clone = value => structuredClone(value);
const isoNow = () => new Date().toISOString();
const randomId = prefix => `${prefix}_${crypto.randomUUID()}`;

async function sha256(text) {
    try {
        const bytes = new TextEncoder().encode(String(text ?? ''));
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
    } catch {
        return null;
    }
}

// SillyTavern 1.19.1 adapter: IndexedDB stores per-chat databases and immutable snapshots.
const IDB_NAME = 'unbound-memory-st-1191';
const IDB_STORE = 'kv';
let idbPromise;
function openMemoryDb() {
    if (!idbPromise) idbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(IDB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return idbPromise;
}
async function idbGet(key) {
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const request = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
    });
}
async function idbSet(key, value) {
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}
async function idbDelete(key) {
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}
function getGlobalStore() {
    return {
        getJson: ({ namespace, key }) => idbGet(`${namespace}:${key}`),
        setJson: ({ namespace, key, value }) => idbSet(`${namespace}:${key}`, value),
        deleteJson: ({ namespace, key }) => idbDelete(`${namespace}:${key}`),
    };
}
function currentStableChatId() {
    const value = ctx?.getCurrentChatId?.() || ctx?.chatId;
    return typeof value === 'string' && value.trim() ? value : null;
}
function getLegacyHandle() {
    const chatId = currentStableChatId();
    if (!chatId) return null;
    return {
        stableId: async () => chatId,
        store: {
            getJson: ({ namespace, key }) => idbGet(`${namespace}:${chatId}:${key}`),
            setJson: ({ namespace, key, value }) => idbSet(`${namespace}:${chatId}:${key}`, value),
        },
        metadata: {
            get: async () => ctx.chatMetadata ?? {},
            setExtension: async ({ namespace, value }) => {
                const metadata = ctx.chatMetadata ?? {};
                metadata.extensions ??= {};
                metadata.extensions[namespace] = value;
                await ctx.saveMetadata();
            },
        },
    };
}

async function loadSettings() {
    const saved = ctx?.extensionSettings?.[EXT_ID];
    if (saved && typeof saved === 'object') settings = { ...DEFAULT_SETTINGS, ...saved };
    // One-time migration: separate memory from creative mechanisms and disable it by default.
    // Existing IndexedDB data is intentionally left untouched.
    if (!settings.memoryEngineSeparatedV1) {
        settings.moduleStates = { ...(settings.moduleStates ?? {}), 'memory-engine': false };
        settings.memoryEngineSeparatedV1 = true;
        await saveSettings();
    }
}

async function saveSettings() {
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[EXT_ID] = { ...settings };
        ctx.saveSettingsDebounced?.();
    }
}

function metadataLineage(meta) {
    return meta?.extensions?.[EXT_ID] ?? null;
}

async function readGlobalSnapshot(snapshotId) {
    const store = getGlobalStore();
    if (!store || !snapshotId) return null;
    try {
        return await store.getJson({ namespace: STORE_NS, key: snapshotId });
    } catch {
        return null;
    }
}

async function reconstructGlobalSnapshot(snapshotId) {
    const chain = [];
    let cursor = snapshotId;
    let hops = 0;
    while (cursor) {
        if (++hops > SNAPSHOT_CHECKPOINT_INTERVAL + 5) throw new Error('记忆继承快照链过长或缺少检查点');
        const node = await readGlobalSnapshot(cursor);
        if (!node) throw new Error(`继承快照不存在：${cursor}`);
        chain.push(node);
        if (node.kind === 'base') break;
        if (node.kind !== 'delta' || !node.parentSnapshotId) throw new Error('继承快照链格式错误');
        cursor = node.parentSnapshotId;
    }
    return replaySnapshotChain(chain);
}

async function loadCurrentChat(force = false) {
    const serial = ++loadSerial;
    const handle = getLegacyHandle();
    if (!handle) {
        activeHandle = null;
        activeChatId = null;
        activeDb = null;
        updatePanel();
        return null;
    }
    const chatId = await handle.stableId();
    if (!force && activeChatId === chatId && activeDb) return activeDb;

    activeHandle = handle;
    activeChatId = chatId;
    activeDb = null;
    updatePanel();

    const [meta, stored] = await Promise.all([
        handle.metadata.get(),
        handle.store.getJson({ namespace: STORE_NS, key: DB_KEY }).catch(() => null),
    ]);
    if (serial !== loadSerial) return null;

    const lineage = metadataLineage(meta);
    let db = stored;
    let inheritedCopy = false;

    // Chat copy: metadata carries an immutable snapshot pointer. A new stable chat ID
    // gets a physically independent copy of that snapshot, never a shared DB handle.
    if (lineage?.ownerChatId && lineage.ownerChatId !== chatId) {
        const sourceDb = await reconstructGlobalSnapshot(lineage.snapshotId);
        if (serial !== loadSerial) return null;
        if (sourceDb.chatId !== lineage.ownerChatId) {
            throw new Error('复制会话继承快照的来源 ID 不匹配；已阻止创建空记忆库。');
        }
        db = forkSession(sourceDb, lineage.ownerChatId, chatId);
        db.parentSession.snapshotId = lineage.snapshotId;
        db.parentSession.snapshotLabel = '复制会话自动继承';
        inheritedCopy = true;
        lastStatus = '已从复制来源继承完整记忆，并建立独立副本';
    } else if (lineage?.snapshotId && (!db || db.chatId !== chatId || (db.sequence ?? 0) < (lineage.snapshotSequence ?? 0))) {
        const restored = await reconstructGlobalSnapshot(lineage.snapshotId);
        if (serial !== loadSerial) return null;
        if (restored.chatId !== chatId) throw new Error('当前会话的记忆快照归属不匹配，已拒绝加载。');
        db = restored;
        await handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db });
    } else if (db && db.chatId !== chatId) {
        throw new Error('本地记忆库会话 ID 不匹配，已拒绝加载，防止串会话。');
    }

    if (lineage?.ownerChatId === chatId && lineage.snapshotId) {
        snapshotStateByChat.set(chatId, { snapshotId: lineage.snapshotId, sequence: lineage.snapshotSequence ?? 0, depth: lineage.snapshotDepth ?? 0 });
    } else {
        snapshotStateByChat.delete(chatId);
    }
    if (!db) db = createDatabase(chatId);
    if (db.chatId !== chatId) throw new Error('记忆库隔离校验失败');
    rebuildStateIndex(db, chatId, db.activeBranchId);
    if (serial !== loadSerial) return null;

    activeHandle = handle;
    activeChatId = chatId;
    activeDb = db;
    updatePanel();
    if (inheritedCopy) await queuePersist(true); // child gets its own base checkpoint
    return db;
}

async function persistDatabase(handle, chatId, db, commitInfo) {
    if (!handle || !chatId || db?.chatId !== chatId) throw new Error('记忆保存被隔离校验拒绝');
    await handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db });

    const globalStore = getGlobalStore();
    if (!globalStore) throw new Error('缺少全局扩展存储，无法创建复制继承快照');
    const { snapshotId, parentSnapshotId, parentSequence, forceBase } = commitInfo;
    const snapshot = forceBase || !parentSnapshotId
        ? makeBaseSnapshot(db, snapshotId, isoNow())
        : makeDeltaSnapshot(db, { snapshotId, parentSnapshotId, parentSequence, parentDepth: commitInfo.parentDepth ?? 0, createdAt: isoNow() });
    await globalStore.setJson({ namespace: STORE_NS, key: snapshotId, value: snapshot });
    await handle.metadata.setExtension({
        namespace: EXT_ID,
        value: {
            ownerChatId: chatId,
            snapshotId,
            snapshotSequence: db.sequence,
            snapshotDepth: snapshot.depth ?? 0,
            branchId: db.activeBranchId,
            schemaVersion: db.schemaVersion,
            parentSession: db.parentSession ?? null,
        },
    });
    return { snapshotId, sequence: db.sequence, depth: snapshot.depth ?? 0 };
}

function queuePersist(forceBase = false) {
    if (!activeHandle || !activeChatId || !activeDb) return Promise.resolve();
    const handle = activeHandle;
    const chatId = activeChatId;
    const snapshot = clone(activeDb);
    saveQueue = saveQueue.catch(() => {}).then(async () => {
        const parent = snapshotStateByChat.get(chatId) ?? { snapshotId: null, sequence: 0 };
        const checkpointDue = (parent.depth ?? 0) >= SNAPSHOT_CHECKPOINT_INTERVAL - 1 || snapshot.sequence - (parent.sequence ?? 0) >= SNAPSHOT_CHECKPOINT_INTERVAL;
        const snapshotId = randomId('snap');
        const result = await persistDatabase(handle, chatId, snapshot, {
            snapshotId,
            parentSnapshotId: forceBase || checkpointDue ? null : parent.snapshotId,
            parentSequence: parent.sequence ?? 0,
            parentDepth: parent.depth ?? 0,
            forceBase: forceBase || checkpointDue || !parent.snapshotId,
        });
        snapshotStateByChat.set(chatId, result);
        if (activeChatId === chatId && activeHandle === handle) {
            // Current metadata pointer is now advanced to this immutable snapshot.
            lastStatus = lastStatus || '记忆已保存';
        }
        return result;
    });
    return saveQueue;
}

function addPending(reason, messageIndex = null, swipeId = null, detail = null) {
    if (!activeDb || !activeChatId) return;
    activeDb.pending.push({
        pendingId: randomId('pending'),
        reason,
        messageIndex,
        swipeId,
        detail,
        branchId: activeDb.activeBranchId,
        createdAt: isoNow(),
        status: 'needs_review',
    });
    lastStatus = `记忆待核对：${reason}`;
    queuePersist().catch(error => setStatus(`待核对记录保存失败：${error.message}`, false));
}

function contentToText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.text ?? '')).join('\n');
    return String(content ?? '');
}

function sourceRef(messageIndex, swipeId, contentHash) {
    return { chatId: activeChatId, messageIndex, swipeId, contentHash };
}

async function onUserMessage(messageIndex) {
    if (!settings.enabled || !settings.autoCapture) return;
    const chatIdAtStart = activeChatId;
    const message = ctx.chat?.[messageIndex];
    const db = await loadCurrentChat();
    if (chatIdAtStart && activeChatId !== chatIdAtStart) return;
    if (!db || !message) return;
    const hash = await sha256(message.mes ?? '');
    appendTurn(db, activeChatId, {
        role: 'user', messageIndex, swipeId: null, contentHash: hash,
        content: '', source: 'chat_message_reference',
    });
    await queuePersist();
    lastStatus = '已记录用户消息场记';
    updatePanel();
}

function attachSourceRefs(ops, ref) {
    return ops.map(operation => {
        if (!operation || typeof operation !== 'object') return operation;
        if (operation.op === 'add_record' || operation.op === 'supersede_record') {
            const data = { ...(operation.data ?? {}) };
            data.sourceRefs = [...(Array.isArray(data.sourceRefs) ? data.sourceRefs : []), ref];
            return { ...operation, data };
        }
        return operation;
    });
}

async function saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, error, contentHash = null, chatIdOverride = null) {
    if (!parsed?.blocks?.length) return;
    try {
        const handle = host?.api?.chat?.current?.handle?.();
        const chatId = chatIdOverride ?? (handle ? await handle.stableId() : 'unknown-chat');
        const store = getGlobalStore();
        if (!store) return;
        const chatKey = (await sha256(chatId))?.slice(0, 24) ?? 'unknown';
        const key = `orphan-${chatKey}-${messageIndex}-${crypto.randomUUID()}`;
        await store.setJson({
            namespace: STORE_NS,
            key,
            value: {
                kind: 'orphaned_memory_increment',
                chatId,
                messageIndex,
                swipeId,
                blocks: parsed.blocks,
                parseableOps: parsed.ops,
                contentHash,
                error: String(error?.message ?? error ?? 'memory database unavailable'),
                createdAt: isoNow(),
            },
        });
        const indexKey = `orphan-index-${chatKey}`;
        const index = await store.getJson({ namespace: STORE_NS, key: indexKey }).catch(() => []);
        await store.setJson({ namespace: STORE_NS, key: indexKey, value: [...new Set([...(Array.isArray(index) ? index : []), key])] });
    } catch (saveError) {
        console.error('[Unbound Memory] failed to preserve orphaned memory block', saveError);
    }
}

async function onAssistantMessage(messageIndex, generationType = 'normal') {
    const chatIdAtStart = activeChatId;
    const message = ctx.chat?.[messageIndex];
    if (!message) return;

    const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const originalText = String(message.mes ?? '');
    const parsed = parseMemoryBlocks(originalText);
    const hash = await sha256(parsed.clean);

    // Strip before touching storage. A broken/missing memory database must never
    // cause machine protocol text to appear in the reader-facing message.
    if (parsed.blocks.length) {
        message.mes = parsed.clean;
        if (Array.isArray(message.swipes) && Number.isInteger(swipeId)) message.swipes[swipeId] = parsed.clean;
        if (Array.isArray(message.swipe_info) && message.swipe_info[swipeId]?.extra) {
            message.swipe_info[swipeId].extra.unboundMemoryBlockStripped = true;
        }
    }

    if (!settings.enabled) return;
    let db;
    try {
        db = await loadCurrentChat();
        if (chatIdAtStart && activeChatId !== chatIdAtStart) {
            await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, 'chat changed while handling assistant response', hash, chatIdAtStart);
            return;
        }
    } catch (error) {
        await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, error, hash, chatIdAtStart);
        setStatus(`记忆库不可用；正文已清理，增量已尽力暂存：${error.message}`, false);
        return;
    }
    if (!db) {
        await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, 'current chat database unavailable', hash, chatIdAtStart);
        return;
    }

    if (settings.autoCapture) {
        appendTurn(db, activeChatId, {
            role: 'assistant', messageIndex, swipeId, contentHash: hash,
            content: '', source: `chat_message_reference:${generationType}`,
        });
    } else if (parsed.blocks.length) {
        db.pending.push({ pendingId: randomId('pending'), reason: '自动记忆记录已关闭；本轮机器增量未自动应用', raw: parsed.blocks.map(x => x.raw).join('\n'), messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
    }

    if (settings.autoCapture && parsed.blocks.length) {
        for (const block of parsed.blocks.filter(x => !x.ok)) {
            db.pending.push({ pendingId: randomId('pending'), reason: `记忆增量解析失败：${block.error}`, raw: block.raw, messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
        }
        const ref = sourceRef(messageIndex, swipeId, hash);
        const ops = attachSourceRefs(parsed.ops, ref);
        if (ops.length) {
            const results = applyOperationsAtomic(db, activeChatId, ops, {
                source: { chatId: activeChatId, messageIndex, swipeId, contentHash: hash, generationType },
            });
            const failures = results.filter(x => !x.ok);
            if (failures.length) {
                db.pending.push({ pendingId: randomId('pending'), reason: '部分记忆增量未通过校验', detail: failures, messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
            }
            lastStatus = `已处理记忆增量：${ops.length - failures.length} 项成功`;
        } else if (parsed.blocks.some(x => x.ok)) {
            lastStatus = '本轮没有需要保存的语义变化';
        }
    }

    await queuePersist();
    updatePanel();
}

async function onPromptReady(eventData) {
    if (!Array.isArray(eventData?.chat)) return;
    // Machine memory records are never passed back to the model as chat content.
    stripMemoryBlocksFromPrompt(eventData.chat);
    if (eventData?.dryRun === true) return;

    const initialChatId = activeChatId;
    const initialHandle = activeHandle;
    const extraModules = [];
    const memoryMarker = '[UNBOUND MEMORY SYSTEM v1]';
    const memoryAlreadyInjected = eventData.chat.some(item =>
        typeof item?.content === 'string' && item.content.includes(memoryMarker));

    if (moduleManager?.isStarted('memory-engine') && settings.enabled && settings.autoInject && !memoryAlreadyInjected) {
        try {
            const db = await loadCurrentChat();
            const targetChatId = initialChatId ?? activeChatId;
            const targetHandle = initialHandle ?? activeHandle;
            if (db && db.chatId === targetChatId && activeChatId === targetChatId && activeHandle === targetHandle) {
                const lastUserIndex = eventData.chat.reduce((last, item, index) => item?.role === 'user' ? index : last, -1);
                const query = lastUserIndex >= 0 ? contentToText(eventData.chat[lastUserIndex]?.content) : '';
                // Keep the user's latest turn as the primary signal. Earlier nearby
                // dialogue is a weaker scene-context signal, not an equal-weight query:
                // otherwise long assistant prose can dominate a short user instruction.
                const contextQuery = eventData.chat
                    .slice(Math.max(0, lastUserIndex - 3), lastUserIndex)
                    .filter(item => item?.role === 'user' || item?.role === 'assistant')
                    .map(item => contentToText(item.content))
                    .filter(Boolean)
                    .join('\n')
                    .slice(-4000);
                const retrievedRecords = retrieveWithEntityExpansion(db, targetChatId, query, {
                    audience: 'author',
                    branchId: db.activeBranchId,
                    contextQuery,
                    topK: settings.topK,
                });
                const unresolvedIndices = db.pending.filter(item => item.status !== 'resolved' && Number.isInteger(item.messageIndex)).map(item => item.messageIndex);
                const earliestDirtyIndex = unresolvedIndices.length ? Math.min(...unresolvedIndices) : null;
                // Hide downstream conclusions until edited/deleted/swiped source messages are reviewed.
                const records = earliestDirtyIndex == null ? retrievedRecords : retrievedRecords.filter(record =>
                    !(record.sourceRefs ?? []).some(ref => Number.isInteger(ref.messageIndex) && ref.messageIndex >= earliestDirtyIndex));
                let historyHits = [];
                if (query.trim().length >= 2 && typeof targetHandle?.searchMessages === 'function') {
                    try {
                        let historyEndIndex = Math.max(-1, (ctx.chat?.length ?? 0) - 2);
                        try {
                            const windowInfo = await host.api.chat.current.windowInfo();
                            historyEndIndex = (windowInfo.windowStartIndex ?? 0) + (windowInfo.windowLength ?? 0) - 2;
                        } catch { /* use current context length as a conservative fallback */ }
                        const hits = historyEndIndex >= 0 ? await targetHandle.searchMessages({ query: query.slice(0, 180), limit: 5, filters: { endIndex: historyEndIndex, scanLimit: 1800 } }) : [];
                        historyHits = (Array.isArray(hits) ? hits : []).filter(hit => String(hit.text ?? '').trim() && String(hit.text ?? '').trim() !== query.trim()).slice(0, 5);
                    } catch (error) {
                        console.warn('[Unbound Memory] historical search failed', error);
                    }
                }
                if (activeChatId === targetChatId && activeHandle === targetHandle) {
                    const liveState = getLiveState(db, targetChatId, db.activeBranchId);
                    const injection = buildMemoryInjection(records, db.pending, {
                        maxChars: settings.maxInjectionChars,
                        autoCapture: settings.autoCapture,
                        historyHits,
                        liveState,
                    });
                    if (injection.trim()) {
                        extraModules.push({
                            id: 'memory-context',
                            name: '会话记忆上下文',
                            priority: 120,
                            enabled: true,
                            scopes: ['story'],
                            content: injection,
                        });
                        lastStatus = '已检索并准备注入 ' + records.length + ' 条相关记忆';
                    }
                }
            }
        } catch (error) {
            console.warn('[Unbound Memory] memory retrieval failed; continuing with writing modules', error);
            lastStatus = '记忆检索暂不可用，已继续使用叙事提示词模块';
        }
    }

    // Memory context and writing rules are composed into one managed system message.
    promptOrchestrator?.inject(eventData.chat, {
        scope: 'story',
        budgetChars: Math.max(settings.promptBudgetChars ?? 10000, (settings.maxInjectionChars ?? 6500) + 2500),
        extraModules,
    });
    updatePanel();
}


function eventIndex(args) {
    if (Number.isInteger(args?.[0])) return args[0];
    if (Number.isInteger(args?.[0]?.messageId)) return args[0].messageId;
    if (Number.isInteger(args?.[0]?.index)) return args[0].index;
    return null;
}

async function onSourceChanged(...args) {
    try {
        const chatIdAtStart = activeChatId;
        const index = eventIndex(args);
        const type = args[1] ?? 'message_changed';
        await loadCurrentChat();
        if (!activeDb || (chatIdAtStart && activeChatId !== chatIdAtStart)) return;
        addPending(`聊天记录发生${type}变化，相关记忆需要重新核对`, index, null, { eventArgsShape: args.map(x => Array.isArray(x) ? `array(${x.length})` : typeof x) });
    } catch (error) {
        setStatus(`处理聊天记录变更失败：${error.message}`, false);
    }
}

function bindEvent(name, handler) {
    const eventName = eventTypes?.[name];
    if (!eventName) return;
    eventSource.on(eventName, handler);
    listeners.push([eventName, handler]);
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
        maxChars: settings.promptBudgetChars ?? 7000,
    });
}

function renderPromptModules() {
    const container = document.getElementById('ubt-prompt-module-list');
    if (!container) return;
    container.replaceChildren();
    if (!promptOrchestrator) {
        addText(container, 'p', '先启用上方的「提示词编排与叙事规则」，再管理具体规则。', 'ubm-note');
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
        name: '提示词编排与叙事规则',
        description: '统一管理 AI 创作提示词模块。',
        enabled: settings.moduleStates?.['prompt-orchestrator'] !== false,
        start: () => { initializePromptOrchestrator(); bindPromptEvents(); },
        stop: () => { unbindPromptEvents(); promptOrchestrator = null; },
        getStatus: () => promptOrchestrator ? '运行中' : '已停用',
    });
    moduleManager.register({
        id: 'memory-engine',
        name: '记忆管理',
        description: '会话记忆、检索、人物认知、分支与快照。',
        enabled: settings.moduleStates?.['memory-engine'] === true,
        start: async () => {
            bindEvents();
            try { await loadCurrentChat(true); }
            catch (error) { unbindEvents(); throw error; }
        },
        stop: () => {
            unbindEvents();
            loadSerial++;
            activeHandle = null;
            activeChatId = null;
            activeDb = null;
            updatePanel();
        },
        getStatus: () => activeDb ? '会话已加载' : '等待会话',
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
    renderMemoryWorkspaceState();
}

function renderMemoryWorkspaceState() {
    const enabled = Boolean(moduleManager?.isEnabled('memory-engine') && moduleManager?.isStarted('memory-engine'));
    const notice = document.getElementById('ubt-memory-disabled');
    const memoryPanel = document.getElementById('ubm-panel');
    if (notice) notice.hidden = enabled;
    if (memoryPanel) memoryPanel.hidden = !enabled;
    const tile = document.getElementById('ubt-memory-overview-tile');
    const state = tile?.querySelector('.ubt-module-state');
    if (tile) tile.classList.toggle('ubt-module-active', enabled);
    if (state) state.textContent = enabled ? '运行中' : (moduleManager?.isEnabled('memory-engine') ? '等待启动' : '已停用');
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
            <div class="ubt-hero-subtitle">创作 · 记忆 · 资源</div>
          </div>
          <span class="ubt-version">0.5.6-beta</span>
        </header>
        <nav class="ubt-terminal-nav" aria-label="无界终端导航">
          <button type="button" data-terminal-view="overview">工作台</button>
          <button type="button" data-terminal-view="modules">创作机制</button>
          <button type="button" data-terminal-view="memory">记忆管理</button>
          <button type="button" data-terminal-view="resources">资源中心</button>
          <button type="button" data-terminal-view="updates">设置与更新</button>
        </nav>
        <section id="ubt-terminal-view-overview" class="ubt-terminal-view">
        <div class="ubt-module-grid" aria-label="功能模块">
          <div id="ubt-memory-overview-tile" class="ubt-module-tile">
            <div class="ubt-module-icon">◈</div><div class="ubt-module-name">独立记忆模块</div>
            <div class="ubt-module-desc">独立启停 · 数据保留</div><span class="ubt-module-state">已停用</span>
          </div>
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
          <div class="ubt-section-caption"><span>创作规则</span><span>PROMPT RULES</span></div>
          <p class="ubm-note">这里控制哪些规则会组合进当前生成请求。展开分类查看规则；展开单条规则可调整高级注入顺序。</p>
          <div id="ubt-prompt-module-list" class="ubt-prompt-category-list"></div>
        </section>
        </section>
        <section id="ubt-terminal-view-memory" class="ubt-terminal-view" hidden>
        <div class="ubt-section-caption"><span>独立记忆模块</span><span>MEMORY WORKSPACE</span></div>
        <div id="ubt-memory-disabled" class="ubm-note" hidden>
          记忆模块当前已停用。原有会话记忆数据仍保存在本地，没有删除或迁移。
          如需重新启用，请前往「创作机制」中的「功能模块」，打开「记忆管理」。
        </div>
        <section id="ubm-panel">
          <div id="ubm-status" data-state="good"></div>
          <details class="ubt-task-panel" open>
            <summary>当前会话</summary>
            <div class="ubt-task-content">
              <div id="ubm-overview"></div>
              <div class="ubm-actions ubm-setting-actions">
                <button id="ubm-toggle-inject" type="button">自动注入：开</button>
                <button id="ubm-toggle-capture" type="button">自动记录：开</button>
                <button id="ubm-refresh" type="button">刷新会话</button>
              </div>
            </div>
          </details>
          <details class="ubt-task-panel">
            <summary>检索与核对记忆</summary>
            <div class="ubt-task-content">
              <label class="ubt-field-label" for="ubm-search">搜索人物、事件或线索</label>
              <input id="ubm-search" placeholder="输入关键词搜索记忆" />
              <div id="ubm-records"></div>
              <h4>待核对事项</h4><div id="ubm-pending"></div>
              <h4>待恢复的记忆增量</h4><div id="ubm-orphans"></div>
            </div>
          </details>
          <details class="ubt-task-panel">
            <summary>手动添加记忆</summary>
            <div class="ubt-task-content">
              <label class="ubt-field-label" for="ubm-proposition">记忆内容</label>
              <input id="ubm-proposition" placeholder="写下需要保存的事实或变化" />
              <div class="ubm-grid">
                <select id="ubm-type" aria-label="记忆类型"><option value="event">事件</option><option value="entity">人物/实体</option><option value="relation">关系</option><option value="knowledge">人物认知</option><option value="item">物品</option><option value="clue">线索</option><option value="state">状态</option><option value="goal">目标</option></select>
                <select id="ubm-truth" aria-label="事实状态"><option value="confirmed">已确认</option><option value="disputed">有争议</option><option value="rumor">传闻</option><option value="hypothesis">推测</option><option value="plan">计划</option><option value="unknown">未知</option></select>
                <select id="ubm-visibility" aria-label="可见范围"><option value="reader_known">读者已知</option><option value="author_only">作者专用</option><option value="character_scoped">人物专属认知</option></select>
              </div>
              <input id="ubm-subject" placeholder="人物 ID（仅人物认知记录需要）" aria-label="认知主体人物 ID" />
              <div class="ubm-actions"><button id="ubm-add" type="button">保存这条记忆</button></div>
            </div>
          </details>
          <details class="ubt-task-panel">
            <summary>分支与数据备份</summary>
            <div class="ubt-task-content">
              <div class="ubm-actions"><button id="ubm-branch" type="button">创建剧情分支</button><button id="ubm-rollback" type="button">回滚到序号</button></div>
              <div class="ubm-actions"><select id="ubm-branch-select" aria-label="选择当前剧情分支"></select><button id="ubm-switch-branch" type="button">切换分支</button></div>
              <div class="ubm-actions"><button id="ubm-export" type="button">导出会话记忆</button><label class="ubm-file">导入记忆<input id="ubm-import" type="file" accept="application/json,.json" /></label><button id="ubm-snapshot" type="button">创建继承快照</button></div>
              <p class="ubm-note">每个会话独立保存。复制会话会继承复制时的快照，之后独立更新。人物认知与作者资料分开标记。聊天编辑、删除或切换旧 swipe 后，受影响记忆会暂停注入，核对后再恢复。</p>
            </div>
          </details>
        </section>

        </section>
        <section id="ubt-terminal-view-resources" class="ubt-terminal-view" hidden><section id="ubt-library-center" class="ubt-library-center"></section></section>
        <section id="ubt-terminal-view-updates" class="ubt-terminal-view" hidden>          <section class="ubm-update-section" aria-label="插件更新">
            <div class="ubm-update-kicker">SYSTEM UPDATE</div><div class="ubm-update-heading">版本与更新</div><p class="ubm-update-lead">保持无界终端处于最新状态。检查官方仓库版本后，可直接通过酒馆更新，或使用 ZIP 备用包。</p><div class="ubm-update-current"><span class="ubm-update-current-label">当前安装版本</span><strong>0.5.6-beta</strong><span class="ubm-update-channel">BETA CHANNEL</span></div>
            <div id="ubm-update-info" class="ubm-update-info" data-state="neutral" aria-live="polite">当前版本：0.5.6-beta。通过无界终端检查 GitHub 版本。</div>
            <div class="ubm-actions ubm-update-actions">
              <button id="ubm-check-updates" type="button">检查更新</button>
              <select id="ubm-update-scope" aria-label="插件安装范围"><option value="user">当前用户安装</option><option value="global">全局安装（需要管理员权限）</option></select>
              <button id="ubm-update-now" type="button" hidden>尝试酒馆自动更新</button>
              <a id="ubm-install-update" href="#" target="_blank" rel="noopener" hidden>下载 ZIP 备用包</a>
            </div>
            <p class="ubm-note">优先调用酒馆服务器的扩展更新接口；如果 Git 拉取超时或服务器不支持，则使用 ZIP 备用包。ZIP 需要手动替换插件目录。更新前请保留记忆数据库，切勿清除浏览器站点数据。</p>
          </section></section>
      </div>
    `;
    settingsHost.append(root);
    panel = root.querySelector('#ubm-panel');
    renderPromptModules();
    renderApplicationModules();
    setTerminalView('overview');
    for (const button of root.querySelectorAll('[data-terminal-view]')) button.addEventListener('click', () => setTerminalView(button.dataset.terminalView));
    root.querySelector('#ubm-refresh').addEventListener('click', async () => { await loadCurrentChat(true); renderRecords(); });
    root.querySelector('#ubm-check-updates').addEventListener('click', checkForUpdates);
    root.querySelector('#ubm-update-now').addEventListener('click', runExtensionUpdate);
    
    root.querySelector('#ubm-search').addEventListener('input', renderRecords);
    root.querySelector('#ubm-toggle-inject').addEventListener('click', async () => { settings.autoInject = !settings.autoInject; await saveSettings(); updatePanel(); });
    root.querySelector('#ubm-toggle-capture').addEventListener('click', async () => { settings.autoCapture = !settings.autoCapture; await saveSettings(); updatePanel(); });
    root.querySelector('#ubm-add').addEventListener('click', addManualRecord);
    root.querySelector('#ubm-branch').addEventListener('click', createManualBranch);
    root.querySelector('#ubm-rollback').addEventListener('click', rollbackManual);
    root.querySelector('#ubm-switch-branch').addEventListener('click', switchBranch);
    root.querySelector('#ubm-export').addEventListener('click', exportDatabase);
    root.querySelector('#ubm-import').addEventListener('change', importDatabase);
    root.querySelector('#ubm-snapshot').addEventListener('click', async () => { try { await queuePersist(true); setStatus('已创建可供复制会话继承的完整检查点'); } catch (e) { setStatus(e.message, false); } });
    updatePanel();
}

function updatePanel() {
    if (!panel) return;
    setStatus(lastStatus, !/失败|拒绝|不存在|不匹配/.test(lastStatus));
    const overview = panel.querySelector('#ubm-overview');
    if (overview) {
        overview.replaceChildren();
        if (!activeDb || !activeChatId) {
            addText(overview, 'p', '当前没有已加载的聊天记忆。');
        } else {
            const stats = getStats(activeDb, activeChatId);
            addText(overview, 'p', `会话：${activeChatId}`);
            addText(overview, 'p', `记录 ${stats.records} 条 · 场记 ${stats.turns} 条 · 当前状态 ${stats.liveStateRecords} 项 · 分支 ${stats.branches} 个 · 待核对 ${stats.pending} 项`);
            addText(overview, 'p', `当前分支：${stats.activeBranchId} · 版本序号：${stats.sequence}`);
        }
    }
    const inject = panel.querySelector('#ubm-toggle-inject');
    const capture = panel.querySelector('#ubm-toggle-capture');
    if (inject) inject.textContent = `自动注入：${settings.autoInject ? '开' : '关'}`;
    if (capture) capture.textContent = `自动记录：${settings.autoCapture ? '开' : '关'}`;
    const branchSelect = panel.querySelector('#ubm-branch-select');
    renderMemoryWorkspaceState();
    if (branchSelect && activeDb) {
        branchSelect.replaceChildren();
        for (const branch of Object.values(activeDb.branches)) {
            const option = document.createElement('option');
            option.value = branch.id;
            option.textContent = `${branch.label ?? branch.id} (${branch.id})`;
            branchSelect.append(option);
        }
        branchSelect.value = activeDb.activeBranchId;
    }
    renderRecords();
    renderPending();
    void renderOrphans();
}

function renderRecords() {
    if (!panel) return;
    const container = panel.querySelector('#ubm-records');
    if (!container) return;
    container.replaceChildren();
    if (!activeDb || !activeChatId) return;
    const query = panel.querySelector('#ubm-search')?.value ?? '';
    const results = retrieve(activeDb, activeChatId, query, { audience: 'author', topK: 50 });
    if (!results.length) addText(container, 'p', '没有匹配的记忆记录。', 'ubm-note');
    for (const record of results) {
        const card = document.createElement('article');
        card.className = 'ubm-record';
        addText(card, 'div', `${record.recordType} · ${record.truthStatus} · ${record.visibility}`, 'ubm-meta');
        addText(card, 'div', record.proposition, 'ubm-proposition');
        if (record.subjectId) addText(card, 'div', `认知主体：${record.subjectId}`, 'ubm-meta');
        if (record.sourceRefs?.length) addText(card, 'div', `来源：${record.sourceRefs.map(x => `#${x.messageIndex ?? '?'}/swipe ${x.swipeId ?? '?'}`).join('、')}`, 'ubm-meta');
        const actions = document.createElement('div');
        actions.className = 'ubm-actions';
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = '修正';
        edit.addEventListener('click', () => editRecord(record));
        const retract = document.createElement('button');
        retract.type = 'button';
        retract.textContent = '撤销';
        retract.addEventListener('click', () => retractRecord(record));
        actions.append(edit, retract);
        card.append(actions);
        container.append(card);
    }
}

function renderPending() {
    const container = panel?.querySelector('#ubm-pending');
    if (!container) return;
    container.replaceChildren();
    const pending = (activeDb?.pending ?? []).filter(x => x.status !== 'resolved');
    if (!pending.length) return addText(container, 'p', '没有待核对事项。', 'ubm-note');
    for (const item of pending.slice(-12).reverse()) {
        const card = document.createElement('article');
        card.className = 'ubm-record';
        addText(card, 'div', item.reason ?? '待核对事项');
        if (item.messageIndex != null) addText(card, 'div', `来源消息 #${item.messageIndex}`, 'ubm-meta');
        const resolve = document.createElement('button');
        resolve.type = 'button';
        resolve.textContent = '标记已核对';
        resolve.addEventListener('click', async () => {
            item.status = 'resolved';
            item.resolvedAt = isoNow();
            await queuePersist();
            updatePanel();
        });
        card.append(resolve);
        container.append(card);
    }
}

async function editRecord(record) {
    try {
        const proposition = window.prompt('修正这条记忆（旧版本会保留在历史记录中）：', record.proposition);
        if (proposition === null || proposition.trim() === '' || proposition.trim() === record.proposition) return;
        const data = {
            recordType: record.recordType,
            proposition: proposition.trim(),
            truthStatus: record.truthStatus,
            knowledgeStatus: record.knowledgeStatus,
            visibility: record.visibility,
            subjectId: record.subjectId,
            objectId: record.objectId,
            confidence: record.confidence,
            sourceRefs: record.sourceRefs ?? [],
            tags: record.tags ?? [],
            supersedes: record.recordId,
        };
        const result = applyOperationsAtomic(activeDb, activeChatId, [{ op: 'supersede_record', data }]);
        if (!result[0]?.ok) throw new Error(result[0]?.error ?? '修正失败');
        await queuePersist();
        setStatus('已修正记忆；旧版本仍保留');
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function retractRecord(record) {
    try {
        if (!window.confirm(`确定撤销这条记忆？\n\n${record.proposition}\n\n原始记录不会被物理删除。`)) return;
        const result = applyOperationsAtomic(activeDb, activeChatId, [{ op: 'retract_record', recordId: record.recordId }]);
        if (!result[0]?.ok) throw new Error(result[0]?.error ?? '撤销失败');
        await queuePersist();
        setStatus('已撤销该记忆；原始证据仍保留');
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function renderOrphans() {
    const container = panel?.querySelector('#ubm-orphans');
    if (!container) return;
    container.replaceChildren();
    if (!activeChatId) return;
    const chatId = activeChatId;
    const chatKey = (await sha256(chatId))?.slice(0, 24) ?? 'unknown';
    const store = getGlobalStore();
    if (!store?.getJson) return addText(container, 'p', '全局存储不可用，无法检查暂存增量。', 'ubm-note');
    try {
        const index = await store.getJson({ namespace: STORE_NS, key: `orphan-index-${chatKey}` }).catch(() => []);
        if (activeChatId !== chatId) return;
        const orphanKeys = (Array.isArray(index) ? index : []).slice(-20);
        if (!orphanKeys.length) return addText(container, 'p', '没有待恢复的增量。', 'ubm-note');
        for (const key of orphanKeys) {
            const orphan = await store.getJson({ namespace: STORE_NS, key });
            if (activeChatId !== chatId) return;
            const card = document.createElement('article');
            card.className = 'ubm-record';
            addText(card, 'div', `消息 #${orphan.messageIndex ?? '?'} · swipe ${orphan.swipeId ?? '?'}`, 'ubm-meta');
            addText(card, 'div', orphan.error ?? '记忆库暂不可用时暂存的增量');
            addText(card, 'div', `${orphan.parseableOps?.length ?? 0} 条可解析操作；${orphan.blocks?.filter(x => !x.ok).length ?? 0} 条解析失败`, 'ubm-meta');
            const apply = document.createElement('button');
            apply.type = 'button';
            apply.textContent = '应用到当前会话';
            apply.addEventListener('click', () => applyOrphan(key, orphan));
            card.append(apply);
            container.append(card);
        }
    } catch (error) {
        addText(container, 'p', `暂存区读取失败：${error.message}`, 'ubm-note');
    }
}

async function applyOrphan(key, orphan) {
    try {
        const db = await loadCurrentChat();
        if (!db || db.chatId !== orphan.chatId || db.chatId !== activeChatId) throw new Error('暂存增量与当前会话不匹配');
        const ref = sourceRef(orphan.messageIndex, orphan.swipeId, orphan.contentHash);
        const ops = attachSourceRefs(orphan.parseableOps ?? [], ref);
        const results = ops.length ? applyOperationsAtomic(db, activeChatId, ops, { source: { chatId: activeChatId, messageIndex: orphan.messageIndex, swipeId: orphan.swipeId, contentHash: orphan.contentHash } }) : [];
        const failures = results.filter(x => !x.ok);
        for (const block of (orphan.blocks ?? []).filter(x => !x.ok)) {
            db.pending.push({ pendingId: randomId('pending'), reason: `暂存增量解析失败：${block.error}`, raw: block.raw, messageIndex: orphan.messageIndex, swipeId: orphan.swipeId, createdAt: isoNow(), status: 'needs_review' });
        }
        if (failures.length) db.pending.push({ pendingId: randomId('pending'), reason: '暂存增量应用失败', detail: failures, messageIndex: orphan.messageIndex, swipeId: orphan.swipeId, createdAt: isoNow(), status: 'needs_review' });
        await queuePersist();
        const store = getGlobalStore();
        await store.deleteJson({ namespace: STORE_NS, key });
        const chatKey = (await sha256(activeChatId))?.slice(0, 24) ?? 'unknown';
        const indexKey = `orphan-index-${chatKey}`;
        const index = await store.getJson({ namespace: STORE_NS, key: indexKey }).catch(() => []);
        await store.setJson({ namespace: STORE_NS, key: indexKey, value: (Array.isArray(index) ? index : []).filter(item => item !== key) });
        setStatus(`已恢复 ${results.length - failures.length} 条记忆增量`);
        updatePanel();
    } catch (error) { setStatus(`恢复失败：${error.message}`, false); }
}

async function addManualRecord() {
    try {
        if (!activeDb || !activeChatId) throw new Error('当前没有活动会话');
        const proposition = panel.querySelector('#ubm-proposition').value.trim();
        if (!proposition) throw new Error('记忆内容不能为空');
        const recordType = panel.querySelector('#ubm-type').value;
        const visibility = panel.querySelector('#ubm-visibility').value;
        const subjectId = panel.querySelector('#ubm-subject').value.trim();
        if (visibility === 'character_scoped' && !subjectId) throw new Error('人物专属认知必须填写人物 ID');
        const result = applyOperationsAtomic(activeDb, activeChatId, [{
            op: 'add_record',
            data: {
                recordType,
                proposition,
                truthStatus: panel.querySelector('#ubm-truth').value,
                visibility,
                subjectId: subjectId || null,
                confidence: 1,
                sourceRefs: [],
                tags: ['manual'],
            },
        }]);
        if (!result[0]?.ok) throw new Error(result[0]?.error ?? '保存失败');
        panel.querySelector('#ubm-proposition').value = '';
        await queuePersist();
        setStatus('已添加记忆记录');
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function createManualBranch() {
    try {
        if (!activeDb) throw new Error('当前没有活动会话');
        const label = window.prompt('给新剧情分支起个名字：', '剧情分支');
        if (!label) return;
        forkBranch(activeDb, activeChatId, randomId('branch'), label);
        await queuePersist();
        setStatus(`已创建分支：${label}`);
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function rollbackManual() {
    try {
        if (!activeDb) throw new Error('当前没有活动会话');
        const raw = window.prompt(`输入要回滚到的记忆序号（0–${activeDb.sequence}）：`, String(activeDb.sequence));
        if (raw === null) return;
        const sequence = Number(raw);
        rollbackTo(activeDb, activeChatId, sequence, `回滚到序号 ${sequence}`);
        await queuePersist();
        setStatus(`已创建回滚分支，旧记录仍保留`);
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function switchBranch() {
    try {
        if (!activeDb) throw new Error('当前没有活动会话');
        const branchId = panel.querySelector('#ubm-branch-select')?.value;
        if (!branchId || !activeDb.branches[branchId]) throw new Error('目标分支不存在');
        activeDb.activeBranchId = branchId;
        rebuildStateIndex(activeDb, activeChatId, branchId);
        await queuePersist();
        setStatus(`已切换到分支：${activeDb.branches[branchId].label ?? branchId}`);
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

function downloadJson(filename, value) {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
}

function exportDatabase() {
    if (!activeDb || !activeChatId) return setStatus('当前没有活动会话', false);
    downloadJson(`unbound-memory-${activeChatId}.json`, activeDb);
    setStatus('已导出当前会话记忆');
}

async function importDatabase(event) {
    const file = event.target.files?.[0];
    if (!file || !activeChatId) return;
    try {
        const imported = JSON.parse(await file.text());
        if (!imported?.chatId || !imported?.branches || !Array.isArray(imported?.journal)) throw new Error('文件不是有效的无界记忆数据库');
        const importedId = imported.chatId;
        const newDb = forkSession(imported, importedId, activeChatId);
        activeDb = newDb;
        await queuePersist();
        setStatus(`已导入并独立继承 ${importedId} 的记忆`);
        updatePanel();
    } catch (error) { setStatus(`导入失败：${error.message}`, false); }
    finally { event.target.value = ''; }
}

function unbindEvents() {
    if (eventSource) for (const [eventName, handler] of listeners) eventSource.removeListener?.(eventName, handler);
    listeners = [];
}

function bindEvents() {
    bindEvent('CHAT_CHANGED', async () => {
        try { await loadCurrentChat(true); lastStatus = '已切换并加载当前会话记忆'; updatePanel(); }
        catch (error) { setStatus(error.message, false); }
    });
    bindEvent('CHAT_CREATED', async () => {
        try { await loadCurrentChat(true); updatePanel(); }
        catch (error) { setStatus(error.message, false); }
    });
    bindEvent('MESSAGE_SENT', async (messageIndex) => {
        try { await onUserMessage(messageIndex); }
        catch (error) { setStatus(`用户场记保存失败：${error.message}`, false); }
    });
    bindEvent('MESSAGE_RECEIVED', async (messageIndex, generationType) => {
        try { await onAssistantMessage(messageIndex, generationType); }
        catch (error) { setStatus(`AI 回复记忆处理失败：${error.message}`, false); }
    });
    bindEvent('MESSAGE_EDITED', onSourceChanged);
    bindEvent('MESSAGE_UPDATED', onSourceChanged);
    bindEvent('MESSAGE_DELETED', onSourceChanged);
    bindEvent('MESSAGE_SWIPED', onSourceChanged);
    bindEvent('MESSAGE_SWIPE_DELETED', onSourceChanged);
}

export async function activate() {
    if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    ctx = globalThis.SillyTavern?.getContext?.();
    eventSource = ctx?.eventSource;
    eventTypes = ctx?.event_types ?? ctx?.eventTypes;
    if (!ctx || !eventSource || !eventTypes) throw new Error('SillyTavern 1.19.1 context/event API unavailable');
    host = { api: { chat: { current: { handle: getLegacyHandle } }, extension: { store: getGlobalStore() } } };
    await loadSettings();
    registerApplicationModules();
    if (moduleManager.isEnabled('prompt-orchestrator')) await moduleManager.start('prompt-orchestrator', { context: ctx });
    mountPanel();
    if (moduleManager.isEnabled('memory-engine')) await moduleManager.start('memory-engine', { context: ctx });
    if (moduleManager.isEnabled('resource-center')) await moduleManager.start('resource-center', { context: ctx });
    renderApplicationModules();
    renderPromptModules();
    if (moduleManager.isStarted('memory-engine')) {
        lastStatus = '记忆模块已启用；当前会话已隔离加载';
    } else {
        lastStatus = '记忆模块已独立停用；原有数据保留';
    }
    updatePanel();
}

export async function deactivate() {
    if (moduleManager) await moduleManager.stopAll({ context: ctx });
    unbindPromptEvents();
    unbindEvents();
    moduleManager = null;
    document.getElementById('ubm-extension-root')?.remove();
    document.getElementById('ubm-panel')?.remove();
    panel = null;
    promptOrchestrator = null;
    moduleManager = null;
    updateAdapter = null;
    activeHandle = null;
    activeChatId = null;
    activeDb = null;
}

// SillyTavern 1.19.1 loads extension entrypoints as ES modules; bootstrap on import.
void activate().catch(error => console.error('[Unbound Memory] bootstrap failed', error));
window.addEventListener('pagehide', () => { void deactivate(); }, { once: true });
