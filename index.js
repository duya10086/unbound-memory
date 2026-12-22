import { createDatabase, appendTurn, applyOperations, forkBranch, forkSession, rollbackTo, retrieve, getStats, getLiveState, getLiveStateView, getBranchVisibleRecords, getBranchVisiblePendingView, addPendingItem, updatePendingItem, removePendingItem, rebuildStateIndex, validateDatabaseForImport, getPersistenceRevisions, switchActiveBranch, cloneDatabaseForPersistence } from './memory-core.js';
import { buildMemoryInjection, parseMemoryBlocks, stripMemoryBlocksFromPrompt } from './protocol.js';
import { assertSnapshotStorageIdentity, makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from './snapshot-chain.js';
import { mountLibraryCenter } from './modules/library-center.js';
import { searchChatMessages } from './modules/history-search.js';
import { assertChatScope } from './core/session-guard.js';
import { collectInvalidatedRecordIds, hasSourceInvalidations, isSourceInvalidation, matchesCurrentMessageSnapshot, matchesCurrentSource, withoutInvalidatedRecords } from './modules/source-invalidation.js';
import { buildProjectionContextRecords, createProjectionContextIndex, getCachedProjectionProvenanceIndex } from './modules/projection-context.js';
import { createOrphanKey, getFailedOrphanOperations, prepareOrphanOperations } from './modules/orphan-recovery.js';
import { createCoalescedSaveQueue } from './core/save-coordinator.js';
import { commitSnapshotWithRecovery, createPendingSnapshotCommit, needsSnapshotReconstruction, recoverPendingSnapshotCommit, resolvePendingSnapshotCommit } from './core/snapshot-commit.js';
import { createModuleManager } from './core/module-manager.js';
import { createAsyncTaskTracker, createLifecycleGuard } from './core/lifecycle.js';

const EXT_ID = 'unbound-memory';
const STORE_NS = 'unbound-memory';
const DB_KEY = 'database';
const PENDING_COMMIT_KEY = 'pending-snapshot-commit';
const CURRENT_VERSION = '0.4.0-beta';
const UPDATE_REPOSITORY = 'https://github.com/duya10086/unbound-memory';
const UPDATE_MANIFEST_API = 'https://api.github.com/repos/duya10086/unbound-memory/contents/manifest.json?ref=main';
const UPDATE_ARCHIVE_URL = 'https://github.com/duya10086/unbound-memory/archive/refs/heads/main.zip';
let updateAvailable = false;
let updatePackageUrl = '';
const DEFAULT_SETTINGS = {
    enabled: true,
    autoInject: true,
    autoCapture: true,
    topK: 12,
    maxInjectionChars: 6500,
    modules: {
        'memory-engine': true,
        'resource-center': true,
    },
};

let host;
let ctx;
let eventSource;
let eventTypes;
let activeHandle;
let activeChatId;
let activeDb;
let settings = { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } };
let panel;
let listeners = [];
let loadSerial = 0;
const lifecycle = createLifecycleGuard();
const eventTasks = createAsyncTaskTracker();
const isCurrentLifecycle = token => lifecycle.isCurrent(token);
const snapshotStateByChat = new Map();
const sourceInvalidationCache = new WeakMap();
const sourceMarkerViewCache = new WeakMap();
const branchProjectionRecordsCache = new WeakMap();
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
    if (!idbPromise) {
        idbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(IDB_NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        }).catch(error => {
            // A transient open failure must not poison the adapter for the
            // lifetime of the page; the next storage operation may retry.
            idbPromise = null;
            throw error;
        });
    }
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
async function idbSetMany(entries) {
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        // The snapshot + WAL marker is the durability boundary for delta saves.
        // Request strict commit durability where supported; older engines fall
        // back to their normal readwrite transaction behavior.
        let tx;
        try {
            tx = db.transaction(IDB_STORE, 'readwrite', { durability: 'strict' });
        } catch {
            tx = db.transaction(IDB_STORE, 'readwrite');
        }
        const store = tx.objectStore(IDB_STORE);
        for (const [key, value] of entries) store.put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB batch write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB batch write aborted'));
    });
}
async function idbDelete(key) {
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete transaction aborted'));
    });
}
async function idbDeletePendingCommit(chatId, expectedSnapshotId) {
    const key = `${STORE_NS}:${chatId}:${PENDING_COMMIT_KEY}`;
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        let deleted = false;
        const request = store.get(key);
        request.onsuccess = () => {
            if (request.result?.snapshotId === expectedSnapshotId) {
                store.delete(key);
                deleted = true;
            }
        };
        tx.oncomplete = () => resolve(deleted);
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB pending marker cleanup failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB pending marker cleanup aborted'));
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
        searchMessages: async ({ query, limit = 5, filters = {} } = {}) =>
            searchChatMessages(globalThis.SillyTavern?.getContext?.()?.chat ?? ctx?.chat, query, { limit, filters }),
        metadata: {
            get: async () => {
                assertChatScope(currentStableChatId, chatId);
                return ctx.chatMetadata ?? {};
            },
            setExtension: async ({ namespace, value }) => {
                // A queued save may outlive the chat that created this handle.
                // Never write its snapshot pointer into whichever chat is active later.
                assertChatScope(currentStableChatId, chatId);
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
    if (saved && typeof saved === 'object') {
        settings = {
            ...DEFAULT_SETTINGS,
            ...saved,
            modules: { ...DEFAULT_SETTINGS.modules, ...(saved.modules ?? {}) },
        };
    }
}

async function saveSettings() {
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[EXT_ID] = {
            ...settings,
            modules: { ...settings.modules },
        };
        ctx.saveSettingsDebounced?.();
    }
}

function metadataLineage(meta) {
    return meta?.extensions?.[EXT_ID] ?? null;
}

function pendingCommitStorageKey(chatId) {
    return `${STORE_NS}:${chatId}:${PENDING_COMMIT_KEY}`;
}

async function readPendingSnapshotCommit(chatId) {
    return idbGet(pendingCommitStorageKey(chatId));
}

async function writeSnapshotAndPendingCommit(chatId, snapshot, marker) {
    await idbSetMany([
        [`${STORE_NS}:${snapshot.snapshotId}`, snapshot],
        [pendingCommitStorageKey(chatId), marker],
    ]);
}

async function clearPendingSnapshotCommit(chatId, snapshotId) {
    return idbDeletePendingCommit(chatId, snapshotId);
}

async function snapshotIsAncestor(ancestorSnapshotId, descendantSnapshotId) {
    let cursor = descendantSnapshotId;
    let hops = 0;
    while (cursor) {
        if (cursor === ancestorSnapshotId) return true;
        if (++hops > SNAPSHOT_CHECKPOINT_INTERVAL + 5) {
            throw new Error('快照祖先校验超过安全深度');
        }
        const node = await readGlobalSnapshot(cursor);
        if (!node) return false;
        assertSnapshotStorageIdentity(node, cursor);
        if (node.kind === 'base') return false;
        if (node.kind !== 'delta' || !node.parentSnapshotId) {
            throw new Error('快照祖先链格式错误');
        }
        cursor = node.parentSnapshotId;
    }
    return false;
}

async function reconcilePendingSnapshotCommit(handle, chatId, initialMeta = null) {
    const meta = initialMeta ?? await handle.metadata.get();
    const lineage = metadataLineage(meta);
    const marker = await readPendingSnapshotCommit(chatId);
    if (!marker) return { lineage, database: null, action: 'none' };
    return recoverPendingSnapshotCommit({
        marker,
        lineage,
        chatId,
        readSnapshot: readGlobalSnapshot,
        reconstructSnapshot: reconstructGlobalSnapshot,
        commitMetadata: value => handle.metadata.setExtension({ namespace: EXT_ID, value }),
        clearMarker: snapshotId => clearPendingSnapshotCommit(chatId, snapshotId),
        isAncestor: snapshotIsAncestor,
    });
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

async function readGlobalSnapshotChain(snapshotId) {
    if (typeof snapshotId !== 'string' || !snapshotId) throw new Error('快照链起点 ID 无效');
    const db = await openMemoryDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const chain = [];
        const seen = new Set();
        let cursor = snapshotId;
        let failure = null;
        const abortWith = error => {
            failure = error;
            try { tx.abort(); } catch { reject(error); }
        };
        const readNext = () => {
            if (!cursor || seen.has(cursor) || chain.length >= SNAPSHOT_CHECKPOINT_INTERVAL + 5) {
                abortWith(new Error('记忆继承快照链过长、循环或缺少检查点'));
                return;
            }
            const currentId = cursor;
            seen.add(currentId);
            const request = store.get(`${STORE_NS}:${currentId}`);
            request.onsuccess = () => {
                const node = request.result;
                if (!node) {
                    abortWith(new Error(`继承快照不存在：${currentId}`));
                    return;
                }
                try { assertSnapshotStorageIdentity(node, currentId); }
                catch (error) { abortWith(error); return; }
                chain.push(node);
                if (node.kind === 'base') {
                    cursor = null;
                    return;
                }
                if (node.kind !== 'delta' || !node.parentSnapshotId) {
                    abortWith(new Error('继承快照链格式错误'));
                    return;
                }
                cursor = node.parentSnapshotId;
                // Queue the parent read inside the current IDB request callback
                // so the whole chain remains within one readonly transaction.
                readNext();
            };
            request.onerror = () => {
                abortWith(request.error ?? new Error('读取继承快照失败'));
            };
        };
        tx.oncomplete = () => {
            if (!chain.length || chain.at(-1)?.kind !== 'base') {
                reject(failure ?? new Error('继承快照链没有基础检查点'));
                return;
            }
            resolve(chain);
        };
        tx.onerror = () => reject(failure ?? tx.error ?? new Error('读取继承快照事务失败'));
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('读取继承快照事务已中止'));
        readNext();
    });
}

