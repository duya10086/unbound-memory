import { createDatabase, appendTurn, applyOperationsAtomic, forkBranch, forkSession, rollbackTo, retrieveWithEntityExpansion, getStats, getLiveState, rebuildStateIndex, replaceDatabaseWithImport } from './memory-core.js';
import { buildMemoryInjection, parseMemoryBlocks, stripMemoryBlocksFromPrompt } from './protocol.js';
import { makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from './snapshot-chain.js';
import { mountLibraryCenter } from './modules/library-center.js';
import { createPromptOrchestrator, DEFAULT_PROMPT_MODULES } from './modules/prompt-orchestrator.js';
import { normalizePromptPacks, createPromptPack, addPromptPackEntry, toPromptModules, exportPromptPacks, parsePromptPackImport, mergePromptPacks } from './modules/prompt-library.js';
import { githubService } from './core/github-service.js';
import { createModuleManager } from './core/module-manager.js';
import { createSillyTavernAdapter } from './adapters/sillytavern-1.19.1.js';
import { filterRecordsByCurrentSources, filterRecordsAfterDirtyIndex, getEarliestDirtyMessageIndex, hasCapturedSourceTurn, isRecordSourceCurrent, rebuildRecordProjection, appendSourceRevision, isUnselectedSwipeDeletion, canRebaseDeletedSwipe, resolveSourceSwipeId } from './source-lifecycle.js';
import { commitPersistence, needsCommittedSnapshotRestore, writeCommitPointerSafely } from './persistence-transaction.js';
import { createSerialQueue } from './core/serial-queue.js';
import { readChatPromptPackIds, withChatPromptPackIds } from './core/chat-prompt-selection.js';
import { normalizeExtensionSettings } from './core/settings.js';
import { compareVersions } from './core/semver.js';
import { createIndexedDBStore } from './core/indexeddb-store.js';
import { recordInstalledResource } from './core/installed-resources.js';
import { readBoundedResourceBlob } from './resources/download-limits.js';

const EXT_ID = 'unbound-memory';
const STORE_NS = 'unbound-memory';
const DB_KEY = 'database';
const CURRENT_VERSION = '0.5.0-beta';
const UPDATE_REPOSITORY = 'https://github.com/duya10086/unbound-memory';
const UPDATE_MANIFEST_API = 'https://api.github.com/repos/duya10086/unbound-memory/contents/manifest.json?ref=main';
const UPDATE_ARCHIVE_API = 'https://api.github.com/repos/duya10086/unbound-memory/zipball/main';
const UPDATE_ARCHIVE_MAX_BYTES = 100 * 1024 * 1024;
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
    promptPacks: [],
    promptBudgetChars: 10000,
    moduleStates: {},
    installedResources: [],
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
let editingPromptEntry = null;
let resourceCenterHandle = null;
let moduleManager;
let listeners = [];
let promptListeners = [];
let loadSerial = 0;
let saveQueue = Promise.resolve();
const memoryTransactionQueue = createSerialQueue();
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
const indexedStore = createIndexedDBStore({ databaseName: IDB_NAME, storeName: IDB_STORE });
const idbGet = key => indexedStore.get(key);
const idbSet = (key, value) => indexedStore.set(key, value);
const idbDelete = key => indexedStore.delete(key);
function getGlobalStore() {
    return {
        getJson: ({ namespace, key }) => idbGet(`${namespace}:${key}`),
        setJson: ({ namespace, key, value }) => idbSet(`${namespace}:${key}`, value),
        deleteJson: ({ namespace, key }) => idbDelete(`${namespace}:${key}`),
    };
}
function getLiveContext() {
    const getter = host?.getContext ?? globalThis.SillyTavern?.getContext;
    if (typeof getter === 'function') {
        try {
            const current = getter.call(host ?? globalThis.SillyTavern);
            if (current && typeof current === 'object') {
                ctx = current;
                return current;
            }
        } catch {
            // Keep the last usable context if the host is temporarily unavailable.
        }
    }
    return ctx;
}

function currentStableChatId() {
    const context = getLiveContext();
    const value = context?.getCurrentChatId?.() || context?.chatId;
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
            get: async () => {
                if (currentStableChatId() !== chatId) throw new Error('当前聊天已切换，已取消读取旧会话元数据。');
                return getLiveContext()?.chatMetadata ?? {};
            },
            setExtension: async ({ namespace, value }) => {
                if (currentStableChatId() !== chatId) throw new Error('当前聊天已切换，已取消写入旧会话提交指针。');
                const context = getLiveContext();
                const metadata = context?.chatMetadata;
                if (!metadata || typeof metadata !== 'object') throw new Error('当前聊天元数据不可用，已拒绝写入记忆提交指针。');
                await writeCommitPointerSafely({
                    metadata,
                    namespace,
                    value,
                    save: () => {
                        if (currentStableChatId() !== chatId) throw new Error('保存记忆提交指针前聊天已切换。');
                        const live = getLiveContext();
                        if (typeof live?.saveMetadata !== 'function') throw new Error('SillyTavern 当前上下文不支持保存聊天元数据。');
                        return live.saveMetadata();
                    },
                });
            },
        },
    };
}

async function loadSettings() {
    const saved = getLiveContext()?.extensionSettings?.[EXT_ID];
    settings = normalizeExtensionSettings(saved, DEFAULT_SETTINGS);
    try { settings.promptPacks = normalizePromptPacks(settings.promptPacks ?? []); }
    catch (error) {
        console.warn('[Unbound Memory] invalid creator prompt packs were ignored', error);
        settings.promptPacks = [];
    }
}

async function saveSettings() {
    const context = getLiveContext();
    if (context?.extensionSettings) {
        context.extensionSettings[EXT_ID] = { ...settings };
        context.saveSettingsDebounced?.();
    }
}

function metadataLineage(meta) {
    return meta?.extensions?.[EXT_ID] ?? null;
}

function getCurrentChatPromptPackIds() {
    if (!currentStableChatId()) return [];
    const available = (settings.promptPacks ?? []).map(pack => pack.id);
    return readChatPromptPackIds(getLiveContext()?.chatMetadata, available);
}

async function saveCurrentChatPromptPackIds(ids) {
    const context = getLiveContext();
    const chatId = context?.getCurrentChatId?.() || context?.chatId;
    if (!chatId || (activeDb && chatId !== activeChatId)) throw new Error('当前没有可保存的活动会话，已拒绝修改资料包绑定。');
    const before = context.chatMetadata ?? {};
    const available = (settings.promptPacks ?? []).map(pack => pack.id);
    const next = withChatPromptPackIds(before, ids, available);
    const applyMetadata = value => {
        const live = getLiveContext();
        if (typeof live?.updateChatMetadata === 'function') {
            // SillyTavern's context exposes chatMetadata as a snapshot; this method
            // updates the actual module-level metadata binding used by saveMetadata().
            live.updateChatMetadata(value, true);
            return;
        }
        const target = live?.chatMetadata;
        if (!target || typeof target !== 'object') throw new Error('当前聊天元数据不可用。');
        for (const key of Object.keys(target)) if (!(key in value)) delete target[key];
        Object.assign(target, value);
    };
    if (currentStableChatId() !== chatId) throw new Error('保存资料包绑定前聊天已切换，操作已取消。');
    applyMetadata(next);
    try {
        const live = getLiveContext();
        if (typeof live?.saveMetadata !== 'function') throw new Error('SillyTavern 当前上下文不支持保存聊天元数据。');
        await live.saveMetadata();
    } catch (error) {
        if (currentStableChatId() === chatId) applyMetadata(before);
        throw error;
    }
}

async function readGlobalSnapshot(snapshotId) {
    const store = getGlobalStore();
    if (!store || !snapshotId) return null;
    // Distinguish a genuinely missing snapshot from an IndexedDB read failure.
    // Treating a transient read error as absence can misdiagnose a recoverable
    // storage outage as a broken snapshot chain.
    return await store.getJson({ namespace: STORE_NS, key: snapshotId });
}

async function reconstructGlobalSnapshot(snapshotId) {
    const chain = [];
    let cursor = snapshotId;
    let hops = 0;
    while (cursor) {
        if (++hops > SNAPSHOT_CHECKPOINT_INTERVAL + 5) throw new Error('记忆继承快照链过长或缺少检查点');
        const node = await readGlobalSnapshot(cursor);
        if (!node) throw new Error(`继承快照不存在：${cursor}`);
        if (node.snapshotId !== cursor) throw new Error('快照 ID 与存储键不匹配');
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
        refreshPromptConfiguration();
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
        handle.store.getJson({ namespace: STORE_NS, key: DB_KEY }),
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
    } else if (lineage?.snapshotId && (!db || db.chatId !== chatId || needsCommittedSnapshotRestore(db.sequence, lineage.snapshotSequence ?? 0))) {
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
    refreshPromptConfiguration();
    updatePanel();
    if (inheritedCopy) await queuePersist(true); // child gets its own base checkpoint
    return db;
}

async function persistDatabase(handle, chatId, db, commitInfo) {
    if (!handle || !chatId || db?.chatId !== chatId) throw new Error('记忆保存被隔离校验拒绝');
    const globalStore = getGlobalStore();
    if (!globalStore) throw new Error('缺少全局扩展存储，无法创建复制继承快照');
    const { snapshotId, parentSnapshotId, parentSequence, forceBase } = commitInfo;
    const snapshot = forceBase || !parentSnapshotId
        ? makeBaseSnapshot(db, snapshotId, isoNow())
        : makeDeltaSnapshot(db, { snapshotId, parentSnapshotId, parentSequence, parentDepth: commitInfo.parentDepth ?? 0, createdAt: isoNow() });

    // The metadata pointer is the final commit marker. Recovery always restores
    // its referenced snapshot if the local database projection is ahead or behind.
    await commitPersistence({
        writeSnapshot: () => globalStore.setJson({ namespace: STORE_NS, key: snapshotId, value: snapshot }),
        writeDatabase: () => handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db }),
        writeCommitPointer: () => handle.metadata.setExtension({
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
        }),
    });
    return { snapshotId, sequence: db.sequence, depth: snapshot.depth ?? 0 };
}