async function reconstructGlobalSnapshot(snapshotId) {
    const chain = await readGlobalSnapshotChain(snapshotId);
    return replaySnapshotChain(chain);
}

async function loadCurrentChat(force = false, expectedGeneration = lifecycle.capture()) {
    const serial = ++loadSerial;
    if (!isCurrentLifecycle(expectedGeneration)) return null;
    const handle = getLegacyHandle();
    if (!handle) {
        activeHandle = null;
        activeChatId = null;
        activeDb = null;
        updatePanel();
        return null;
    }
    const chatId = await handle.stableId();
    if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
    if (!force && activeChatId === chatId && activeDb) return activeDb;

    activeHandle = handle;
    activeChatId = chatId;
    activeDb = null;
    updatePanel();

    const [meta, stored] = await Promise.all([
        handle.metadata.get(),
        handle.store.getJson({ namespace: STORE_NS, key: DB_KEY }).catch(() => null),
    ]);
    if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;

    let lineage = metadataLineage(meta);
    let db = stored;
    let inheritedCopy = false;

    // A copied chat may be created while its source has a durable WAL marker but
    // has not yet published the matching chat metadata pointer.
    if (lineage?.ownerChatId && lineage.ownerChatId !== chatId) {
        let sourceSnapshotId = lineage.snapshotId;
        const sourceMarker = await readPendingSnapshotCommit(lineage.ownerChatId);
        if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
        if (sourceMarker) {
            const sourceDecision = resolvePendingSnapshotCommit(sourceMarker, lineage, lineage.ownerChatId);
            if (sourceDecision.action === 'promote' || sourceDecision.action === 'clear') {
                const candidate = await reconstructGlobalSnapshot(sourceMarker.snapshotId);
                if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
                if (candidate.chatId !== lineage.ownerChatId || candidate.sequence !== sourceMarker.sequence) {
                    throw new Error('复制来源的待提交快照校验失败；已阻止继承不完整数据。');
                }
                sourceSnapshotId = sourceMarker.snapshotId;
            }
        }
        const sourceDb = await reconstructGlobalSnapshot(sourceSnapshotId);
        if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
        if (sourceDb.chatId !== lineage.ownerChatId) {
            throw new Error('复制会话继承快照的来源 ID 不匹配；已阻止创建空记忆库。');
        }
        db = forkSession(sourceDb, lineage.ownerChatId, chatId);
        db.parentSession.snapshotId = sourceSnapshotId;
        db.parentSession.snapshotLabel = '复制会话自动继承';
        inheritedCopy = true;
        lastStatus = '已从复制来源继承完整记忆，并建立独立副本';
    } else {
        const recovery = await reconcilePendingSnapshotCommit(handle, chatId, meta);
        lineage = recovery.lineage;
        if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
        const materializationNeeded = lineage?.snapshotId
            ? needsSnapshotReconstruction(lineage, db, chatId)
            : false;
        if (recovery.database) {
            db = recovery.database;
            if (materializationNeeded) {
                await handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db });
                if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
                lineage = { ...lineage, materializedSnapshotId: lineage.snapshotId };
                await handle.metadata.setExtension({ namespace: EXT_ID, value: lineage });
                if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
            }
        } else if (lineage?.snapshotId && materializationNeeded) {
            const restored = await reconstructGlobalSnapshot(lineage.snapshotId);
            if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
            if (restored.chatId !== chatId) throw new Error('当前会话的记忆快照归属不匹配，已拒绝加载。');
            db = restored;
            await handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db });
            if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
            lineage = { ...lineage, materializedSnapshotId: lineage.snapshotId };
            await handle.metadata.setExtension({ namespace: EXT_ID, value: lineage });
            if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
        } else if (db && db.chatId !== chatId) {
            throw new Error('本地记忆库会话 ID 不匹配，已拒绝加载，防止串会话。');
        }
    }

    if (lineage?.ownerChatId === chatId && lineage.snapshotId) {
        snapshotStateByChat.set(chatId, {
            snapshotId: lineage.snapshotId,
            sequence: lineage.snapshotSequence ?? 0,
            depth: lineage.snapshotDepth ?? 0,
            materializedSnapshotId: Object.hasOwn(lineage, 'materializedSnapshotId')
                ? lineage.materializedSnapshotId
                : lineage.snapshotId,
            ...getPersistenceRevisions(db),
        });
    } else {
        snapshotStateByChat.delete(chatId);
    }
    if (!db) db = createDatabase(chatId);
    if (db.chatId !== chatId) throw new Error('记忆库隔离校验失败');
    rebuildStateIndex(db, chatId, db.activeBranchId);
    if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;

    activeHandle = handle;
    activeChatId = chatId;
    activeDb = db;
    updatePanel();
    if (inheritedCopy) await queuePersist(true); // child gets its own base checkpoint
    if (serial !== loadSerial || !isCurrentLifecycle(expectedGeneration)) return null;
    return db;
}

async function persistDatabase(handle, chatId, db, commitInfo, sourceIndex = null) {
    if (!handle || !chatId || db?.chatId !== chatId) throw new Error('记忆保存被隔离校验拒绝');
    const { snapshotId, parentSnapshotId, parentSequence, forceBase } = commitInfo;
    const materialize = forceBase || !parentSnapshotId;
    const branchRevision = sourceIndex?.branchRevision ?? 0;
    const pendingRevision = sourceIndex?.pendingRevision ?? 0;
    const includeBranches = branchRevision !== (commitInfo.parentBranchRevision ?? 0);
    const includePending = pendingRevision !== (commitInfo.parentPendingRevision ?? 0);
    const snapshot = materialize
        ? makeBaseSnapshot(db, snapshotId, isoNow(), { databaseIsDetached: true })
        : makeDeltaSnapshot(db, {
            snapshotId, parentSnapshotId, parentSequence,
            parentDepth: commitInfo.parentDepth ?? 0,
            createdAt: isoNow(),
            snapshotDataIsDetached: true,
            includeBranches,
            includePending,
        }, sourceIndex);
    const materializedSnapshotId = materialize
        ? snapshotId
        : (commitInfo.materializedSnapshotId ?? null);
    const marker = createPendingSnapshotCommit({
        chatId,
        snapshot,
        expectedParentSnapshotId: commitInfo.expectedParentSnapshotId ?? null,
        expectedParentSequence: parentSequence ?? 0,
        materializedSnapshotId,
        schemaVersion: db.schemaVersion,
        parentSession: db.parentSession ?? null,
        branchRevision,
        pendingRevision,
    });

    await commitSnapshotWithRecovery({
        snapshot,
        marker,
        materialize,
        writeMaterialized: value => handle.store.setJson({ namespace: STORE_NS, key: DB_KEY, value: db }),
        writeSnapshotAndMarker: value => writeSnapshotAndPendingCommit(chatId, value, marker),
        commitMetadata: value => handle.metadata.setExtension({ namespace: EXT_ID, value }),
        clearMarker: snapshotId => clearPendingSnapshotCommit(chatId, snapshotId),
        fallbackMaterializeOnFailure: true,
    });
    return {
        snapshotId,
        sequence: db.sequence,
        depth: snapshot.depth ?? 0,
        materializedSnapshotId,
        branchRevision,
        pendingRevision,
    };
}

const saveCoordinator = createCoalescedSaveQueue({
    cloneSnapshot: cloneDatabaseForPersistence,
    getRevisionInfo: getPersistenceRevisions,
    persistSnapshot: async ({ handle, chatId, snapshot, sourceIndex, forceBase }) => {
        const recovery = await reconcilePendingSnapshotCommit(handle, chatId);
        const lineage = recovery.lineage;
        if (lineage?.ownerChatId === chatId && lineage.snapshotId) {
            snapshotStateByChat.set(chatId, {
                snapshotId: lineage.snapshotId,
                sequence: lineage.snapshotSequence ?? 0,
                depth: lineage.snapshotDepth ?? 0,
                materializedSnapshotId: Object.hasOwn(lineage, 'materializedSnapshotId')
                    ? lineage.materializedSnapshotId
                    : lineage.snapshotId,
                branchRevision: lineage.branchRevision ?? snapshotStateByChat.get(chatId)?.branchRevision ?? 0,
                pendingRevision: lineage.pendingRevision ?? snapshotStateByChat.get(chatId)?.pendingRevision ?? 0,
            });
        }
        const parent = snapshotStateByChat.get(chatId) ?? {
            snapshotId: null, sequence: 0, depth: 0, materializedSnapshotId: null,
            branchRevision: 0, pendingRevision: 0,
        };
        const checkpointDue = (parent.depth ?? 0) >= SNAPSHOT_CHECKPOINT_INTERVAL - 1
            || snapshot.sequence - (parent.sequence ?? 0) >= SNAPSHOT_CHECKPOINT_INTERVAL;
        const snapshotId = randomId('snap');
        const isBase = forceBase || checkpointDue || !parent.snapshotId;
        const result = await persistDatabase(handle, chatId, snapshot, {
            snapshotId,
            parentSnapshotId: isBase ? null : parent.snapshotId,
            expectedParentSnapshotId: parent.snapshotId,
            parentSequence: parent.sequence ?? 0,
            parentDepth: parent.depth ?? 0,
            materializedSnapshotId: parent.materializedSnapshotId,
            parentBranchRevision: parent.branchRevision ?? 0,
            parentPendingRevision: parent.pendingRevision ?? 0,
            forceBase: isBase,
        }, sourceIndex);
        snapshotStateByChat.set(chatId, result);
        if (activeChatId === chatId && activeHandle === handle) {
            lastStatus = lastStatus || '记忆已保存';
        }
        return result;
    },
});

function queuePersist(forceBase = false) {
    if (!activeHandle || !activeChatId || !activeDb) return Promise.resolve();
    return saveCoordinator.enqueue({
        handle: activeHandle,
        chatId: activeChatId,
        db: activeDb,
        forceBase,
    });
}