function enqueueMemoryTransaction(expectedChatId, action, { rollbackOnError = true, throwOnChatMismatch = false } = {}) {
    return memoryTransactionQueue(async () => {
        const requestedChatId = expectedChatId ?? activeChatId;
        if (requestedChatId && activeChatId && activeChatId !== requestedChatId) {
            if (throwOnChatMismatch) throw new Error('当前聊天已切换，已取消针对旧会话的操作。');
            return;
        }
        const db = await loadCurrentChat();
        if (!db) return;
        const chatId = requestedChatId ?? db.chatId;
        if (db.chatId !== chatId || activeChatId !== chatId) return;
        const before = rollbackOnError ? clone(db) : null;
        try {
            return await action(db, chatId);
        } catch (error) {
            if (rollbackOnError && before && activeDb === db && activeChatId === chatId) {
                for (const key of Object.keys(db)) delete db[key];
                Object.assign(db, before);
                updatePanel();
            }
            throw error;
        }
    });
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
    const item = {
        pendingId: randomId('pending'),
        reason,
        messageIndex,
        swipeId,
        detail,
        branchId: activeDb.activeBranchId,
        createdAt: isoNow(),
        status: 'needs_review',
    };
    activeDb.pending.push(item);
    lastStatus = `记忆待核对：${reason}`;
    return item;
}

function contentToText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.text ?? '')).join('\n');
    return String(content ?? '');
}

function sourceRef(messageIndex, swipeId, contentHash) {
    return { chatId: activeChatId, messageIndex, swipeId, contentHash };
}

const SOURCE_DEPENDENCY_WINDOW = 64;

async function captureSourceDependencies(messageIndex, chatId) {
    const chat = Array.isArray(getLiveContext()?.chat) ? getLiveContext()?.chat : [];
    const start = Math.max(0, messageIndex - SOURCE_DEPENDENCY_WINDOW);
    const indices = [];
    for (let index = start; index < messageIndex; index++) {
        if (chat[index]) indices.push(index);
    }
    return Promise.all(indices.map(async index => {
        const message = chat[index];
        return {
            chatId,
            messageIndex: index,
            swipeId: Number.isInteger(message.swipe_id) ? message.swipe_id : null,
            contentHash: await sha256(message.mes ?? ''),
        };
    }));
}

async function rebuildActiveMemoryProjection({ dirtyIndex = null } = {}) {
    const db = activeDb;
    const chatId = activeChatId;
    const chat = Array.isArray(getLiveContext()?.chat) ? getLiveContext()?.chat : [];
    if (!db || !chatId || db.chatId !== chatId) throw new Error('当前会话记忆库不可用，无法重建来源投影');

    const sourceIndices = new Set();
    const collectSource = source => {
        if (source?.chatId === chatId && Number.isInteger(source.messageIndex)) {
            sourceIndices.add(source.messageIndex);
        }
    };
    for (const entry of db.journal ?? []) {
        collectSource(entry.source);
        for (const source of entry.source?.dependencies ?? []) collectSource(source);
        for (const source of entry.operation?.data?.sourceRefs ?? []) collectSource(source);
    }
    for (const record of Object.values(db.records ?? {})) {
        for (const source of record.sourceRefs ?? []) collectSource(source);
    }

    const contentHashes = new Map();
    for (const index of [...sourceIndices].sort((a, b) => a - b)) {
        const message = chat[index];
        if (message) contentHashes.set(index, await sha256(message.mes ?? ''));
    }
    if (activeDb !== db || activeChatId !== chatId) throw new Error('重建期间当前会话已切换');

    const projection = rebuildRecordProjection(db, { chat, chatId, dirtyIndex, contentHashes });
    db.records = projection.records;
    rebuildStateIndex(db, chatId, db.activeBranchId);
    return projection;
}

async function onUserMessage(messageIndex) {
    if (!settings.enabled || !settings.autoCapture) return;
    const expectedChatId = activeChatId;
    return enqueueMemoryTransaction(expectedChatId, async (db, chatId) => {
        const message = getLiveContext()?.chat?.[messageIndex];
        if (!message) return;
        const hash = await sha256(message.mes ?? '');
        if (activeChatId !== chatId) return;
        const alreadyCaptured = hasCapturedSourceTurn(db, {
            role: 'user',
            messageIndex,
            swipeId: null,
            contentHash: hash,
        });
        if (alreadyCaptured) return;
        appendTurn(db, chatId, {
            role: 'user', messageIndex, swipeId: null, contentHash: hash,
            content: '', source: 'chat_message_reference',
        });
        await queuePersist();
        lastStatus = '已记录用户消息场记';
        updatePanel();
    });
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

async function processAssistantMessage(messageIndex, generationType = 'normal', expectedChatId = null) {
    const chatIdAtStart = expectedChatId ?? activeChatId;
    const message = getLiveContext()?.chat?.[messageIndex];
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

    const alreadyCaptured = hasCapturedSourceTurn(db, { messageIndex, swipeId, contentHash: hash });
    if (settings.autoCapture && !alreadyCaptured) {
        appendTurn(db, activeChatId, {
            role: 'assistant', messageIndex, swipeId, contentHash: hash,
            content: '', source: `chat_message_reference:${generationType}`,
        });
    } else if (parsed.blocks.length && !settings.autoCapture) {
        db.pending.push({ pendingId: randomId('pending'), reason: '自动记忆记录已关闭；本轮机器增量未自动应用', raw: parsed.blocks.map(x => x.raw).join('\n'), messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
    }

    if (settings.autoCapture && parsed.blocks.length && !alreadyCaptured) {
        for (const block of parsed.blocks.filter(x => !x.ok)) {
            db.pending.push({ pendingId: randomId('pending'), reason: `记忆增量解析失败：${block.error}`, raw: block.raw, messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
        }
        const ref = sourceRef(messageIndex, swipeId, hash);
        const ops = attachSourceRefs(parsed.ops, ref);
        if (ops.length) {
            const sourceDependencies = await captureSourceDependencies(messageIndex, activeChatId);
            if (activeChatId !== chatIdAtStart) {
                await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, 'chat changed while capturing source dependencies', hash, chatIdAtStart);
                return;
            }
            const results = applyOperationsAtomic(db, activeChatId, ops, {
                source: { chatId: activeChatId, messageIndex, swipeId, contentHash: hash, generationType, dependencies: sourceDependencies },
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

    // A swipe selection event fires before the replacement generation. Once
    // the newly selected last message has been captured, its temporary dirty
    // marker can be cleared; older swipe records remain excluded by swipe ID.
    if (generationType === 'swipe' && messageIndex === (getLiveContext()?.chat?.length ?? 0) - 1) {
        for (const item of db.pending) {
            if (item.status === 'resolved' || item.messageIndex !== messageIndex) continue;
            const eventType = item.detail?.eventType;
            if (eventType === 'MESSAGE_SWIPED' || eventType === 'MESSAGE_SWIPE_DELETED') {
                item.status = 'resolved';
                item.resolvedAt = isoNow();
                item.resolution = 'selected swipe version recaptured';
            }
        }
    }

    await queuePersist();
    updatePanel();
}

function onAssistantMessage(messageIndex, generationType = 'normal') {
    const expectedChatId = activeChatId;
    return enqueueMemoryTransaction(expectedChatId, async (db, chatId) => {
        await processAssistantMessage(messageIndex, generationType, chatId);
    });
}

async function processPromptReady(eventData) {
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
                const earliestDirtyIndex = getEarliestDirtyMessageIndex(db.pending);
                const isMemorySourceValid = record =>
                    isRecordSourceCurrent(record, getLiveContext()?.chat, targetChatId, db)
                    && filterRecordsAfterDirtyIndex([record], earliestDirtyIndex).length > 0;
                const retrievedRecords = retrieveWithEntityExpansion(db, targetChatId, query, {
                    audience: 'author',
                    branchId: db.activeBranchId,
                    contextQuery,
                    topK: settings.topK,
                    isSourceValid: isMemorySourceValid,
                });
                // Apply the same source boundary to records and their retractions:
                // an invalid tombstone must not continue hiding an earlier valid fact.
                const currentVersionRecords = filterRecordsByCurrentSources(retrievedRecords, getLiveContext()?.chat, targetChatId, db);
                const records = filterRecordsAfterDirtyIndex(currentVersionRecords, earliestDirtyIndex);
                let historyHits = [];
                if (query.trim().length >= 2 && typeof targetHandle?.searchMessages === 'function') {
                    try {
                        let historyEndIndex = Math.max(-1, (getLiveContext()?.chat?.length ?? 0) - 2);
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
                    const liveState = filterRecordsAfterDirtyIndex(
                        getLiveState(db, targetChatId, db.activeBranchId, {
                            isSourceValid: record => isRecordSourceCurrent(record, getLiveContext()?.chat, targetChatId),
                        }),
                        earliestDirtyIndex,
                    );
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


async function processTextPromptReady(eventData) {
    if (typeof eventData?.prompt !== 'string' || eventData.dryRun === true) return;
    const parsed = parseMemoryBlocks(eventData.prompt);
    eventData.prompt = parsed.clean;
    if (eventData.prompt.includes('[UNBOUND PROMPT ORCHESTRATOR v1]')) return;

    const initialChatId = activeChatId;
    const initialHandle = activeHandle;
    const extraModules = [];
    if (moduleManager?.isStarted('memory-engine') && settings.enabled && settings.autoInject) {
        try {
            const db = await loadCurrentChat();
            const targetChatId = initialChatId ?? activeChatId;
            const targetHandle = initialHandle ?? activeHandle;
            if (db && db.chatId === targetChatId && activeChatId === targetChatId && activeHandle === targetHandle) {
                // Text Completion exposes one flattened prompt rather than role-tagged messages.
                // Use the tail as the strongest scene signal and a preceding slice as weaker context.
                const query = eventData.prompt.slice(-3200);
                const contextQuery = eventData.prompt.slice(-7000, -3200);
                const earliestDirtyIndex = getEarliestDirtyMessageIndex(db.pending);
                const isMemorySourceValid = record =>
                    isRecordSourceCurrent(record, getLiveContext()?.chat, targetChatId, db)
                    && filterRecordsAfterDirtyIndex([record], earliestDirtyIndex).length > 0;
                const retrievedRecords = retrieveWithEntityExpansion(db, targetChatId, query, {
                    audience: 'author',
                    branchId: db.activeBranchId,
                    contextQuery,
                    topK: settings.topK,
                    isSourceValid: isMemorySourceValid,
                });
                const currentVersionRecords = filterRecordsByCurrentSources(retrievedRecords, getLiveContext()?.chat, targetChatId, db);
                const records = filterRecordsAfterDirtyIndex(currentVersionRecords, earliestDirtyIndex);
                const liveState = filterRecordsAfterDirtyIndex(
                    getLiveState(db, targetChatId, db.activeBranchId, {
                        isSourceValid: record => isRecordSourceCurrent(record, getLiveContext()?.chat, targetChatId),
                    }),
                    earliestDirtyIndex,
                );
                const injection = buildMemoryInjection(records, db.pending, {
                    maxChars: settings.maxInjectionChars,
                    autoCapture: settings.autoCapture,
                    liveState,
                });
                if (injection.trim()) extraModules.push({
                    id: 'memory-context',
                    name: '会话记忆上下文',
                    priority: 120,
                    enabled: true,
                    scopes: ['story'],
                    content: injection,
                });
                if (activeChatId !== targetChatId || activeHandle !== targetHandle) return;
            }
        } catch (error) {
            console.warn('[Unbound Memory] text prompt memory retrieval failed; continuing with writing modules', error);
            lastStatus = '文本补全记忆检索暂不可用，已继续使用叙事提示词模块';
        }
    }

    const result = promptOrchestrator?.injectText(eventData.prompt, {
        scope: 'story',
        budgetChars: Math.max(settings.promptBudgetChars ?? 10000, (settings.maxInjectionChars ?? 6500) + 2500),
        extraModules,
    });
    if (result?.injected) {
        eventData.prompt = result.prompt;
        lastStatus = '文本补全已注入创作规则' + (extraModules.length ? '与会话记忆' : '');
    }
    updatePanel();
}

function onTextPromptReady(eventData) {
    return memoryTransactionQueue(() => processTextPromptReady(eventData));
}

function onPromptReady(eventData) {
    // Treat prompt assembly as a read transaction: it observes one stable
    // memory projection and prevents writes from interleaving mid-injection.
    return memoryTransactionQueue(() => processPromptReady(eventData));
}


function eventIndex(args) {
    if (Number.isInteger(args?.[0])) return args[0];
    if (Number.isInteger(args?.[0]?.messageId)) return args[0].messageId;
    if (Number.isInteger(args?.[0]?.index)) return args[0].index;
    return null;
}

async function onSourceChanged(eventType, ...args) {
    const expectedChatId = activeChatId;
    try {
        await enqueueMemoryTransaction(expectedChatId, async (db, chatId) => {
            const index = eventIndex(args);

            // Deleting an unselected alternate swipe does not change the source
            // currently represented in memory and therefore needs no quarantine.
            if (eventType === 'MESSAGE_SWIPE_DELETED') {
                const payload = args[0];
                const capturedTurn = [...(db.ledger ?? [])].reverse().find(entry =>
                    entry.messageIndex === payload?.messageId
                    && Number.isInteger(entry.swipeId)
                    && entry.contentHash
                    && String(entry.source ?? '').startsWith('chat_message_reference'));
                const capturedSwipeId = capturedTurn ? resolveSourceSwipeId({
                    chatId, messageIndex: capturedTurn.messageIndex,
                    swipeId: capturedTurn.swipeId, contentHash: capturedTurn.contentHash,
                }, capturedTurn.seq, db.sourceRevisions) : null;
                // ST has already updated message.swipe_id before emitting this event.
                // Compare against the version memory actually captured, not the new
                // selected index; deleting the last selected swipe otherwise looks
                // like deletion of an unselected alternate.
                if (isUnselectedSwipeDeletion(payload?.swipeId, capturedSwipeId)) return;

                // Removing an alternate before the captured version shifts its
                // numeric index. Rebase only when the event's new selected index
                // and the selected text hash prove that the captured content survived.
                if (Number.isInteger(capturedSwipeId) && Number.isInteger(payload?.swipeId)
                    && payload.swipeId < capturedSwipeId) {
                    const selectedMessage = getLiveContext()?.chat?.[payload.messageId];
                    const selectedHash = selectedMessage ? await sha256(selectedMessage.mes ?? '') : null;
                    if (activeDb !== db || activeChatId !== chatId) return;
                    const rebase = canRebaseDeletedSwipe({
                        chatId,
                        messageIndex: payload.messageId,
                        deletedSwipeId: payload.swipeId,
                        capturedSwipeId,
                        newSelectedSwipeId: payload.newSwipeId,
                        capturedContentHash: capturedTurn?.contentHash,
                        selectedContentHash: selectedHash,
                    });
                    if (rebase) {
                        appendSourceRevision(db, {
                            ...rebase,
                            sequence: db.sequence,
                            eventType,
                            createdAt: isoNow(),
                        });
                        db.updatedAt = isoNow();
                        await queuePersist();
                        lastStatus = '备用 swipe 删除：已验证正文未变，记忆来源索引已自动校正';
                        updatePanel();
                        return;
                    }
                }
            }

            // At the final message there are no downstream turns to invalidate.
            // Source-version filtering is sufficient for selecting an existing swipe;
            // a newly generated swipe is captured by the following MESSAGE_RECEIVED.
            if (eventType === 'MESSAGE_SWIPED' && index === (getLiveContext()?.chat?.length ?? 0) - 1) {
                updatePanel();
                return;
            }

            const affectedIndex = Number.isInteger(index) ? index : 0;
            const revisionMessage = getLiveContext()?.chat?.[affectedIndex];
            const revisionHash = revisionMessage ? await sha256(revisionMessage.mes ?? '') : null;
            if (activeDb !== db || activeChatId !== chatId) return;

            const eventTypes = [eventType];
            const existingPending = [...db.pending].reverse().find(item =>
                item.status !== 'resolved'
                && item.messageIndex === affectedIndex
                && item.detail?.sourceChange === true);
            const pendingItem = existingPending ?? addPending(
                `聊天记录发生${eventType}变化，记忆已按来源日志重建；请核对受影响的后续剧情`,
                affectedIndex,
                null,
                { sourceChange: true, eventTypes, eventArgsShape: args.map(x => Array.isArray(x) ? `array(${x.length})` : typeof x) },
            );
            if (existingPending) {
                pendingItem.reason = `聊天记录发生${eventType}变化，记忆已按来源日志重建；请核对受影响的后续剧情`;
                pendingItem.detail = {
                    ...pendingItem.detail,
                    eventTypes: [...new Set([...(pendingItem.detail.eventTypes ?? []), ...eventTypes])],
                    eventArgsShape: args.map(x => Array.isArray(x) ? `array(${x.length})` : typeof x),
                };
            }
            appendSourceRevision(db, {
                messageIndex: affectedIndex,
                swipeId: Number.isInteger(revisionMessage?.swipe_id) ? revisionMessage.swipe_id : null,
                contentHash: revisionHash,
                sequence: db.sequence,
                eventType,
                createdAt: isoNow(),
            });
            db.updatedAt = isoNow();
            const dirtyIndex = getEarliestDirtyMessageIndex(db.pending);
            const projection = await rebuildActiveMemoryProjection({ dirtyIndex });
            if (pendingItem) {
                pendingItem.detail = {
                    ...(pendingItem.detail ?? {}),
                    replayed: true,
                    retainedRecordCount: projection.retainedRecordCount,
                    invalidatedRecordCount: projection.invalidatedRecordCount,
                    invalidatedJournalSequences: projection.invalidJournalSequences,
                };
            }
            lastStatus = `记忆来源重建完成：保留 ${projection.retainedRecordCount} 条，隔离 ${projection.invalidatedRecordCount} 条；原始操作日志未删除`;
            await queuePersist();
            updatePanel();
        }, { rollbackOnError: false });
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
    const bind = (eventName, handler) => {
        if (!eventName) return;
        eventSource.on(eventName, handler);
        promptListeners.push([eventName, handler]);
    };
    bind(eventTypes?.CHAT_CHANGED, () => refreshPromptConfiguration());
    bind(eventTypes?.CHAT_CREATED, () => refreshPromptConfiguration());
    bind(eventTypes?.CHAT_COMPLETION_PROMPT_READY, async eventData => {
        try { await onPromptReady(eventData); }
        catch (error) { setStatus('提示词编排失败：' + error.message, false); }
    });
    // SillyTavern 1.19.1 uses GENERATE_AFTER_COMBINE_PROMPTS for Text Completion.
    // The marker check in injectText makes this safe when the same event is emitted twice.
    bind(eventTypes?.GENERATE_AFTER_COMBINE_PROMPTS, async eventData => {
        try { await onTextPromptReady(eventData); }
        catch (error) { setStatus('文本补全提示词编排失败：' + error.message, false); }
    });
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

async function fetchLatestManifest(accessToken = '') {
    const response = await githubService.fetch(UPDATE_MANIFEST_API, { accessToken });
    if (!response.ok) {
        const detail = response.status === 404
            ? '仓库可能是私有的；请填写对 unbound-memory 具有 Contents: Read-only 权限的 Fine-grained PAT。'
            : response.status === 401
                ? 'GitHub 更新令牌无效或已过期。'
                : response.status === 403 || response.status === 429
                    ? 'GitHub API 权限不足或请求次数受限，请检查令牌权限后稍后再试。'
                    : 'GitHub 版本接口返回 HTTP ' + response.status;
        throw new Error(detail);
    }
    const file = await response.json();
    if (file.type !== 'file' || typeof file.content !== 'string') throw new Error('GitHub 返回的 manifest.json 格式不正确。');
    const manifest = JSON.parse(decodeBase64Utf8(file.content));
    if (typeof manifest.version !== 'string' || !manifest.version.trim()) throw new Error('远程 manifest.json 缺少有效版本号。');
    const homePage = String(manifest.homePage || '').replace(/\.git$/i, '').replace(/\/$/, '').toLowerCase();
    if (homePage !== UPDATE_REPOSITORY.toLowerCase()) throw new Error('远程版本清单缺少官方仓库地址或地址不匹配，已停止更新。');
    return manifest;
}

async function checkForUpdates() {
    const checkButton = document.getElementById('ubm-check-updates');
    const updateLink = document.getElementById('ubm-install-update');
    const updateButton = document.getElementById('ubm-update-now');
    const accessToken = document.getElementById('ubm-update-token')?.value.trim() ?? '';
    if (!checkButton || !updateLink || !updateButton) return;
    checkButton.disabled = true;
    updateLink.hidden = true;
    updateButton.hidden = true;
    updateAvailable = false;
    updatePackageUrl = '';
    setUpdateInfo('正在通过 GitHub API 检查官方版本；私有仓库请填写只读令牌……');
    try {
        const remoteManifest = await fetchLatestManifest(accessToken);
        const latestVersion = remoteManifest.version.trim();
        const comparison = compareVersions(latestVersion, CURRENT_VERSION);
        if (comparison === null) throw new Error('无法比较版本号：本地或远程版本格式不受支持。');
        if (comparison > 0) {
            updateAvailable = true;
            updatePackageUrl = UPDATE_ARCHIVE_API;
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


async function downloadUpdateZip() {
    const button = document.getElementById('ubm-install-update');
    const accessToken = document.getElementById('ubm-update-token')?.value.trim() ?? '';
    if (!button || !updatePackageUrl) return;
    button.disabled = true;
    const previous = button.textContent;
    button.textContent = '下载中…';
    try {
        const response = await githubService.fetch(updatePackageUrl, { accessToken });
        if (!response.ok) {
            const detail = response.status === 404
                ? '私有仓库需要具有 Contents: Read-only 权限的更新令牌。'
                : 'GitHub ZIP 接口返回 HTTP ' + response.status;
            throw new Error(detail);
        }
        const blob = await readBoundedResourceBlob(response, UPDATE_ARCHIVE_MAX_BYTES, '更新 ZIP 文件');
        if (!blob.size) throw new Error('GitHub 返回了空 ZIP 文件。');
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'unbound-memory-main.zip';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        setUpdateInfo('ZIP 备用包已下载。请先在临时目录解压并备份插件，再覆盖源文件；若原目录有 .git 文件夹，请保留它。', 'good');
    } catch (error) {
        setUpdateInfo('ZIP 下载失败：' + error.message, 'bad');
    } finally {
        button.disabled = false;
        button.textContent = previous;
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
        const result = await updateAdapter.updateExtension(EXT_ID, { global: scope === 'global', expectedRemoteUrl: UPDATE_REPOSITORY, expectedBranch: 'main' });
        if (result.isUpToDate) {
            setUpdateInfo('酒馆服务器报告当前 Git 版本已是最新（' + result.shortCommitHash + '）。如果版本清单仍显示有更新，请重新检查版本清单。', 'good');
        } else {
            setUpdateInfo('插件文件已由酒馆服务器更新到 ' + result.shortCommitHash + '。请刷新酒馆页面加载新版本；不要清除浏览器站点数据。', 'good');
        }
        updateAvailable = false;
        button.hidden = true;
        if (zipLink) zipLink.hidden = true;
    } catch (error) {
        setUpdateInfo('酒馆自动更新失败：' + error.message + '。可以使用 ZIP 备用包；请在临时目录解压、备份后覆盖源文件，并保留原 .git 文件夹。', 'bad');
        if (zipLink) zipLink.hidden = false;
    } finally {
        button.disabled = false;
        button.textContent = previous;
    }
}

function initializePromptOrchestrator() {
    promptOrchestrator = createPromptOrchestrator({
        modules: [...DEFAULT_PROMPT_MODULES, ...toPromptModules((settings.promptPacks ?? []).filter(pack => getCurrentChatPromptPackIds().includes(pack.id)))],
        state: settings.promptModuleStates ?? {},
        maxChars: settings.promptBudgetChars ?? 7000,
    });
}

function refreshPromptConfiguration() {
    if (promptOrchestrator) settings.promptModuleStates = promptOrchestrator.getState();
    if (moduleManager?.isStarted('prompt-orchestrator')) initializePromptOrchestrator();
    else promptOrchestrator = null;
    renderPromptModules();
    renderPromptLibrary();
}

async function persistPromptLibrary() {
    settings.promptPacks = normalizePromptPacks(settings.promptPacks ?? []);
    if (promptOrchestrator) settings.promptModuleStates = promptOrchestrator.getState();
    await saveSettings();
    refreshPromptConfiguration();
}

function renderPromptLibrary() {
    const container = document.getElementById('ubt-prompt-pack-list');
    const selector = document.getElementById('ubt-prompt-entry-pack');
    if (!container || !selector) return;
    const packs = normalizePromptPacks(settings.promptPacks ?? []);
    container.replaceChildren();
    selector.replaceChildren();
    for (const pack of packs) {
        const option = document.createElement('option');
        option.value = pack.id;
        option.textContent = pack.name;
        selector.append(option);

        const card = document.createElement('section');
        card.className = 'ubt-prompt-pack-card';
        const header = document.createElement('div');
        header.className = 'ubt-prompt-pack-header';
        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'ubt-prompt-pack-toggle';
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = pack.enabled;
        toggle.addEventListener('change', async () => {
            const target = settings.promptPacks.find(item => item.id === pack.id);
            if (target) target.enabled = toggle.checked;
            try { await persistPromptLibrary(); setStatus('资料包状态已保存'); }
            catch (error) { setStatus('保存资料包失败：' + error.message, false); }
        });
        const title = document.createElement('strong');
        title.textContent = pack.name;
        toggleLabel.title = '在创作资料库中启用或停用此包';
        toggleLabel.append(toggle, title);
        const chatToggleLabel = document.createElement('label');
        chatToggleLabel.className = 'ubt-prompt-pack-toggle';
        const chatToggle = document.createElement('input');
        chatToggle.type = 'checkbox';
        chatToggle.checked = getCurrentChatPromptPackIds().includes(pack.id);
        chatToggle.disabled = !activeChatId || !pack.enabled;
        chatToggle.title = activeChatId ? '仅为当前会话启用此资料包' : '打开一个酒馆会话后才能绑定资料包';
        chatToggle.addEventListener('change', async () => {
            const ids = getCurrentChatPromptPackIds();
            const next = chatToggle.checked ? [...ids, pack.id] : ids.filter(id => id !== pack.id);
            try {
                await saveCurrentChatPromptPackIds(next);
                refreshPromptConfiguration();
                setStatus('当前会话的创作资料包已更新');
            } catch (error) { chatToggle.checked = !chatToggle.checked; setStatus('绑定资料包失败：' + error.message, false); }
        });
        const chatToggleText = document.createElement('small');
        chatToggleText.textContent = '当前会话';
        chatToggleLabel.append(chatToggle, chatToggleText);
        const removePack = document.createElement('button');
        removePack.type = 'button';
        removePack.textContent = '删除资料包';
        removePack.addEventListener('click', async () => {
            settings.promptPacks = settings.promptPacks.filter(item => item.id !== pack.id);
            if (editingPromptEntry?.packId === pack.id) resetPromptEntryEditor();
            try {
                await saveCurrentChatPromptPackIds(getCurrentChatPromptPackIds().filter(id => id !== pack.id));
                await persistPromptLibrary(); setStatus('已删除资料包：' + pack.name); }
            catch (error) { setStatus('删除资料包失败：' + error.message, false); }
        });
        header.append(toggleLabel, chatToggleLabel, removePack);
        card.append(header);
        if (pack.description) addText(card, 'p', pack.description, 'ubt-prompt-pack-description');
        const entries = document.createElement('div');
        entries.className = 'ubt-prompt-pack-entries';
        if (!pack.entries.length) addText(entries, 'p', '这个资料包还没有条目。', 'ubm-note');
        for (const entry of pack.entries) {
            const row = document.createElement('div');
            row.className = 'ubt-prompt-pack-entry';
            const entryToggle = document.createElement('input');
            entryToggle.type = 'checkbox';
            entryToggle.checked = entry.enabled;
            entryToggle.setAttribute('aria-label', '启用 ' + entry.name);
            entryToggle.addEventListener('change', async () => {
                const targetPack = settings.promptPacks.find(item => item.id === pack.id);
                const target = targetPack?.entries.find(item => item.id === entry.id);
                if (target) target.enabled = entryToggle.checked;
                try { await persistPromptLibrary(); }
                catch (error) { setStatus('保存资料条目失败：' + error.message, false); }
            });
            const label = document.createElement('span');
            label.className = 'ubt-prompt-pack-entry-name';
            label.textContent = entry.name + ' · ' + entry.group + ' · P' + entry.priority;
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.textContent = '编辑';
            edit.addEventListener('click', () => {
                editingPromptEntry = { packId: pack.id, entryId: entry.id };
                selector.value = pack.id;
                document.getElementById('ubt-prompt-entry-name').value = entry.name;
                document.getElementById('ubt-prompt-entry-group').value = entry.group;
                document.getElementById('ubt-prompt-entry-priority').value = String(entry.priority);
                document.getElementById('ubt-prompt-entry-content').value = entry.content;
                document.getElementById('ubt-prompt-entry-save').textContent = '保存修改';
                document.getElementById('ubt-prompt-entry-name').focus();
            });
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '删除';
            remove.addEventListener('click', async () => {
                const targetPack = settings.promptPacks.find(item => item.id === pack.id);
                if (targetPack) targetPack.entries = targetPack.entries.filter(item => item.id !== entry.id);
                if (editingPromptEntry?.packId === pack.id && editingPromptEntry?.entryId === entry.id) resetPromptEntryEditor();
                try { await persistPromptLibrary(); setStatus('已删除资料条目：' + entry.name); }
                catch (error) { setStatus('删除资料条目失败：' + error.message, false); }
            });
            row.append(entryToggle, label, edit, remove);
            entries.append(row);
        }
        card.append(entries);
        container.append(card);
    }
    if (!packs.length) addText(container, 'p', '还没有创作资料包。可以先创建一个作品设定包，再逐条添加你的世界观、人物观和文风要求。', 'ubm-note');
    if (selector.options.length && !selector.value) selector.selectedIndex = 0;
}

function resetPromptEntryEditor() {
    editingPromptEntry = null;
    const name = document.getElementById('ubt-prompt-entry-name');
    const group = document.getElementById('ubt-prompt-entry-group');
    const priority = document.getElementById('ubt-prompt-entry-priority');
    const content = document.getElementById('ubt-prompt-entry-content');
    const button = document.getElementById('ubt-prompt-entry-save');
    if (name) name.value = '';
    if (group) group.value = '世界观';
    if (priority) priority.value = '180';
    if (content) content.value = '';
    if (button) button.textContent = '添加资料条目';
}

async function createCreatorPromptPack() {
    try {
        const name = document.getElementById('ubt-prompt-pack-name').value;
        const description = document.getElementById('ubt-prompt-pack-description').value;
        const nextPacks = normalizePromptPacks(settings.promptPacks ?? []);
        const pack = createPromptPack(name, nextPacks);
        pack.description = String(description ?? '').trim();
        nextPacks.push(pack);
        settings.promptPacks = normalizePromptPacks(nextPacks);
        await persistPromptLibrary();
        if (currentStableChatId()) {
            await saveCurrentChatPromptPackIds([...getCurrentChatPromptPackIds(), pack.id]);
            refreshPromptConfiguration();
        }
        document.getElementById('ubt-prompt-pack-name').value = '';
        document.getElementById('ubt-prompt-pack-description').value = '';
        setStatus('已创建创作资料包：' + pack.name);
    } catch (error) { setStatus('创建资料包失败：' + error.message, false); }
}

async function saveCreatorPromptEntry() {
    try {
        const packId = document.getElementById('ubt-prompt-entry-pack').value;
        const nextPacks = normalizePromptPacks(settings.promptPacks ?? []);
        const pack = nextPacks.find(item => item.id === packId);
        if (!pack) throw new Error('请先创建并选择一个资料包。');
        const input = {
            name: document.getElementById('ubt-prompt-entry-name').value,
            group: document.getElementById('ubt-prompt-entry-group').value,
            priority: Number(document.getElementById('ubt-prompt-entry-priority').value),
            content: document.getElementById('ubt-prompt-entry-content').value,
        };
        if (editingPromptEntry) {
            const oldPack = nextPacks.find(item => item.id === editingPromptEntry.packId);
            const entry = oldPack?.entries.find(item => item.id === editingPromptEntry.entryId);
            if (!entry) throw new Error('正在编辑的资料条目已不存在，请重新选择。');
            if (oldPack.id !== pack.id && pack.entries.some(item => item.id === entry.id)) throw new Error('目标资料包中已有相同条目 ID。');
            oldPack.entries = oldPack.entries.filter(item => item.id !== entry.id);
            const updated = addPromptPackEntry(pack, { ...input, id: entry.id, enabled: entry.enabled });
            pack.entries = updated.entries;
        } else {
            const updated = addPromptPackEntry(pack, input);
            pack.entries = updated.entries;
        }
        // Validate the complete candidate collection before replacing live settings.
        settings.promptPacks = normalizePromptPacks(nextPacks);
        resetPromptEntryEditor();
        await persistPromptLibrary();
        setStatus('创作资料条目已保存');
    } catch (error) { setStatus('保存资料条目失败：' + error.message, false); }
}

function exportCreatorPromptPacks() {
    try {
        const blob = new Blob([exportPromptPacks(settings.promptPacks)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'unbound-creator-prompt-packs.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        setStatus('创作资料包已导出');
    } catch (error) { setStatus('导出资料包失败：' + error.message, false); }
}

async function importCreatorPromptPacks(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
        if (file.size > 5_000_000) throw new Error('导入文件超过 5,000,000 字符上限。');
        const incoming = parsePromptPackImport(await file.text());
        settings.promptPacks = mergePromptPacks(settings.promptPacks, incoming);
        await persistPromptLibrary();
        setStatus('已导入 ' + incoming.length + ' 个创作资料包');
    } catch (error) { setStatus('导入资料包失败：' + error.message, false); }
    finally { event.target.value = ''; }
}

function renderPromptModules() {
    const container = document.getElementById('ubt-prompt-module-list');
    if (!container) return;
    container.replaceChildren();
    if (!promptOrchestrator) { addText(container, 'p', '提示词编排模块当前已停用。', 'ubm-note'); return; }
    const groups = new Map();
    for (const module of promptOrchestrator.list()) {
        let group = groups.get(module.group);
        if (!group) {
            const section = document.createElement('section');
            section.className = 'ubt-prompt-module-group';
            addText(section, 'h4', module.group);
            group = document.createElement('div');
            group.className = 'ubt-prompt-module-list';
            section.append(group);
            container.append(section);
            groups.set(module.group, group);
        }
        const row = document.createElement('label');
        row.className = 'ubt-prompt-module';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = module.enabled;
        checkbox.addEventListener('change', async () => {
            promptOrchestrator.setEnabled(module.id, checkbox.checked);
            settings.promptModuleStates = promptOrchestrator.getState();
            await saveSettings();
            renderPromptModules();
        });
        const copy = document.createElement('span');
        copy.className = 'ubt-prompt-module-copy';
        addText(copy, 'strong', module.name);
        addText(copy, 'small', module.description);
        const priority = document.createElement('span');
        priority.className = 'ubt-prompt-module-priority';
        priority.textContent = 'P' + module.priority;
        row.append(checkbox, copy, priority);
        group.append(row);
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
        enabled: settings.moduleStates?.['memory-engine'] !== false,
        start: async () => {
            await loadCurrentChat(true);
            bindEvents();
        },
        stop: async () => {
            unbindEvents();
            try {
                await memoryTransactionQueue(async () => {
                    if (activeDb && activeChatId) await queuePersist(true);
                });
            } catch (error) {
                bindEvents();
                throw error;
            }
            loadSerial += 1;
            activeHandle = null;
            activeChatId = null;
            activeDb = null;
            refreshPromptConfiguration();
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
            resourceCenterHandle = mountLibraryCenter(container, {
                context: ctx,
                getInstalledResources: () => settings.installedResources,
                onResourceInstalled: async entry => {
                    settings.installedResources = recordInstalledResource(settings.installedResources, entry);
                    await saveSettings();
                },
            });
        },
        stop: () => {
            resourceCenterHandle?.dispose?.();
            resourceCenterHandle = null;
            document.querySelector('#ubt-library-center')?.replaceChildren();
        },
        getStatus: () => document.querySelector('#ubt-library-center')?.childElementCount ? '运行中' : '未挂载',
    });
}

function renderOverviewModuleStates() {
    if (!moduleManager) return;
    const modules = new Map(moduleManager.list().map(module => [module.id, module]));
    for (const [id, elementId] of [
        ['memory-engine', 'ubt-overview-memory-state'],
        ['prompt-orchestrator', 'ubt-overview-prompt-state'],
        ['resource-center', 'ubt-overview-resource-state'],
    ]) {
        const element = document.getElementById(elementId);
        const module = modules.get(id);
        if (!element || !module) continue;
        const state = !module.enabled ? '已停用'
            : !module.started ? (module.status && module.status !== '等待会话' ? '启动失败' : '未启动')
                : (module.status || '运行中');
        element.textContent = state;
        element.dataset.state = !module.enabled ? 'disabled' : module.started ? 'running' : 'inactive';
    }
}

function renderApplicationModules() {
    const container = document.getElementById('ubt-app-module-list');
    if (!container || !moduleManager) return;
    container.replaceChildren();
    const modules = moduleManager.list();
    const groups = [
        { id: 'creation', title: '创作系统', description: '提示词编排与记忆基础设施', moduleIds: ['prompt-orchestrator', 'memory-engine'] },
        { id: 'resources', title: '资源管理', description: '正式资源、个人上传、本地预设、角色卡与世界书', moduleIds: ['resource-center'] },
    ];
    const rendered = new Set();

    function renderModuleRow(module, target) {
        const row = document.createElement('label');
        row.className = 'ubt-prompt-module';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = module.enabled;
        checkbox.addEventListener('change', async () => {
            checkbox.disabled = true;
            try {
                await moduleManager.setEnabled(module.id, checkbox.checked, { context: ctx });
                settings.moduleStates = Object.fromEntries(moduleManager.list().map(item => [item.id, item.enabled]));
                await saveSettings();
                renderApplicationModules();
                renderOverviewModuleStates();
                renderPromptModules();
                renderPromptLibrary();
                setStatus(module.name + (checkbox.checked ? '已启用' : '已停用'));
            } catch (error) {
                checkbox.checked = module.enabled;
                setStatus(module.name + '切换失败：' + error.message, false);
                checkbox.disabled = false;
            }
        });
        const copy = document.createElement('span');
        copy.className = 'ubt-prompt-module-copy';
        addText(copy, 'strong', module.name);
        addText(copy, 'small', module.description + ' · ' + module.status);
        row.append(checkbox, copy);
        target.append(row);
    }

    for (const group of groups) {
        const section = document.createElement('section');
        section.className = 'ubt-module-group';
        const heading = document.createElement('div');
        heading.className = 'ubt-module-group-heading';
        addText(heading, 'strong', group.title);
        addText(heading, 'small', group.description);
        section.append(heading);
        const groupModules = modules.filter(module => group.moduleIds.includes(module.id));
        for (const module of groupModules) {
            rendered.add(module.id);
            renderModuleRow(module, section);
        }
        container.append(section);
    }

    const ungrouped = modules.filter(module => !rendered.has(module.id));
    if (ungrouped.length) {
        const section = document.createElement('section');
        section.className = 'ubt-module-group';
        const heading = document.createElement('div');
        heading.className = 'ubt-module-group-heading';
        addText(heading, 'strong', '其他模块');
        section.append(heading);
        for (const module of ungrouped) renderModuleRow(module, section);
        container.append(section);
    }
    renderOverviewModuleStates();
}

function setTerminalView(view) {
    const available = ['overview', 'modules', 'resources', 'updates'];
    const target = available.includes(view) ? view : 'overview';
    for (const name of available) {
        const section = document.getElementById('ubt-terminal-view-' + name);
        if (section) section.hidden = name !== target;
    }
    for (const button of document.querySelectorAll('[data-terminal-view]')) {
        const active = button.dataset.terminalView === target;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    }
}

function mountPanel() {
    if (document.getElementById('ubm-extension-root')) return;
    const settingsHost = document.querySelector('#extensions_settings');
    if (!settingsHost) throw new Error('找不到酒馆扩展设置容器 #extensions_settings，无法挂载无界记忆管理页面');

    const root = document.createElement('div');
    root.id = 'ubm-extension-root';
    root.className = 'inline-drawer';
    root.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>无界终端（Beta）</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down"></div>
      </div>
      <div class="inline-drawer-content ubm-drawer-content">
        <div class="ubt-hero">
          <div class="ubt-brand-mark" aria-hidden="true">U</div>
          <div class="ubt-hero-copy">
            <div class="ubt-eyebrow">UNBOUND TERMINAL</div>
            <div class="ubt-hero-title">无界终端</div>
            <div class="ubt-hero-subtitle">统一管理 AI 创作模块、记忆、资源与插件</div>
          </div>
          <div class="ubt-version">BETA <span>0.5.0</span></div>
        </div>
        <nav class="ubt-terminal-nav" aria-label="无界终端导航">
          <button type="button" data-terminal-view="overview">总览</button>
          <button type="button" data-terminal-view="modules">模块管理</button>
          <button type="button" data-terminal-view="resources">资源管理</button>
          <button type="button" data-terminal-view="updates">插件更新</button>
        </nav>
        <section id="ubt-terminal-view-overview" class="ubt-terminal-view">
        <div class="ubt-module-grid" aria-label="功能模块">
          <div class="ubt-module-tile ubt-module-active">
            <div class="ubt-module-icon">◈</div><div class="ubt-module-name">记忆引擎</div>
            <div class="ubt-module-desc">会话记忆 · 检索 · 继承</div><span id="ubt-overview-memory-state" class="ubt-module-state">等待启动</span>
          </div>
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">✎</div><div class="ubt-module-name">AI 创作规则</div>
            <div class="ubt-module-desc">提示词编排 · 叙事规则 · 创作者资料库</div><span id="ubt-overview-prompt-state" class="ubt-module-state">等待启动</span>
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
            <div class="ubt-module-desc">正式资源 · 个人资源 · 插件脚本</div><span id="ubt-overview-resource-state" class="ubt-module-state">等待启动</span>
          </div>
        </div>
        </section>
        <section id="ubt-terminal-view-modules" class="ubt-terminal-view" hidden>
        <section class="ubt-prompt-manager"><div class="ubt-section-caption"><span>模块管理</span><span>MODULE MANAGEMENT</span></div><div id="ubt-app-module-list" class="ubt-prompt-module-list"></div><div class="ubt-section-caption"><span>AI 创作提示词模块</span><span>PROMPT MODULES</span></div><p class="ubm-note">模块由本地调度器组合注入当前生成请求，不会额外调用模型。可按需要启用或停用。</p><div id="ubt-prompt-module-list" class="ubt-prompt-module-list"></div>
        <section class="ubt-creator-library">
          <div class="ubt-section-caption"><span>创作资料库</span><span>CREATOR KNOWLEDGE PACKS</span></div>
          <p class="ubm-note">这里保存的是创作者自己的定义，不是 AI 对题材的默认理解。资料包是全局资料库，但每个会话单独选择要使用的资料包；不同作品可以有不同的世界观、社会结构、技术体系、人物观和文风，不会因为题材名称相同就自动混用。启用的条目会与通用创作规则一起注入当前生成请求，不增加模型调用。</p>
          <div class="ubt-prompt-pack-create">
            <input id="ubt-prompt-pack-name" placeholder="资料包名称，例如：我的赛博朋克世界" />
            <input id="ubt-prompt-pack-description" placeholder="资料包说明（可选）" />
            <button id="ubt-prompt-pack-create" type="button">创建资料包</button>
            <button id="ubt-prompt-pack-export" type="button">导出全部资料包</button>
            <label class="ubt-prompt-pack-import">导入资料包<input id="ubt-prompt-pack-import" type="file" accept="application/json,.json" /></label>
          </div>
          <div id="ubt-prompt-pack-list" class="ubt-prompt-pack-list"></div>
          <div class="ubt-prompt-entry-editor">
            <h4>资料条目编辑</h4>
            <select id="ubt-prompt-entry-pack" aria-label="选择资料包"></select>
            <input id="ubt-prompt-entry-name" placeholder="条目名称，例如：阶级与资源分配" />
            <input id="ubt-prompt-entry-group" value="世界观" placeholder="分类，例如：世界观、技术、人物、叙事、文风" />
            <input id="ubt-prompt-entry-priority" type="number" min="101" max="1000" value="180" aria-label="条目优先级" />
            <textarea id="ubt-prompt-entry-content" rows="7" placeholder="写下你对这个世界或创作方式的具体定义。这里的内容优先于 AI 对题材的通用印象。"></textarea>
            <div class="ubt-actions"><button id="ubt-prompt-entry-save" type="button">添加资料条目</button><button id="ubt-prompt-entry-cancel" type="button">清空编辑</button></div>
          </div>
          <p class="ubm-note">优先级越高，越先进入提示词预算。创作者资料条目默认高于内置通用规则；多个启用的资料包会共同注入；每个会话独立绑定资料包，避免不同作品的设定混杂。内容超出预算时不会自动截断成残缺设定。资料包保存在酒馆扩展设置中，也可以 JSON 导入导出。</p>
        </section></section>
        <div class="ubt-section-caption"><span>记忆管理</span><span>MEMORY WORKSPACE</span></div>
        <section id="ubm-panel">
          <div id="ubm-status" data-state="good"></div>

          <div id="ubm-overview"></div>
          <div class="ubm-actions">
            <button id="ubm-toggle-inject" type="button">切换自动注入</button>
            <button id="ubm-toggle-capture" type="button">切换自动记录</button>
            <button id="ubm-refresh" type="button">刷新</button>
          </div>
          <h4>记忆检索</h4><input id="ubm-search" placeholder="输入人物、事件、线索关键词" />
          <div id="ubm-records"></div>
          <h4>待核对事项</h4><div id="ubm-pending"></div>
          <h4>待恢复的记忆增量</h4><div id="ubm-orphans"></div>
          <h4>手动添加记忆</h4>
          <input id="ubm-proposition" placeholder="记忆内容（简洁、可核对）" />
          <div class="ubm-grid">
            <select id="ubm-type"><option value="event">事件</option><option value="entity">人物/实体</option><option value="relation">关系</option><option value="knowledge">人物认知</option><option value="item">物品</option><option value="clue">线索</option><option value="state">状态</option><option value="goal">目标</option></select>
            <select id="ubm-truth"><option value="confirmed">已确认</option><option value="disputed">有争议</option><option value="rumor">传闻</option><option value="hypothesis">推测</option><option value="plan">计划</option><option value="unknown">未知</option></select>
            <select id="ubm-visibility"><option value="reader_known">读者已知</option><option value="author_only">作者专用</option><option value="character_scoped">人物专属认知</option></select>
          </div>
          <input id="ubm-subject" placeholder="人物 ID（人物认知记录必填）" />
          <div class="ubm-actions"><button id="ubm-add" type="button">保存记忆</button><button id="ubm-branch" type="button">创建剧情分支</button><button id="ubm-rollback" type="button">回滚到序号</button></div>
          <div class="ubm-actions"><select id="ubm-branch-select" aria-label="当前剧情分支"></select><button id="ubm-switch-branch" type="button">切换分支</button></div>
          <div class="ubm-actions"><button id="ubm-export" type="button">导出本会话记忆</button><label class="ubm-file">导入记忆<input id="ubm-import" type="file" accept="application/json,.json" /></label><button id="ubm-snapshot" type="button">创建继承快照</button></div>
          <p class="ubm-note">记忆按会话独立保存。复制会话默认从复制时的快照继承，随后独立更新。人物认知与作者资料分开标记。聊天编辑、删除或切换旧 swipe 后，插件会暂时停止注入受影响楼层及其后续来源的记忆；你核对后再标记已解决。</p>
        </section>
        </section>
        <section id="ubt-terminal-view-resources" class="ubt-terminal-view" hidden><section id="ubt-library-center" class="ubt-library-center"></section></section>
        <section id="ubt-terminal-view-updates" class="ubt-terminal-view" hidden>          <section class="ubm-update-section" aria-label="插件更新">
            <div class="ubm-update-heading">插件版本</div>
            <div id="ubm-update-info" class="ubm-update-info" data-state="neutral" aria-live="polite">当前版本：0.5.0-beta。通过无界终端检查 GitHub 版本。</div>
            <div class="ubm-actions ubm-update-actions">
              <button id="ubm-check-updates" type="button">检查更新</button>
              <input id="ubm-update-token" type="password" autocomplete="off" placeholder="私有仓库更新令牌（仅当前页面内存）" aria-label="GitHub 私有仓库更新令牌" />
              <select id="ubm-update-scope" aria-label="插件安装范围"><option value="user">当前用户安装</option><option value="global">全局安装（需要管理员权限）</option></select>
              <button id="ubm-update-now" type="button" hidden>尝试酒馆自动更新</button>
              <button id="ubm-install-update" type="button" hidden>下载 ZIP 备用包</button>
            </div>
            <p class="ubm-note">私有仓库需填写对 unbound-memory 具有 Contents: Read-only 权限的 Fine-grained PAT；令牌仅保存在当前页面内存，不写入酒馆设置。自动更新前会核对插件来源和 main 分支；来源不符或非 Git 安装会停止自动更新。Git 拉取失败时可通过同一令牌下载 ZIP 备用包，再在临时目录解压、备份后覆盖插件源文件；若原目录有 .git 文件夹，必须保留。更新前请保留记忆数据库，切勿清除浏览器站点数据；服务器 Git 拉取不提供本扩展可控的自动回滚。</p>
          </section></section>
      </div>
    `;
    settingsHost.append(root);
    panel = root.querySelector('#ubm-panel');
    renderPromptModules();
    renderPromptLibrary();
    renderApplicationModules();
    setTerminalView('overview');
    for (const button of root.querySelectorAll('[data-terminal-view]')) button.addEventListener('click', () => setTerminalView(button.dataset.terminalView));
    root.querySelector('#ubm-refresh').addEventListener('click', async () => { await loadCurrentChat(true); renderRecords(); });
    root.querySelector('#ubm-check-updates').addEventListener('click', checkForUpdates);
    root.querySelector('#ubt-prompt-pack-create').addEventListener('click', createCreatorPromptPack);
    root.querySelector('#ubt-prompt-pack-export').addEventListener('click', exportCreatorPromptPacks);
    root.querySelector('#ubt-prompt-pack-import').addEventListener('change', importCreatorPromptPacks);
    root.querySelector('#ubt-prompt-entry-save').addEventListener('click', saveCreatorPromptEntry);
    root.querySelector('#ubt-prompt-entry-cancel').addEventListener('click', resetPromptEntryEditor);
    root.querySelector('#ubm-update-now').addEventListener('click', runExtensionUpdate);
    root.querySelector('#ubm-install-update').addEventListener('click', downloadUpdateZip);
    
    root.querySelector('#ubm-search').addEventListener('input', renderRecords);
    root.querySelector('#ubm-toggle-inject').addEventListener('click', async () => { settings.autoInject = !settings.autoInject; await saveSettings(); updatePanel(); });
    root.querySelector('#ubm-toggle-capture').addEventListener('click', async () => { settings.autoCapture = !settings.autoCapture; await saveSettings(); updatePanel(); });
    root.querySelector('#ubm-add').addEventListener('click', addManualRecord);
    root.querySelector('#ubm-branch').addEventListener('click', createManualBranch);
    root.querySelector('#ubm-rollback').addEventListener('click', rollbackManual);
    root.querySelector('#ubm-switch-branch').addEventListener('click', switchBranch);
    root.querySelector('#ubm-export').addEventListener('click', exportDatabase);
    root.querySelector('#ubm-import').addEventListener('change', importDatabase);
    root.querySelector('#ubm-snapshot').addEventListener('click', async () => {
        try {
            await enqueueMemoryTransaction(activeChatId, async () => {
                await queuePersist(true);
                setStatus('已创建可供复制会话继承的完整检查点');
            });
        } catch (error) { setStatus(error.message, false); }
    });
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
    const dirtyIndex = getEarliestDirtyMessageIndex(activeDb.pending);
    const isSourceValid = record =>
        isRecordSourceCurrent(record, getLiveContext()?.chat, activeChatId, activeDb)
        && filterRecordsAfterDirtyIndex([record], dirtyIndex).length > 0;
    const results = retrieve(activeDb, activeChatId, query, {
        audience: 'author',
        topK: 50,
        isSourceValid,
    });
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
        if (item.detail?.replayed) {
            addText(card, 'div',
                `自动重建：保留 ${item.detail.retainedRecordCount ?? 0} 条，隔离 ${item.detail.invalidatedRecordCount ?? 0} 条`,
                'ubm-meta');
        }
        const resolve = document.createElement('button');
        resolve.type = 'button';
        resolve.textContent = '核对并恢复未受影响记忆';
        resolve.addEventListener('click', async () => {
            resolve.disabled = true;
            try {
                await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
                    const currentItem = db.pending.find(candidate => candidate.pendingId === item.pendingId);
                    if (!currentItem || currentItem.status === 'resolved') return;
                    const remaining = db.pending.filter(candidate =>
                        candidate.pendingId !== currentItem.pendingId && candidate.status !== 'resolved');
                    const dirtyIndex = getEarliestDirtyMessageIndex(remaining);
                    const projection = await rebuildActiveMemoryProjection({ dirtyIndex });
                    currentItem.status = 'resolved';
                    currentItem.resolvedAt = isoNow();
                    currentItem.resolution = '用户确认来源变更；按当前消息哈希与操作依赖重新构建';
                    currentItem.detail = {
                        ...(currentItem.detail ?? {}),
                        reviewedReplay: true,
                        retainedRecordCount: projection.retainedRecordCount,
                        invalidatedRecordCount: projection.invalidatedRecordCount,
                    };
                    await queuePersist();
                    setStatus(`核对完成：恢复有效来源记忆 ${projection.retainedRecordCount} 条，仍隔离 ${projection.invalidatedRecordCount} 条`);
                    updatePanel();
                });
            } catch (error) {
                setStatus('记忆重建失败：' + error.message, false);
                resolve.disabled = false;
            }
        });
        card.append(resolve);
        container.append(card);
    }
}

async function editRecord(record) {
    try {
        const proposition = window.prompt('修正这条记忆（旧版本会保留在历史记录中）：', record.proposition);
        if (proposition === null || proposition.trim() === '' || proposition.trim() === record.proposition) return;
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            const current = db.records[record.recordId];
            if (!current || current.retracted) throw new Error('这条记忆已变化或不再存在，请刷新后重试');
            const data = {
                recordType: current.recordType,
                proposition: proposition.trim(),
                truthStatus: current.truthStatus,
                knowledgeStatus: current.knowledgeStatus,
                visibility: current.visibility,
                subjectId: current.subjectId,
                objectId: current.objectId,
                confidence: current.confidence,
                sourceRefs: current.sourceRefs ?? [],
                tags: current.tags ?? [],
                supersedes: current.recordId,
            };
            const result = applyOperationsAtomic(db, chatId, [{ op: 'supersede_record', data }]);
            if (!result[0]?.ok) throw new Error(result[0]?.error ?? '修正失败');
            await queuePersist();
            setStatus('已修正记忆；旧版本仍保留');
            updatePanel();
        });
    } catch (error) { setStatus(error.message, false); }
}

async function retractRecord(record) {
    try {
        if (!window.confirm(`确定撤销这条记忆？\n\n${record.proposition}\n\n原始记录不会被物理删除。`)) return;
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            const current = db.records[record.recordId];
            if (!current || current.retracted) throw new Error('这条记忆已变化或已经撤销');
            const result = applyOperationsAtomic(db, chatId, [{ op: 'retract_record', recordId: current.recordId }]);
            if (!result[0]?.ok) throw new Error(result[0]?.error ?? '撤销失败');
            await queuePersist();
            setStatus('已撤销该记忆；原始证据仍保留');
            updatePanel();
        });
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
        const applied = await enqueueMemoryTransaction(orphan.chatId, async (db, chatId) => {
            if (db.chatId !== orphan.chatId || db.chatId !== activeChatId) {
                throw new Error('暂存增量与当前会话不匹配');
            }
            const message = getLiveContext()?.chat?.[orphan.messageIndex];
            if (!message) throw new Error('暂存增量的来源消息已不存在');
            const currentSwipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
            if (orphan.swipeId != null && orphan.swipeId !== currentSwipeId) {
                throw new Error('来源消息已切换到其他 swipe；拒绝应用旧版本增量');
            }
            const currentHash = await sha256(message.mes ?? '');
            if (!orphan.contentHash || !currentHash || currentHash !== orphan.contentHash) {
                throw new Error('来源消息正文哈希无法确认或已经变化；拒绝自动应用过期增量');
            }
            const dependencies = await captureSourceDependencies(orphan.messageIndex, chatId);
            if (activeDb !== db || activeChatId !== chatId) {
                throw new Error('恢复期间当前会话已切换；暂存增量仍保留');
            }
            const ref = sourceRef(orphan.messageIndex, orphan.swipeId, orphan.contentHash);
            const ops = attachSourceRefs(orphan.parseableOps ?? [], ref).map((operation, index) => ({
                ...operation,
                opId: operation?.opId ?? `orphan:${key}:${index}`,
            }));
            const results = ops.length ? applyOperationsAtomic(db, chatId, ops, {
                source: {
                    chatId,
                    messageIndex: orphan.messageIndex,
                    swipeId: orphan.swipeId,
                    contentHash: orphan.contentHash,
                    dependencies,
                    generationType: 'orphan-recovery',
                },
            }) : [];
            const failures = results.filter(result => !result.ok);
            for (const block of (orphan.blocks ?? []).filter(item => !item.ok)) {
                db.pending.push({
                    pendingId: randomId('pending'),
                    reason: `暂存增量解析失败：${block.error}`,
                    raw: block.raw,
                    messageIndex: orphan.messageIndex,
                    swipeId: orphan.swipeId,
                    createdAt: isoNow(),
                    status: 'needs_review',
                });
            }
            if (failures.length) db.pending.push({
                pendingId: randomId('pending'),
                reason: '暂存增量应用失败',
                detail: failures,
                messageIndex: orphan.messageIndex,
                swipeId: orphan.swipeId,
                createdAt: isoNow(),
                status: 'needs_review',
            });
            await queuePersist();
            setStatus(`已恢复 ${results.length - failures.length} 条记忆增量`);
            updatePanel();
            return true;
        });
        if (!applied) return;

        const store = getGlobalStore();
        await store.deleteJson({ namespace: STORE_NS, key });
        const chatKey = (await sha256(orphan.chatId))?.slice(0, 24) ?? 'unknown';
        const indexKey = `orphan-index-${chatKey}`;
        const index = await store.getJson({ namespace: STORE_NS, key: indexKey }).catch(() => []);
        await store.setJson({
            namespace: STORE_NS,
            key: indexKey,
            value: (Array.isArray(index) ? index : []).filter(item => item !== key),
        });
        updatePanel();
    } catch (error) {
        setStatus(`恢复失败：${error.message}`, false);
    }
}

async function addManualRecord() {
    try {
        const proposition = panel.querySelector('#ubm-proposition').value.trim();
        if (!proposition) throw new Error('记忆内容不能为空');
        const recordType = panel.querySelector('#ubm-type').value;
        const visibility = panel.querySelector('#ubm-visibility').value;
        const subjectId = panel.querySelector('#ubm-subject').value.trim();
        if (visibility === 'character_scoped' && !subjectId) throw new Error('人物专属认知必须填写人物 ID');
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            const result = applyOperationsAtomic(db, chatId, [{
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
        });
    } catch (error) { setStatus(error.message, false); }
}

async function createManualBranch() {
    try {
        const label = window.prompt('给新剧情分支起个名字：', '剧情分支');
        if (!label) return;
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            forkBranch(db, chatId, randomId('branch'), label);
            await queuePersist();
            setStatus(`已创建分支：${label}`);
            updatePanel();
        });
    } catch (error) { setStatus(error.message, false); }
}

async function rollbackManual() {
    try {
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            const raw = window.prompt(`输入要回滚到的记忆序号（0–${db.sequence}）：`, String(db.sequence));
            if (raw === null) return;
            const sequence = Number(raw);
            rollbackTo(db, chatId, sequence, `回滚到序号 ${sequence}`);
            await queuePersist();
            setStatus('已创建回滚分支，旧记录仍保留');
            updatePanel();
        });
    } catch (error) { setStatus(error.message, false); }
}

async function switchBranch() {
    try {
        const branchId = panel.querySelector('#ubm-branch-select')?.value;
        await enqueueMemoryTransaction(activeChatId, async (db, chatId) => {
            if (!branchId || !db.branches[branchId]) throw new Error('目标分支不存在');
            db.activeBranchId = branchId;
            rebuildStateIndex(db, chatId, branchId);
            await queuePersist();
            setStatus(`已切换到分支：${db.branches[branchId].label ?? branchId}`);
            updatePanel();
        });
    } catch (error) { setStatus(error.message, false); }
}

function downloadJson(filename, value) {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function exportDatabase() {
    const targetChatId = activeChatId;
    if (!activeDb || !targetChatId) return setStatus('当前没有活动会话', false);
    try {
        await memoryTransactionQueue(async () => {
            if (!activeDb || activeChatId !== targetChatId || activeDb.chatId !== targetChatId) {
                throw new Error('导出期间当前聊天已切换，已取消操作。');
            }
            const safeChatId = targetChatId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
            downloadJson(`unbound-memory-${safeChatId}.json`, clone(activeDb));
        });
        setStatus('已导出当前会话记忆');
    } catch (error) {
        setStatus('导出失败：' + error.message, false);
    }
}

async function importDatabase(event) {
    const file = event.target.files?.[0];
    const targetChatId = activeChatId;
    if (!file || !targetChatId) return;
    try {
        if (file.size > 20 * 1024 * 1024) throw new Error('记忆备份文件超过 20 MB 上限。');
        const imported = JSON.parse(await file.text());
        const importedId = imported?.chatId;
        await enqueueMemoryTransaction(targetChatId, async (currentDb, chatId) => {
            if (activeChatId !== targetChatId || chatId !== targetChatId) throw new Error('导入期间当前聊天已切换，已取消操作。');
            // An imported database has a different snapshot lineage. Force a new
            // base checkpoint so it never points at the destination's old chain.
            await replaceDatabaseWithImport(currentDb, imported, chatId, () => queuePersist(true));
        }, { throwOnChatMismatch: true });
        setStatus(`已导入并保存 ${importedId === targetChatId ? '备份' : '会话继承'}；原记忆已由新检查点替代`);
        updatePanel();
    } catch (error) { setStatus(`导入失败，原记忆已保留：${error.message}`, false); }
    finally { event.target.value = ''; }
}

function unbindEvents() {
    if (eventSource) for (const [eventName, handler] of listeners) eventSource.removeListener?.(eventName, handler);
    listeners = [];
}

function bindEvents() {
    bindEvent('CHAT_CHANGED', async () => {
        try {
            await memoryTransactionQueue(async () => {
                await loadCurrentChat(true);
                lastStatus = '已切换并加载当前会话记忆';
                updatePanel();
            });
        } catch (error) { setStatus(error.message, false); }
    });
    bindEvent('CHAT_CREATED', async () => {
        try {
            await memoryTransactionQueue(async () => {
                await loadCurrentChat(true);
                updatePanel();
            });
        } catch (error) { setStatus(error.message, false); }
    });
    bindEvent('MESSAGE_SENT', async (messageIndex) => {
        try { await onUserMessage(messageIndex); }
        catch (error) { setStatus(`用户场记保存失败：${error.message}`, false); }
    });
    bindEvent('MESSAGE_RECEIVED', async (messageIndex, generationType) => {
        try { await onAssistantMessage(messageIndex, generationType); }
        catch (error) { setStatus(`AI 回复记忆处理失败：${error.message}`, false); }
    });
    bindEvent('MESSAGE_EDITED', (...args) => onSourceChanged('MESSAGE_EDITED', ...args));
    bindEvent('MESSAGE_UPDATED', (...args) => onSourceChanged('MESSAGE_UPDATED', ...args));
    bindEvent('MESSAGE_DELETED', (...args) => onSourceChanged('MESSAGE_DELETED', ...args));
    bindEvent('MESSAGE_SWIPED', (...args) => onSourceChanged('MESSAGE_SWIPED', ...args));
    bindEvent('MESSAGE_SWIPE_DELETED', (...args) => onSourceChanged('MESSAGE_SWIPE_DELETED', ...args));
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
    mountPanel();
    const startupResults = await moduleManager.startAll({ context: ctx });
    const startupFailures = startupResults.filter(result => result.ok === false);
    if (startupFailures.length) {
        lastStatus = '部分模块启动失败：' + startupFailures.map(result => result.id).join('、');
    } else {
        lastStatus = '无界终端模块已完成启动检查';
    }
    renderApplicationModules();
    renderOverviewModuleStates();
    renderPromptModules();
    if (moduleManager.isEnabled('memory-engine') && moduleManager.isStarted('memory-engine') && !startupFailures.length) {
        lastStatus = '无界终端已启动；记忆模块已就绪';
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
    indexedStore.close();
    updateAdapter = null;
    activeHandle = null;
    activeChatId = null;
    activeDb = null;
}

// SillyTavern 1.19.1 loads extension entrypoints as ES modules; bootstrap on import.
void activate().catch(error => console.error('[Unbound Memory] bootstrap failed', error));
window.addEventListener('pagehide', () => { void deactivate(); }, { once: true });