function addPending(reason, messageIndex = null, swipeId = null, detail = null, metadata = {}) {
    if (!activeDb || !activeChatId) return;
    addPendingItem(activeDb, {
        pendingId: randomId('pending'),
        reason,
        messageIndex,
        swipeId,
        detail,
        branchId: activeDb.activeBranchId,
        createdAt: isoNow(),
        status: 'needs_review',
        ...metadata,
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
    if (!lifecycle.active || !settings.enabled || !settings.autoCapture) return;
    const generation = lifecycle.capture();
    // The first user message may arrive before the initial database load has
    // populated activeChatId. Capture the host's stable chat identity directly;
    // never let a delayed load attach an earlier chat message to a new session.
    const chatIdAtStart = currentStableChatId();
    const message = ctx.chat?.[messageIndex];
    if (!chatIdAtStart || !message) return;
    const originalText = String(message.mes ?? '');
    const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const hash = await sha256(originalText);
    if (!isCurrentLifecycle(generation)) return;
    const db = await loadCurrentChat(false, generation);
    if (!isCurrentLifecycle(generation)) return;
    const currentMessage = ctx.chat?.[messageIndex];
    const currentSwipeId = Number.isInteger(currentMessage?.swipe_id) ? currentMessage.swipe_id : 0;
    if (!db || activeDb !== db || activeChatId !== chatIdAtStart
        || currentStableChatId() !== chatIdAtStart
        || !matchesCurrentMessageSnapshot({
            expectedChatId: chatIdAtStart,
            actualChatId: activeChatId,
            expectedMessage: message,
            actualMessage: currentMessage,
            expectedSwipeId: swipeId,
            actualSwipeId: currentSwipeId,
            expectedCleanText: originalText,
            actualCleanText: currentMessage ? String(currentMessage.mes ?? '') : null,
        })) return;

    appendTurn(db, chatIdAtStart, {
        role: 'user', messageIndex, swipeId: null, contentHash: hash,
        content: '', source: 'chat_message_reference',
    });
    await queuePersist();
    if (!isCurrentLifecycle(generation) || activeChatId !== chatIdAtStart) return;
    lastStatus = '已记录用户消息场记';
    setStatus(lastStatus);
    updateOverview();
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
    if (!parsed || (!parsed.blocks?.length && !parsed.ops?.length)) return;
    try {
        const handle = host?.api?.chat?.current?.handle?.();
        const chatId = chatIdOverride ?? (handle ? await handle.stableId() : 'unknown-chat');
        const store = getGlobalStore();
        if (!store) return;
        const chatKey = (await sha256(chatId))?.slice(0, 24) ?? 'unknown';
        const payloadHash = await sha256(JSON.stringify({
            ops: parsed.ops,
            blocks: (parsed.blocks ?? []).map(block => ({ ok: block.ok, error: block.error, raw: block.raw })),
        })) ?? crypto.randomUUID();
        const key = createOrphanKey({
            chatKey,
            messageIndex: Number.isInteger(messageIndex) && messageIndex >= 0 ? messageIndex : 0,
            swipeId: Number.isInteger(swipeId) && swipeId >= 0 ? swipeId : 0,
            payloadHash,
        });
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
    if (!lifecycle.active) return;
    const lifecycleToken = lifecycle.capture();
    // Capture the host's stable identity even when the first response arrives
    // before loadCurrentChat() has populated activeChatId.
    const chatIdAtStart = currentStableChatId();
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

    if (!isCurrentLifecycle(lifecycleToken) || !settings.enabled) return;
    // With capture disabled and no machine-memory block, this response has no
    // memory-side effect. Avoid loading/cloning/saving the database needlessly.
    if (!settings.autoCapture && parsed.blocks.length === 0) return;
    let db;
    try {
        db = await loadCurrentChat(false, lifecycleToken);
        if (!isCurrentLifecycle(lifecycleToken)) return;
        const currentMessage = ctx.chat?.[messageIndex];
        const currentSwipeId = Number.isInteger(currentMessage?.swipe_id) ? currentMessage.swipe_id : 0;
        const currentCleanText = currentMessage
            ? parseMemoryBlocks(String(currentMessage.mes ?? '')).clean
            : null;
        if (!matchesCurrentMessageSnapshot({
            expectedChatId: chatIdAtStart,
            actualChatId: activeChatId,
            expectedMessage: message,
            actualMessage: currentMessage,
            expectedSwipeId: swipeId,
            actualSwipeId: currentSwipeId,
            expectedCleanText: parsed.clean,
            actualCleanText: currentCleanText,
        })) {
            await saveOrphanedMemoryBlock(
                messageIndex, swipeId, parsed,
                'assistant message, swipe, or chat changed while memory storage was loading',
                hash, chatIdAtStart,
            );
            return;
        }
    } catch (error) {
        if (!isCurrentLifecycle(lifecycleToken)) return;
        await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, error, hash, chatIdAtStart ?? 'unknown-chat');
        setStatus(`记忆库不可用；正文已清理，增量已尽力暂存：${error.message}`, false);
        return;
    }
    if (!db) {
        if (!isCurrentLifecycle(lifecycleToken)) return;
        await saveOrphanedMemoryBlock(messageIndex, swipeId, parsed, 'current chat database unavailable', hash, chatIdAtStart ?? 'unknown-chat');
        return;
    }

    if (settings.autoCapture) {
        appendTurn(db, activeChatId, {
            role: 'assistant', messageIndex, swipeId, contentHash: hash,
            content: '', source: `chat_message_reference:${generationType}`,
        });
    } else if (parsed.blocks.length) {
        addPendingItem(db, { pendingId: randomId('pending'), reason: '自动记忆记录已关闭；本轮机器增量未自动应用', raw: parsed.blocks.map(x => x.raw).join('\n'), messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
    }

    if (settings.autoCapture && parsed.blocks.length) {
        for (const block of parsed.blocks.filter(x => !x.ok)) {
            addPendingItem(db, { pendingId: randomId('pending'), reason: `记忆增量解析失败：${block.error}`, raw: block.raw, messageIndex, swipeId, createdAt: isoNow(), status: 'needs_review' });
        }
        const ref = sourceRef(messageIndex, swipeId, hash);
        const captureKey = `capture:${activeChatId}:${messageIndex}:${swipeId}:${hash}`;
        const preparedOps = prepareOrphanOperations(captureKey, parsed.ops);
        const ops = attachSourceRefs(preparedOps, ref);
        if (ops.length) {
            const results = applyOperations(db, activeChatId, ops, {
                source: { chatId: activeChatId, messageIndex, swipeId, contentHash: hash, generationType },
            });
            const failedOps = getFailedOrphanOperations(ops, results);
            const failures = results.map((result, index) => ({ ...result, operationData: result?.ok ? undefined : ops[index] })).filter(x => !x.ok);
            if (failures.length) {
                const pendingId = `capture-failures:${messageIndex}:${swipeId}:${hash}`;
                const pendingItem = {
                    pendingId,
                    reason: '部分记忆增量未通过校验；失败操作已保留在暂存区',
                    detail: failures,
                    messageIndex,
                    swipeId,
                    createdAt: db.pending.find(item => item.pendingId === pendingId)?.createdAt ?? isoNow(),
                    status: 'needs_review',
                };
                const existingPending = db.pending.find(item => item.pendingId === pendingId);
                if (existingPending) updatePendingItem(db, pendingId, pendingItem);
                else addPendingItem(db, pendingItem);
                await saveOrphanedMemoryBlock(
                    messageIndex,
                    swipeId,
                    { blocks: parsed.blocks.filter(x => !x.ok), ops: failedOps },
                    'partial memory increment application failure',
                    hash,
                    activeChatId,
                );
            }
            lastStatus = `已处理记忆增量：${ops.length - failures.length} 项成功`;
        } else if (parsed.blocks.some(x => x.ok)) {
            lastStatus = '本轮没有需要保存的语义变化';
        }
    }

    await queuePersist();
    if (!isCurrentLifecycle(lifecycleToken) || activeChatId !== db.chatId) return;
    if (parsed.blocks.length) updatePanel();
    else {
        setStatus(lastStatus);
        updateOverview();
    }
}

function getCachedBranchProjectionRecords(db, chatId, branchId) {
    const cached = branchProjectionRecordsCache.get(db);
    if (cached?.branchId === branchId && cached.journal === db.journal
        && cached.journalLength === (db.journal?.length ?? 0)
        && cached.recordsObject === db.records) return cached.records;
    const records = createProjectionContextIndex(getBranchVisibleRecords(db, chatId, branchId));
    branchProjectionRecordsCache.set(db, {
        branchId,
        journal: db.journal,
        journalLength: db.journal?.length ?? 0,
        recordsObject: db.records,
        records,
    });
    return records;
}

function getSourceMarkersForPendingView(branchPending) {
    if (!Array.isArray(branchPending)) return [];
    const cached = sourceMarkerViewCache.get(branchPending);
    if (cached) return cached;
    const markers = branchPending.filter(isSourceInvalidation);
    sourceMarkerViewCache.set(branchPending, markers);
    return markers;
}

function getInvalidatedRecordsForBranch(db, chatId, branchId, branchPending, branchRecords = null) {
    const sourceMarkers = getSourceMarkersForPendingView(branchPending);
    const cached = sourceInvalidationCache.get(db);
    if (cached?.branchId === branchId && cached.journal === db.journal
        && cached.journalLength === (db.journal?.length ?? 0)
        && cached.recordsObject === db.records && cached.pendingView === branchPending) return cached.invalidated;
    if (!sourceMarkers.length) {
        const empty = new Set();
        sourceInvalidationCache.set(db, {
            branchId, journal: db.journal, journalLength: db.journal?.length ?? 0,
            recordsObject: db.records, pendingView: branchPending, invalidated: empty,
        });
        return empty;
    }
    const invalidated = collectInvalidatedRecordIds(
        Array.isArray(branchRecords) ? branchRecords : getBranchVisibleRecords(db, chatId, branchId),
        sourceMarkers, { chatId },
    );
    sourceInvalidationCache.set(db, {
        branchId,
        journal: db.journal,
        journalLength: db.journal?.length ?? 0,
        recordsObject: db.records,
        pendingView: branchPending,
        invalidated,
    });
    return invalidated;
}

async function onPromptReady(eventData) {
    if (!lifecycle.active || !Array.isArray(eventData?.chat)) return;
    const generation = lifecycle.capture();
    // Defense in depth: never send machine memory blocks back to the model,
    // even if an older chat/swipe or another extension left one in the prompt.
    stripMemoryBlocksFromPrompt(eventData.chat);
    const initialChatId = currentStableChatId() ?? activeChatId;
    const initialHandle = initialChatId && initialChatId === activeChatId ? activeHandle : null;
    if (!settings.enabled || !settings.autoInject || eventData?.dryRun === true) return;
    const db = await loadCurrentChat(false, generation);
    if (!isCurrentLifecycle(generation)) return;
    const targetChatId = initialChatId ?? activeChatId;
    const targetHandle = initialHandle ?? activeHandle;
    if (!db || db.chatId !== targetChatId || activeChatId !== targetChatId
        || currentStableChatId() !== targetChatId || activeHandle !== targetHandle) return;
    const lastUserIndex = eventData.chat.reduce((last, item, index) => item?.role === 'user' ? index : last, -1);
    const query = lastUserIndex >= 0 ? contentToText(eventData.chat[lastUserIndex]?.content) : '';
    const retrievedRecords = retrieve(db, targetChatId, query, {
        audience: 'author',
        branchId: db.activeBranchId,
        topK: settings.topK,
    });
    // Source changes invalidate direct message-derived records and every record
    // that explicitly depends on them. Include superseded branch-visible records
    // when walking the dependency graph, not only the top-K retrieval result.
    const branchPending = getBranchVisiblePendingView(db, targetChatId, db.activeBranchId);
    const branchProjectionIndex = getCachedBranchProjectionRecords(db, targetChatId, db.activeBranchId);
    const invalidatedRecordIds = getInvalidatedRecordsForBranch(
        db, targetChatId, db.activeBranchId, branchPending, branchProjectionIndex.records,
    );
    const records = withoutInvalidatedRecords(retrievedRecords, invalidatedRecordIds);
    // Specialized projections need exact provenance targets (and their later
    // revisions/retractions), even when those records do not rank in top-K.
    // Keep generic retrieval bounded; only linked context is expanded.
    const projectionRecords = buildProjectionContextRecords(
        records,
        branchProjectionIndex,
        invalidatedRecordIds,
    );
    const provenanceIndex = getCachedProjectionProvenanceIndex(branchProjectionIndex, invalidatedRecordIds);
    let historyHits = [];
    const searchHandle = targetHandle;
    if (query.trim().length >= 2 && typeof searchHandle?.searchMessages === 'function') {
        try {
            let historyEndIndex = Math.max(-1, (ctx.chat?.length ?? 0) - 2);
            try {
                const windowInfo = await host.api.chat.current.windowInfo();
                historyEndIndex = (windowInfo.windowStartIndex ?? 0) + (windowInfo.windowLength ?? 0) - 2;
            } catch { /* use current context length as a conservative fallback */ }
            const hits = historyEndIndex >= 0 ? await searchHandle.searchMessages({ query: query.slice(0, 180), limit: 5, filters: { endIndex: historyEndIndex, scanLimit: 1800 } }) : [];
            historyHits = (Array.isArray(hits) ? hits : []).filter(hit => String(hit.text ?? '').trim() && String(hit.text ?? '').trim() !== query.trim()).slice(0, 5);
        } catch (error) {
            console.warn('[Unbound Memory] historical search failed', error);
        }
    }
    if (!isCurrentLifecycle(generation) || activeChatId !== targetChatId
        || currentStableChatId() !== targetChatId || activeHandle !== targetHandle) return;
    const liveState = withoutInvalidatedRecords(getLiveStateView(db, targetChatId, db.activeBranchId), invalidatedRecordIds);
    const injection = buildMemoryInjection(projectionRecords, branchPending, { maxChars: settings.maxInjectionChars, autoCapture: settings.autoCapture, historyHits, liveState, genericRecords: records, liveStateIsCurrentProjection: true, provenanceIndex });
    const marker = '[UNBOUND MEMORY SYSTEM v1]';
    if (eventData.chat.some(item => typeof item?.content === 'string' && item.content.includes(marker))) return;
    const systemMessage = { role: 'system', content: injection };
    if (lastUserIndex >= 0) eventData.chat.splice(lastUserIndex, 0, systemMessage);
    else eventData.chat.push(systemMessage);
    lastStatus = `已注入 ${records.length} 条相关记忆`;
    setStatus(lastStatus);
}

async function onSourceChanged(type, messageIndex = null, swipeId = null, metadata = {}) {
    try {
        if (!lifecycle.active) return;
        const generation = lifecycle.capture();
        const chatIdAtStart = currentStableChatId();
        if (!chatIdAtStart) return;
        await loadCurrentChat(false, generation);
        if (!isCurrentLifecycle(generation) || !activeDb
            || activeChatId !== chatIdAtStart || currentStableChatId() !== chatIdAtStart) return;
        // Advance the shared sequence for the source-change marker itself.
        // This distinguishes an edit before versus after a child branch fork,
        // even when no memory record was added between those two moments.
        activeDb.sequence = (activeDb.sequence ?? 0) + 1;
        addPending(
            `聊天记录发生${type}变化，相关记忆及其依赖记录需要重新核对`,
            Number.isInteger(messageIndex) ? messageIndex : null,
            Number.isInteger(swipeId) ? swipeId : null,
            { eventType: type },
            {
                invalidatesSources: true,
                sourceChangeKind: metadata.sourceChangeKind ?? 'message-range',
                activeSwipeId: Number.isInteger(metadata.activeSwipeId) ? metadata.activeSwipeId : null,
                invalidationSequence: activeDb.sequence ?? 0,
            },
        );
    } catch (error) {
        setStatus(`处理聊天记录变更失败：${error.message}`, false);
    }
}

function onMessageEdited(messageIndex) {
    return onSourceChanged('message_edited', messageIndex, null, { sourceChangeKind: 'message-range' });
}

function onMessageDeleted() {
    // SillyTavern 1.19.1 emits chat.length after deletion, not the deleted
    // message ID. Do not misinterpret the new length as a source index.
    return onSourceChanged('message_deleted', null, null, { sourceChangeKind: 'unknown-delete' });
}

function onMessageSwiped(messageIndex) {
    const message = Number.isInteger(messageIndex) ? ctx?.chat?.[messageIndex] : null;
    const activeSwipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id : null;
    return onSourceChanged('message_swiped', messageIndex, null, {
        sourceChangeKind: 'swipe-selected',
        activeSwipeId,
    });
}

function onSwipeDeleted(payload) {
    if (!payload || typeof payload !== 'object') {
        return onSourceChanged('message_swipe_deleted', null, null, { sourceChangeKind: 'unknown-delete' });
    }
    return onSourceChanged(
        'message_swipe_deleted',
        Number.isInteger(payload.messageId) ? payload.messageId : null,
        Number.isInteger(payload.swipeId) ? payload.swipeId : null,
        { sourceChangeKind: 'swipe-deleted' },
    );
}

function bindEvent(name, handler) {
    const eventName = eventTypes?.[name];
    if (!eventName) return;
    const wrapped = (...args) => {
        if (!lifecycle.active) return;
        const task = eventTasks.track(() => handler(...args));
        task.catch(error => console.error('[Unbound Toolbox] host event handler failed', name, error));
        return task;
    };
    eventSource.on(eventName, wrapped);
    listeners.push([eventName, wrapped]);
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


function addJsonDetails(parent, label, value, maxChars = 16000) {
    const details = document.createElement('details');
    details.className = 'ubm-json-details';
    const summary = document.createElement('summary');
    summary.textContent = label;
    const pre = document.createElement('pre');
    let serialized;
    try {
        serialized = JSON.stringify(value, null, 2) ?? '无可显示的数据';
    } catch {
        serialized = '数据无法序列化显示；原始暂存内容仍保留。';
    }
    if (serialized.length > maxChars) serialized = `${serialized.slice(0, maxChars)}\n…（内容过长，界面仅显示前 ${maxChars} 个字符）`;
    pre.textContent = serialized;
    details.append(summary, pre);
    parent.append(details);
    return details;
}

function setUpdateInfo(message, state = 'neutral') {
    const info = panel?.querySelector('#ubm-update-info');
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
    const response = await fetch(UPDATE_MANIFEST_API, {
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json' },
    });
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
    const checkButton = panel?.querySelector('#ubm-check-updates');
    const updateLink = panel?.querySelector('#ubm-install-update');
    if (!checkButton || !updateLink) return;
    checkButton.disabled = true;
    updateLink.hidden = true;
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
            setUpdateInfo('发现新版本：当前 ' + CURRENT_VERSION + ' → 最新 ' + latestVersion + '。下载 ZIP 后按说明手动替换插件文件；此检查不使用酒馆的 Git 更新接口。', 'update');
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

function mountPanel() {
    if (document.getElementById('ubm-extension-root')) return;
    const settingsHost = document.querySelector('#extensions_settings');
    if (!settingsHost) throw new Error('找不到酒馆扩展设置容器 #extensions_settings，无法挂载无界记忆管理页面');

    const root = document.createElement('div');
    root.id = 'ubm-extension-root';
    root.className = 'inline-drawer';
    root.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>无界·创作工具箱（Beta）</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down"></div>
      </div>
      <div class="inline-drawer-content ubm-drawer-content">
        <div class="ubt-hero">
          <div class="ubt-brand-mark" aria-hidden="true">U</div>
          <div class="ubt-hero-copy">
            <div class="ubt-eyebrow">UNBOUND CREATIVE TOOLBOX</div>
            <div class="ubt-hero-title">无界 · 创作工具箱</div>
            <div class="ubt-hero-subtitle">记忆、角色卡与预设，统一管理的创作工作台</div>
          </div>
          <div class="ubt-version">${CURRENT_VERSION}</div>
        </div>
        <div class="ubt-module-grid" aria-label="功能模块">
          <div class="ubt-module-tile ubt-module-active" data-module-id="memory-engine">
            <div class="ubt-module-icon">◈</div><div class="ubt-module-name">记忆引擎</div>
            <div class="ubt-module-desc">会话记忆 · 检索 · 继承</div><span class="ubt-module-state">运行中</span>
            <button type="button" class="ubt-module-toggle" data-module-toggle="memory-engine">停用</button>
          </div>
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">▤</div><div class="ubt-module-name">预设管理</div>
            <div class="ubt-module-desc">解析器基础已建立</div><span class="ubt-module-state ubt-state-building">接入中</span>
          </div>
          <div class="ubt-module-tile">
            <div class="ubt-module-icon">▧</div><div class="ubt-module-name">角色卡管理</div>
            <div class="ubt-module-desc">PNG / JSON 解析基础已建立</div><span class="ubt-module-state ubt-state-building">接入中</span>
          </div>
          <div class="ubt-module-tile" data-module-id="resource-center">
            <div class="ubt-module-icon">⌘</div><div class="ubt-module-name">GitHub 资源中心</div>
            <div class="ubt-module-desc">正式版与个人修改版分离</div><span class="ubt-module-state ubt-state-planned">待接入</span>
            <button type="button" class="ubt-module-toggle" data-module-toggle="resource-center">停用</button>
          </div>
        </div>
        <section id="ubt-library-center" class="ubt-library-center"></section>
        <div class="ubt-section-caption"><span>工作区</span><span>MEMORY WORKSPACE</span></div>
        <section id="ubm-panel">
          <div id="ubm-status" data-state="good"></div>
          <section class="ubm-update-section" aria-label="插件更新">
            <div class="ubm-update-heading">插件版本</div>
            <div id="ubm-update-info" class="ubm-update-info" data-state="neutral" aria-live="polite">当前版本：${CURRENT_VERSION}。通过 GitHub API 检查版本；更新包以 ZIP 方式下载。</div>
            <div class="ubm-actions ubm-update-actions">
              <button id="ubm-check-updates" type="button">检查更新</button>
              <a id="ubm-install-update" href="#" target="_blank" rel="noopener" hidden>下载更新 ZIP</a>
            </div>
            <p class="ubm-note">ZIP 更新需要手动安装：解压后备份原插件目录，再将压缩包内项目文件覆盖到原目录，最后刷新酒馆。不要删除浏览器站点数据（记忆库存放在 IndexedDB 中）。浏览器扩展无法直接覆盖酒馆服务器文件。</p>
          </section>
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
          <p class="ubm-note">记忆按会话独立保存。复制会话默认从复制时的快照继承，随后独立更新。人物认知与作者资料分开标记。聊天编辑、删除或切换旧 swipe 后，插件会停止注入受影响来源及其依赖记忆。标记待办已处理不会恢复旧记忆；请依据当前聊天内容重新建立有效记录。</p>
        </section>
      </div>
    `;
    settingsHost.append(root);
    panel = root.querySelector('#ubm-panel');
    root.querySelector('#ubm-refresh').addEventListener('click', async () => { await loadCurrentChat(true); renderRecords(); });
    root.querySelector('#ubm-check-updates').addEventListener('click', checkForUpdates);
    for (const button of root.querySelectorAll('[data-module-toggle]')) {
        button.addEventListener('click', () => { void toggleModule(button.dataset.moduleToggle, button); });
    }
    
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

function updateOverview() {
    if (!panel) return;
    const overview = panel.querySelector('#ubm-overview');
    if (!overview) return;
    overview.replaceChildren();
    if (!activeDb || !activeChatId) {
        addText(overview, 'p', '当前没有已加载的聊天记忆。');
        return;
    }
    const stats = getStats(activeDb, activeChatId);
    addText(overview, 'p', `会话：${activeChatId}`);
    addText(overview, 'p', `记录 ${stats.records} 条 · 场记 ${stats.turns} 条 · 当前状态 ${stats.liveStateRecords} 项 · 分支 ${stats.branches} 个 · 待核对 ${stats.pending} 项`);
    addText(overview, 'p', `当前分支：${stats.activeBranchId} · 版本序号：${stats.sequence}`);
}

function updatePanel() {
    if (!panel) return;
    setStatus(lastStatus, !/失败|拒绝|不存在|不匹配/.test(lastStatus));
    updateOverview();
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
    // Keep resolved source invalidations visible: closing their review task must
    // not hide the fact that the old evidence remains withheld.
    const pending = (activeDb?.pending ?? []).filter(x => x.status !== 'resolved' || isSourceInvalidation(x));
    if (!pending.length) return addText(container, 'p', '没有待核对事项。', 'ubm-note');
    for (const item of pending.slice(-12).reverse()) {
        const card = document.createElement('article');
        card.className = 'ubm-record';
        const sourceInvalidation = isSourceInvalidation(item);
        addText(card, 'div', item.reason ?? '待核对事项');
        if (item.messageIndex != null) addText(card, 'div', `来源消息 #${item.messageIndex}`, 'ubm-meta');
        if (item.detail != null) addJsonDetails(card, '查看失败操作详情', item.detail);
        if (sourceInvalidation) {
            addText(card, 'div',
                item.status === 'resolved'
                    ? '待办已处理；变更前的旧记忆仍保持隔离，变更后新建的有效记录不受影响。'
                    : '处理待办不会恢复旧记忆。变更后基于当前聊天内容新建的记录可正常使用，但引用旧记录的仍会被隔离。',
                'ubm-note');
        }
        if (item.status !== 'resolved') {
            const resolve = document.createElement('button');
            resolve.type = 'button';
            resolve.textContent = '标记已处理';
            resolve.addEventListener('click', async () => {
                updatePendingItem(activeDb, item.pendingId, { status: 'resolved', resolvedAt: isoNow() });
                await queuePersist();
                updatePanel();
            });
            card.append(resolve);
        }
        container.append(card);
    }
}

async function editRecord(record) {
    try {
        // The manual editor carries forward the old sourceRefs unchanged. It
        // cannot prove that an invalidated record has been re-grounded in the
        // current chat, so do not let this shortcut create a fresh-looking copy.
        if (activeDb && activeChatId && hasSourceInvalidations(getBranchVisiblePendingView(activeDb, activeChatId, activeDb.activeBranchId))) {
            const branchPending = getBranchVisiblePendingView(activeDb, activeChatId, activeDb.activeBranchId);
            const invalidated = getInvalidatedRecordsForBranch(
                activeDb, activeChatId, activeDb.activeBranchId, branchPending,
            );
            if (invalidated.has(record.recordId)) {
                window.alert('这条记忆的原始来源已经失效。请根据当前聊天内容重新建立一条记忆，不要直接沿用旧来源修正。');
                return;
            }
        }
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
        const result = applyOperations(activeDb, activeChatId, [{ op: 'supersede_record', data }]);
        if (!result[0]?.ok) throw new Error(result[0]?.error ?? '修正失败');
        await queuePersist();
        setStatus('已修正记忆；旧版本仍保留');
        updatePanel();
    } catch (error) { setStatus(error.message, false); }
}

async function retractRecord(record) {
    try {
        if (!window.confirm(`确定撤销这条记忆？\n\n${record.proposition}\n\n原始记录不会被物理删除。`)) return;
        const result = applyOperations(activeDb, activeChatId, [{ op: 'retract_record', recordId: record.recordId }]);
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
            addJsonDetails(card, '查看暂存内容', {
                operations: orphan.parseableOps ?? [],
                parseFailures: (orphan.blocks ?? []).filter(x => !x.ok),
            });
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

        // Orphaned machine increments may outlive edits or swipe changes. Never
        // turn an old captured increment into a fresh post-invalidation record
        // based on message index alone.
        const sourceMessage = Number.isInteger(orphan.messageIndex) ? ctx?.chat?.[orphan.messageIndex] : null;
        if (!sourceMessage) throw new Error('原始聊天消息已不存在；暂存增量保留，但不能自动恢复');
        const actualSwipeId = Number.isInteger(sourceMessage.swipe_id) ? sourceMessage.swipe_id : 0;
        const normalizedSourceText = parseMemoryBlocks(String(sourceMessage.mes ?? '')).clean;
        const actualContentHash = await sha256(normalizedSourceText);
        const sourceMessageAfterHash = ctx?.chat?.[orphan.messageIndex];
        const textAfterHash = sourceMessageAfterHash
            ? parseMemoryBlocks(String(sourceMessageAfterHash.mes ?? '')).clean
            : null;
        const swipeAfterHash = Number.isInteger(sourceMessageAfterHash?.swipe_id) ? sourceMessageAfterHash.swipe_id : 0;
        if (activeChatId !== db.chatId || currentStableChatId() !== db.chatId
            || sourceMessageAfterHash !== sourceMessage
            || textAfterHash !== normalizedSourceText
            || !matchesCurrentSource({
                expectedContentHash: orphan.contentHash,
                actualContentHash,
                expectedSwipeId: orphan.swipeId,
                actualSwipeId: actualSwipeId,
            })
            || swipeAfterHash !== actualSwipeId) {
            throw new Error('暂存增量的原始消息或 swipe 已变化；请保留暂存内容并重新核对，不能自动恢复旧来源');
        }
        const ref = sourceRef(orphan.messageIndex, orphan.swipeId, orphan.contentHash);
        // Stable IDs make a retry safe even if the database save succeeds but
        // updating/deleting the orphan file fails afterward.
        const preparedOps = prepareOrphanOperations(key, orphan.parseableOps ?? []);
        const ops = attachSourceRefs(preparedOps, ref);
        const results = ops.length ? applyOperations(db, activeChatId, ops, { source: { chatId: activeChatId, messageIndex: orphan.messageIndex, swipeId: orphan.swipeId, contentHash: orphan.contentHash } }) : [];
        const failedOps = getFailedOrphanOperations(ops, results);
        const failures = results.map((result, index) => ({ ...result, operationData: result?.ok ? undefined : ops[index] })).filter(x => !x.ok);
        const remainingBlocks = (orphan.blocks ?? []).filter(x => !x.ok);
        const pendingId = `orphan-recovery:${key}`;
        const existingPending = db.pending.find(item => item.pendingId === pendingId);
        if (failures.length) {
            const pendingItem = {
                pendingId,
                reason: '暂存增量应用失败；失败操作仍保留在暂存区，可修复后重试',
                detail: failures,
                messageIndex: orphan.messageIndex,
                swipeId: orphan.swipeId,
                createdAt: existingPending?.createdAt ?? isoNow(),
                status: 'needs_review',
            };
            if (existingPending) updatePendingItem(db, pendingId, pendingItem);
            else addPendingItem(db, pendingItem);
        } else {
            removePendingItem(db, pendingId);
        }
        await queuePersist();

        const store = getGlobalStore();
        const remainingOps = failedOps;
        if (remainingOps.length || remainingBlocks.length) {
            // Keep only operations that did not commit. Successfully committed
            // operations have stable opIds, so even a stale orphan copy is safe.
            await store.setJson({
                namespace: STORE_NS,
                key,
                value: {
                    ...orphan,
                    parseableOps: remainingOps,
                    blocks: remainingBlocks,
                    error: remainingOps.length
                        ? `部分恢复成功；仍有 ${remainingOps.length} 条操作失败，已保留待重试`
                        : `可解析操作已恢复；仍有 ${remainingBlocks.length} 个解析失败区块待人工处理`,
                    lastAttemptAt: isoNow(),
                },
            });
            setStatus(`恢复成功 ${ops.length - failedOps.length} 条；失败 ${failedOps.length} 条、解析异常 ${remainingBlocks.length} 块，未完成内容已保留`, failedOps.length === 0 && remainingBlocks.length === 0);
        } else {
            await store.deleteJson({ namespace: STORE_NS, key });
            const chatKey = (await sha256(activeChatId))?.slice(0, 24) ?? 'unknown';
            const indexKey = `orphan-index-${chatKey}`;
            const index = await store.getJson({ namespace: STORE_NS, key: indexKey }).catch(() => []);
            await store.setJson({ namespace: STORE_NS, key: indexKey, value: (Array.isArray(index) ? index : []).filter(item => item !== key) });
            setStatus(`已恢复 ${results.length} 条记忆增量`);
        }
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
        const result = applyOperations(activeDb, activeChatId, [{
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
        switchActiveBranch(activeDb, activeChatId, branchId);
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
    const targetChatId = activeChatId;
    const targetHandle = activeHandle;
    if (!file || !targetChatId || !targetHandle) return;
    try {
        const imported = JSON.parse(await file.text());
        // Reading a file is asynchronous; never let a pending import follow a chat switch.
        if (activeChatId !== targetChatId || activeHandle !== targetHandle) {
            throw new Error('读取文件期间会话已切换，请在目标会话重新导入');
        }
        validateDatabaseForImport(imported);
        const importedId = imported.chatId;
        const newDb = forkSession(imported, importedId, targetChatId);
        activeDb = newDb;
        // An imported session is a new lineage. It must start with a full base snapshot,
        // never append onto the destination chat's previous snapshot chain.
        await queuePersist(true);
        setStatus(`已导入并独立继承 ${importedId} 的记忆`);
        updatePanel();
    } catch (error) { setStatus(`导入失败：${error.message}`, false); }
    finally { event.target.value = ''; }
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
    bindEvent('CHAT_COMPLETION_PROMPT_READY', async (eventData) => {
        try { await onPromptReady(eventData); }
        catch (error) { setStatus(`记忆注入失败：${error.message}`, false); }
    });
    bindEvent('MESSAGE_EDITED', onMessageEdited);
    // MESSAGE_UPDATED also fires when the user cancels editing; MESSAGE_EDITED
    // is the precise event for committed message edits in ST 1.19.1.
    bindEvent('MESSAGE_DELETED', onMessageDeleted);
    bindEvent('MESSAGE_SWIPED', onMessageSwiped);
    bindEvent('MESSAGE_SWIPE_DELETED', onSwipeDeleted);
}

function unbindEvents() {
    if (eventSource) {
        for (const [eventName, handler] of listeners) eventSource.removeListener?.(eventName, handler);
    }
    listeners = [];
}

const moduleManager = createModuleManager({
    onError: (...args) => console.error(...args),
});

moduleManager.register({
    id: 'memory-engine',
    name: '记忆引擎',
    description: '会话记忆、检索、注入与来源保护',
    start: async () => {
        try { bindEvents(); }
        catch (error) { unbindEvents(); throw error; }
    },
    stop: async () => {
        unbindEvents();
        await eventTasks.flush();
    },
    getStatus: () => 'Chat Completion lifecycle',
});

moduleManager.register({
    id: 'resource-center',
    name: 'GitHub 资源中心',
    description: '角色卡与预设资源浏览、导入和个人修改版管理',
    start: async ({ root } = {}) => {
        const container = root?.querySelector('#ubt-library-center');
        if (!container) throw new Error('资源中心容器不存在');
        try {
            mountLibraryCenter(container);
        } catch (error) {
            container.replaceChildren();
            throw error;
        }
    },
    stop: async ({ root } = {}) => {
        root?.querySelector('#ubt-library-center')?.replaceChildren();
    },
});

async function toggleModule(moduleId, button) {
    const generation = lifecycle.capture();
    if (!isCurrentLifecycle(generation)) return;
    const wasStarted = moduleManager.list().find(module => module.id === moduleId)?.started === true;
    const nextEnabled = !wasStarted;
    const context = { root: document.getElementById('ubm-extension-root') };
    button.disabled = true;
    settings.modules ??= {};
    settings.modules[moduleId] = nextEnabled;
    try {
        await saveSettings();
        if (!isCurrentLifecycle(generation)) return;
        if (nextEnabled) {
            await moduleManager.start(moduleId, context);
            if (!isCurrentLifecycle(generation)) {
                if (moduleManager.list().find(module => module.id === moduleId)?.started) {
                    try { await moduleManager.stop(moduleId, context); } catch {}
                }
                return;
            }
        } else {
            await moduleManager.stop(moduleId, context);
            if (moduleId === 'memory-engine') await saveCoordinator.flush();
        }
        if (moduleId === 'memory-engine' && nextEnabled) await loadCurrentChat(true, generation);
        if (!isCurrentLifecycle(generation)) return;
        refreshModuleTiles();
        if (moduleId === 'memory-engine') {
            lastStatus = nextEnabled ? '记忆引擎已启用' : '记忆引擎已停用；自动记录与注入已停止';
            if (!panel.hidden) setStatus(lastStatus);
        }
    } catch (error) {
        if (!isCurrentLifecycle(generation)) return;
        const currentlyStarted = moduleManager.list().find(module => module.id === moduleId)?.started === true;
        try {
            if (wasStarted && !currentlyStarted) {
                await moduleManager.start(moduleId, context);
                if (moduleId === 'memory-engine') await loadCurrentChat(true, generation);
            } else if (!wasStarted && currentlyStarted) {
                await moduleManager.stop(moduleId, context);
            }
        } catch (rollbackError) {
            console.error('[Unbound Toolbox] module toggle rollback failed', moduleId, rollbackError);
        }
        if (!isCurrentLifecycle(generation)) return;
        settings.modules[moduleId] = wasStarted;
        await saveSettings();
        refreshModuleTiles();
        console.error('[Unbound Toolbox] module toggle failed', moduleId, error);
        if (moduleId === 'memory-engine' && !panel.hidden) setStatus('模块切换失败：' + error.message, false);
    } finally {
        button.disabled = false;
    }
}

async function startEnabledModules(root, generation) {
    const results = [];
    for (const module of moduleManager.list()) {
        if (!isCurrentLifecycle(generation)) return results;
        if (settings.modules?.[module.id] === false) {
            results.push({ id: module.id, ok: true, skipped: true });
            continue;
        }
        try {
            await moduleManager.start(module.id, { root });
            if (!isCurrentLifecycle(generation)) {
                if (moduleManager.list().find(item => item.id === module.id)?.started) {
                    try { await moduleManager.stop(module.id, { root }); } catch {}
                }
                return results;
            }
            results.push({ id: module.id, ok: true });
        } catch (error) {
            results.push({ id: module.id, ok: false, error });
        }
    }
    return results;
}

function refreshModuleTiles() {
    if (!panel) return;
    const modules = new Map(moduleManager.list().map(module => [module.id, module]));
    const memoryModule = modules.get('memory-engine');
    if (memoryModule) panel.hidden = !memoryModule.started;
    for (const tile of panel.closest('#ubm-extension-root')?.querySelectorAll('[data-module-id]') ?? []) {
        const module = modules.get(tile.dataset.moduleId);
        if (!module) continue;
        tile.classList.toggle('ubt-module-active', module.started);
        const state = tile.querySelector('.ubt-module-state');
        if (state) {
            state.textContent = module.starting ? '启动中'
                : module.stopping ? '停止中'
                    : module.started ? '运行中' : '未启动';
            state.classList.remove('ubt-state-planned');
            state.classList.toggle('ubt-state-building', !module.started);
        }
        const toggle = tile.querySelector('[data-module-toggle]');
        if (toggle) {
            toggle.textContent = module.started ? '停用' : '启用';
            toggle.disabled = module.starting || module.stopping;
        }
    }
}

export async function activate() {
    const generation = lifecycle.activate();
    if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    if (!isCurrentLifecycle(generation)) return;
    ctx = globalThis.SillyTavern?.getContext?.();
    eventSource = ctx?.eventSource;
    eventTypes = ctx?.event_types ?? ctx?.eventTypes;
    if (!ctx || !eventSource || !eventTypes) throw new Error('SillyTavern 1.19.1 context/event API unavailable');
    host = { api: { chat: { current: { handle: getLegacyHandle } }, extension: { store: getGlobalStore() } } };
    await loadSettings();
    if (!isCurrentLifecycle(generation)) return;
    mountPanel();
    const root = document.getElementById('ubm-extension-root');
    const moduleResults = await startEnabledModules(root, generation);
    if (!isCurrentLifecycle(generation)) {
        await moduleManager.stopAll({ root });
        return;
    }
    refreshModuleTiles();
    const failedModules = moduleResults.filter(result => !result.ok);
    if (failedModules.length) {
        console.warn('[Unbound Toolbox] some modules did not start', failedModules.map(result => result.id));
    }
    if (settings.modules?.['memory-engine'] !== false) {
        try {
            await loadCurrentChat(true, generation);
            if (!isCurrentLifecycle(generation)) return;
            lastStatus = '记忆插件已启动；当前会话已隔离加载';
        } catch (error) {
            lastStatus = error.message;
        }
    } else {
        lastStatus = '记忆引擎已停用；可从模块卡片重新启用';
    }
    updatePanel();
}

export async function deactivate() {
    lifecycle.deactivate();
    loadSerial++;
    const root = document.getElementById('ubm-extension-root');
    await moduleManager.stopAll({ root });
    try { await saveCoordinator.flush(); }
    catch (error) { console.error('[Unbound Toolbox] pending persistence did not flush before deactivation', error); }
    document.getElementById('ubm-extension-root')?.remove();
    document.getElementById('ubm-panel')?.remove();
    panel = null;
    activeHandle = null;
    activeChatId = null;
    activeDb = null;
}

// SillyTavern 1.19.1 loads extension entrypoints as ES modules; bootstrap on import.
void activate().catch(error => console.error('[Unbound Memory] bootstrap failed', error));
window.addEventListener('pagehide', () => { void deactivate(); }, { once: true });
