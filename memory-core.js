export const MEMORY_SCHEMA_VERSION = 1;
export const RECORD_TYPES = new Set(['event', 'entity', 'relation', 'knowledge', 'item', 'clue', 'state', 'goal', 'archive']);
export const TRUTH_STATUSES = new Set(['confirmed', 'disputed', 'rumor', 'hypothesis', 'plan', 'false', 'unknown']);
export const VISIBILITIES = new Set(['author_only', 'reader_known', 'character_scoped', 'system_only']);
export const KNOWLEDGE_STATUSES = new Set(['observed', 'told', 'inferred', 'guessed', 'concealed', 'unknown_to_subject', 'not_applicable']);
export const ACTOR_CONTROLS = new Set(['user_directed', 'ai_authored', 'world_autonomous', 'unknown']);

const clone = (v) => structuredClone(v);
const PERSISTED_DATABASE_KEYS = new Set([
    'schemaVersion', 'chatId', 'createdAt', 'updatedAt', 'parentSession',
    'activeBranchId', 'sequence', 'branches', 'ledger', 'journal', 'records',
    'stateIndex', 'stateIndexBranchId', 'snapshots', 'pending',
]);

/**
 * Capture a persistence-safe database view without recursively cloning immutable
 * history nodes. Records, ledger entries, and journal entries are append-only:
 * writers replace/add nodes rather than mutating previously committed nodes.
 * Mutable containers and review/branch metadata are detached here.
 */
export function captureDatabaseForDelta(db, options = {}) {
    if (!db || typeof db !== 'object' || Array.isArray(db)) {
        throw new TypeError('database delta capture requires an object');
    }
    const capture = {
        chatId: db.chatId,
        sequence: db.sequence,
        activeBranchId: db.activeBranchId,
        ledger: db.ledger,
        journal: db.journal,
        records: db.records,
        parentSession: db.parentSession == null ? db.parentSession : clone(db.parentSession),
    };
    if (options.includeBranches !== false) {
        capture.branches = Object.fromEntries(
            Object.entries(db.branches ?? {}).map(([id, branch]) => [id, { ...branch }]),
        );
    }
    if (options.includePending !== false) {
        capture.pending = clone(Array.isArray(db.pending) ? db.pending : []);
    }
    return capture;
}

export function cloneDatabaseForPersistence(db) {
    if (!db || typeof db !== 'object' || Array.isArray(db)) {
        throw new TypeError('database snapshot requires an object');
    }
    const extraFields = {};
    for (const [key, value] of Object.entries(db)) {
        if (!PERSISTED_DATABASE_KEYS.has(key)) extraFields[key] = clone(value);
    }
    return {
        ...db,
        ...extraFields,
        parentSession: db.parentSession == null ? db.parentSession : clone(db.parentSession),
        branches: Object.fromEntries(Object.entries(db.branches ?? {}).map(([id, branch]) => [id, { ...branch }])),
        ledger: (Array.isArray(db.ledger) ? db.ledger : []).map(entry => ({ ...entry })),
        journal: (Array.isArray(db.journal) ? db.journal : []).map(entry => ({ ...entry })),
        records: { ...(db.records ?? {}) },
        stateIndex: { ...(db.stateIndex ?? {}) },
        snapshots: (Array.isArray(db.snapshots) ? db.snapshots : []).map(snapshot => ({ ...snapshot })),
        pending: clone(Array.isArray(db.pending) ? db.pending : []),
    };
}

const now = () => new Date().toISOString();

// Runtime-only idempotency index. The journal is append-only in normal operation;
// array identity and length let us rebuild safely after imports/replacements or
// direct append operations without persisting another index into the DB schema.
const journalOperationIdCache = new WeakMap();
const pendingRevisionByDb = new WeakMap();
const branchRevisionByDb = new WeakMap();
const branchPendingViewCache = new WeakMap();
const stateIndexValuesCache = new WeakMap();

function getPendingRevision(db) {
    return pendingRevisionByDb.get(db) ?? 0;
}

function touchPending(db) {
    pendingRevisionByDb.set(db, getPendingRevision(db) + 1);
}

function getBranchRevision(db) {
    return branchRevisionByDb.get(db) ?? 0;
}

function touchBranches(db) {
    branchRevisionByDb.set(db, getBranchRevision(db) + 1);
}

export function getPersistenceRevisions(db) {
    return {
        branchRevision: getBranchRevision(db),
        pendingRevision: getPendingRevision(db),
    };
}

export function addPendingItem(db, item) {
    if (!db || !Array.isArray(db.pending)) throw new TypeError('pending queue is unavailable');
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('pending item must be an object');
    db.pending.push(item);
    touchPending(db);
    return item;
}

export function updatePendingItem(db, pendingId, patch) {
    if (!db || !Array.isArray(db.pending) || typeof pendingId !== 'string') return null;
    const index = db.pending.findIndex(item => item?.pendingId === pendingId);
    if (index < 0) return null;
    const current = db.pending[index];
    const next = { ...current, ...patch };
    db.pending[index] = next;
    touchPending(db);
    return next;
}

export function removePendingItem(db, pendingId) {
    if (!db || !Array.isArray(db.pending) || typeof pendingId !== 'string') return false;
    const index = db.pending.findIndex(item => item?.pendingId === pendingId);
    if (index < 0) return false;
    db.pending.splice(index, 1);
    touchPending(db);
    return true;
}
function getJournalOperationIds(db) {
    const journal = db.journal;
    const cached = journalOperationIdCache.get(db);
    if (cached?.journal === journal && cached.length === journal.length) return cached.ids;
    const ids = new Set(journal.map(entry => entry?.opId).filter(value => value != null));
    journalOperationIdCache.set(db, { journal, length: journal.length, ids });
    return ids;
}
const id = (prefix = 'r') => `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;

export function createDatabase(chatId, options = {}) {
    if (!chatId || typeof chatId !== 'string') throw new TypeError('chatId must be a non-empty stable chat ID');
    const branchId = options.branchId ?? 'main';
    return {
        schemaVersion: MEMORY_SCHEMA_VERSION,
        chatId,
        createdAt: now(),
        updatedAt: now(),
        parentSession: options.parentSession ?? null,
        activeBranchId: branchId,
        sequence: 0,
        branches: {
            [branchId]: { id: branchId, parentId: null, forkSequence: 0, createdAt: now(), label: '主线' },
        },
        ledger: [],
        journal: [],
        records: {},
        stateIndex: {},
        stateIndexBranchId: branchId,
        snapshots: [],
        pending: [],
    };
}

export function validateDatabaseForImport(db) {
    if (!db || typeof db !== 'object' || Array.isArray(db)) throw new Error('导入文件不是有效的记忆数据库');
    if (typeof db.chatId !== 'string' || !db.chatId.trim()) throw new Error('导入数据库缺少会话 ID');
    if (db.schemaVersion != null && (!Number.isInteger(db.schemaVersion) || db.schemaVersion > MEMORY_SCHEMA_VERSION || db.schemaVersion < 1)) {
        throw new Error('导入数据库版本不受支持');
    }
    if (!Number.isSafeInteger(db.sequence) || db.sequence < 0) throw new Error('导入数据库序列号无效');
    if (!db.branches || typeof db.branches !== 'object' || Array.isArray(db.branches) ||
        !db.branches[db.activeBranchId]) throw new Error('导入数据库分支结构无效');
    if (!Array.isArray(db.ledger) || !Array.isArray(db.journal) ||
        !db.records || typeof db.records !== 'object' || Array.isArray(db.records)) {
        throw new Error('导入数据库记录结构不完整');
    }
    if (db.pending != null && !Array.isArray(db.pending)) throw new Error('导入数据库待处理队列无效');
    const branchIds = new Set(Object.keys(db.branches));
    const pendingIds = new Set();
    for (const item of db.pending ?? []) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('导入数据库包含无效待核对事项');
        if (item.pendingId != null) {
            if (typeof item.pendingId !== 'string' || !item.pendingId.trim() || pendingIds.has(item.pendingId)) {
                throw new Error('导入数据库包含重复或无效的待核对事项 ID');
            }
            pendingIds.add(item.pendingId);
        }
        if (item.branchId != null && !branchIds.has(item.branchId)) {
            throw new Error('导入数据库待核对事项引用了不存在的分支');
        }
        if (item.invalidationSequence != null && (!Number.isSafeInteger(item.invalidationSequence)
            || item.invalidationSequence < 0 || item.invalidationSequence > db.sequence)) {
            throw new Error('导入数据库待核对事项序列边界无效');
        }
    }
    for (const [key, branch] of Object.entries(db.branches)) {
        if (!branch || branch.id !== key || !Number.isSafeInteger(branch.forkSequence) ||
            branch.forkSequence < 0 || branch.forkSequence > db.sequence ||
            (branch.parentId != null && !branchIds.has(branch.parentId))) {
            throw new Error('导入数据库包含无效分支');
        }
    }
    // Each branch has at most one parent. A three-state iterative walk checks
    // the whole ancestry graph in O(branches) time without recursive stack risk.
    const branchVisitState = new Map();
    for (const branchId of branchIds) {
        if (branchVisitState.get(branchId) === 2) continue;
        const path = [];
        let currentId = branchId;
        while (currentId) {
            const state = branchVisitState.get(currentId) ?? 0;
            if (state === 1) throw new Error('导入数据库分支关系存在循环');
            if (state === 2) break;
            branchVisitState.set(currentId, 1);
            path.push(currentId);
            currentId = db.branches[currentId].parentId ?? null;
        }
        for (const visitedId of path) branchVisitState.set(visitedId, 2);
    }
    for (const [key, record] of Object.entries(db.records)) {
        if (!record || record.recordId !== key || typeof record.chatId !== 'string' || !record.chatId ||
            !branchIds.has(record.branchId) || !Number.isSafeInteger(record.seq) ||
            record.seq < 0 || record.seq > db.sequence) {
            throw new Error('导入数据库包含身份或序列不匹配的记忆记录');
        }
    }
    const validateHistoryEntry = entry => {
        if (!entry || !Number.isSafeInteger(entry.seq) || entry.seq < 1 ||
            entry.seq > db.sequence || !branchIds.has(entry.branchId)) {
            throw new Error('导入数据库包含无效的历史或操作记录');
        }
    };
    for (const entry of db.ledger) validateHistoryEntry(entry);
    for (const entry of db.journal) validateHistoryEntry(entry);
    return true;
}

function assertSession(db, chatId) {
    if (!db || db.chatId !== chatId) throw new Error('会话隔离校验失败：记忆库所属会话与当前会话不一致');
}

export function appendTurn(db, chatId, turn) {
    assertSession(db, chatId);
    if (!turn || !['user', 'assistant', 'system', 'tool'].includes(turn.role)) throw new TypeError('turn.role invalid');
    const branchId = turn.branchId ?? db.activeBranchId;
    if (!db.branches[branchId]) throw new Error(`unknown branch: ${branchId}`);
    const entry = {
        turnId: turn.turnId ?? id('turn'),
        seq: ++db.sequence,
        branchId,
        role: turn.role,
        messageIndex: Number.isInteger(turn.messageIndex) ? turn.messageIndex : null,
        swipeId: turn.swipeId ?? null,
        contentHash: turn.contentHash ?? null,
        content: typeof turn.content === 'string' ? turn.content : '',
        source: turn.source ?? 'chat_message',
        createdAt: now(),
    };
    db.ledger.push(entry);
    db.updatedAt = now();
    return entry;
}

function validateRecord(record) {
    if (!record || typeof record !== 'object') throw new TypeError('record must be an object');
    if (!RECORD_TYPES.has(record.recordType)) throw new TypeError(`invalid recordType: ${record.recordType}`);
    if (typeof record.proposition !== 'string' || !record.proposition.trim()) throw new TypeError('proposition is required');
    if (record.proposition.length > 2000) throw new TypeError('proposition exceeds 2000 characters');
    if (!TRUTH_STATUSES.has(record.truthStatus ?? 'unknown')) throw new TypeError('invalid truthStatus');
    if (!VISIBILITIES.has(record.visibility ?? 'author_only')) throw new TypeError('invalid visibility');
    if ((record.visibility ?? 'author_only') === 'character_scoped' && !record.subjectId) throw new TypeError('character_scoped records require subjectId');
    if (record.knowledgeStatus != null && !KNOWLEDGE_STATUSES.has(record.knowledgeStatus)) throw new TypeError('invalid knowledgeStatus');
    if (record.actorControl != null && !ACTOR_CONTROLS.has(record.actorControl)) throw new TypeError('invalid actorControl');
    if (record.confidence != null && (record.confidence < 0 || record.confidence > 1)) throw new TypeError('confidence must be between 0 and 1');
}

function appendJournal(db, branchId, operation, source = {}, operationIds = getJournalOperationIds(db)) {
    const opId = operation.opId ?? id('op');
    if (operationIds.has(opId)) return { duplicate: true, opId };
    const entry = {
        seq: ++db.sequence,
        opId,
        branchId,
        operation: clone(operation),
        source: clone(source),
        createdAt: now(),
    };
    db.journal.push(entry);
    operationIds.add(opId);
    const cached = journalOperationIdCache.get(db);
    if (cached?.journal === db.journal && cached.ids === operationIds) cached.length = db.journal.length;
    db.updatedAt = now();
    return { duplicate: false, opId, seq: entry.seq };
}

export function applyOperations(db, chatId, operations, context = {}) {
    assertSession(db, chatId);
    if (!Array.isArray(operations)) throw new TypeError('operations must be an array');
    if (operations.length > 20) throw new TypeError('too many operations in one commit');
    const branchId = context.branchId ?? db.activeBranchId;
    if (!db.branches[branchId]) throw new Error(`unknown branch: ${branchId}`);
    const results = [];
    const operationIds = getJournalOperationIds(db);
    // Bring the projection to the requested branch once, then update only
    // logical IDs touched by this batch instead of rescanning all records.
    if (db.stateIndexBranchId !== branchId) rebuildStateIndex(db, chatId, branchId);
    const stateIndexChanges = new Map();
    const getProjectedState = logicalId => stateIndexChanges.has(logicalId)
        ? stateIndexChanges.get(logicalId)
        : (db.stateIndex?.[logicalId] ?? null);
    // Build the branch lifecycle view at most once per batch, then update it
    // incrementally as this batch appends records and retractions.
    let lifecycleView = null;
    const getLifecycleView = () => {
        if (!lifecycleView) {
            const view = getBranchRecordView(db, chatId, branchId);
            lifecycleView = {
                visibleIds: new Set(view.records.map(record => record.recordId)),
                retractedIds: new Set(view.retracted),
                latestByLogicalId: new Map(view.latestRecords.map(record => [record.logicalId ?? record.recordId, record])),
            };
        }
        return lifecycleView;
    };
    for (const op of operations) {
        if (!op || typeof op.op !== 'string') { results.push({ ok: false, error: 'invalid operation' }); continue; }
        try {
            // A retried operation with the same operation ID is idempotent and
            // must be recognized before checking its already-created record ID.
            if (op.opId && operationIds.has(op.opId)) {
                results.push({ ok: true, duplicate: true, opId: op.opId });
                continue;
            }
            if (op.op === 'add_record' || op.op === 'supersede_record') {
                const data = clone(op.data ?? {});
                validateRecord(data);
                const recordId = data.recordId ?? id('rec');
                if (db.records[recordId]) throw new Error(`record ID already exists: ${recordId}`);
                const logicalId = data.logicalId ?? recordId;
                const record = {
                    ...data,
                    recordId,
                    logicalId,
                    chatId,
                    branchId,
                    truthStatus: data.truthStatus ?? 'unknown',
                    visibility: data.visibility ?? 'author_only',
                    confidence: data.confidence ?? 0.5,
                    sourceRefs: Array.isArray(data.sourceRefs) ? data.sourceRefs : [],
                    createdAt: now(),
                    retracted: false,
                };
                // A cross-type add using an existing live state logical ID also replaces that state.
                if (op.op === 'supersede_record') {
                    const prior = db.records[data.supersedes];
                    if (!prior) throw new Error(`superseded record not found: ${data.supersedes}`);
                    const view = getLifecycleView();
                    if (!view.visibleIds.has(prior.recordId)) {
                        throw new Error('cannot supersede a record outside the active branch lineage');
                    }
                    const logicalId = prior.logicalId ?? prior.recordId;
                    const latest = view.latestByLogicalId.get(logicalId);
                    if (view.retractedIds.has(prior.recordId) || latest?.recordId !== prior.recordId) {
                        throw new Error('cannot supersede a stale or retracted logical record version');
                    }
                    record.supersedes = prior.recordId;
                    record.logicalId = prior.logicalId ?? prior.recordId;
                }
                const projectedStateBeforeWrite = getProjectedState(record.logicalId);
                const journalResult = appendJournal(db, branchId, { ...op, data: record }, context.source ?? {}, operationIds);
                if (!journalResult.duplicate) {
                    record.seq = journalResult.seq;
                    db.records[recordId] = record;
                    appendToCachedBranchRecordView(db, branchId, record);
                    if (lifecycleView) {
                        lifecycleView.visibleIds.add(recordId);
                        lifecycleView.latestByLogicalId.set(record.logicalId ?? record.recordId, record);
                    }
                    if (record.recordType === 'state') stateIndexChanges.set(record.logicalId, record);
                    else if (projectedStateBeforeWrite?.recordType === 'state') stateIndexChanges.set(record.logicalId, null);
                }
                results.push({ ok: true, ...journalResult, recordId });
            } else if (op.op === 'retract_record') {
                const target = db.records[op.recordId];
                if (!target) throw new Error(`record not found: ${op.recordId}`);
                const view = getLifecycleView();
                if (!view.visibleIds.has(target.recordId)) {
                    throw new Error('cannot retract a record outside the active branch lineage');
                }
                if (view.retractedIds.has(target.recordId)) {
                    throw new Error('record is already retracted in the active branch lineage');
                }
                const tombstoneId = id('retract');
                const journalResult = appendJournal(db, branchId, { ...op, tombstoneRecordId: tombstoneId }, context.source ?? {}, operationIds);
                if (!journalResult.duplicate) {
                    const logicalId = target.logicalId ?? target.recordId;
                    const latest = view.latestByLogicalId.get(logicalId);
                    if (target.recordType === 'state' && latest?.recordId === target.recordId) {
                        stateIndexChanges.set(logicalId, null);
                    }
                    const tombstone = {
                        recordId: tombstoneId, logicalId: target.logicalId, recordType: target.recordType,
                        proposition: `撤销：${target.proposition}`, truthStatus: 'unknown', visibility: 'system_only',
                        confidence: 1, sourceRefs: target.sourceRefs ?? [], branchId, chatId,
                        retracts: target.recordId, seq: journalResult.seq, createdAt: now(), retracted: true,
                    };
                    db.records[tombstoneId] = tombstone;
                    appendToCachedBranchRecordView(db, branchId, tombstone);
                    view.retractedIds.add(target.recordId);
                    view.visibleIds.add(tombstoneId);
                }
                results.push({ ok: true, ...journalResult, retracted: op.recordId });
            } else if (op.op === 'append_archive') {
                const archiveData = clone(op.data ?? {});
                if (typeof archiveData.proposition !== 'string' || !archiveData.proposition.trim() || archiveData.proposition.length > 2000) throw new Error('archive proposition is required and must be <= 2000 characters');
                const archive = { ...archiveData, recordId: id('archive'), logicalId: id('archive_logical'), recordType: 'archive', branchId, chatId, truthStatus: 'confirmed', visibility: 'author_only', confidence: 1, sourceRefs: context.source ? [{ chatId: context.source.chatId, messageIndex: context.source.messageIndex ?? null, swipeId: context.source.swipeId ?? null, contentHash: context.source.contentHash ?? null }] : [], createdAt: now() };
                const journalResult = appendJournal(db, branchId, { op: 'append_archive', data: archive }, context.source ?? {}, operationIds);
                if (!journalResult.duplicate) {
                    archive.seq = journalResult.seq;
                    db.records[archive.recordId] = archive;
                    appendToCachedBranchRecordView(db, branchId, archive);
                }
                results.push({ ok: true, ...journalResult, recordId: archive.recordId });
            } else {
                throw new Error(`unsupported operation: ${op.op}`);
            }
        } catch (error) {
            results.push({ ok: false, error: error.message, operation: op.op });
        }
    }
    if (stateIndexChanges.size) {
        const nextStateIndex = { ...(db.stateIndex ?? {}) };
        for (const [logicalId, record] of stateIndexChanges) {
            if (record) nextStateIndex[logicalId] = clone(record);
            else delete nextStateIndex[logicalId];
        }
        db.stateIndex = nextStateIndex;
    }
    db.stateIndexBranchId = branchId;
    return results;
}

function branchPath(db, branchId) {
    const path = [];
    let current = db.branches[branchId];
    if (!current) throw new Error(`unknown branch: ${branchId}`);
    while (current) {
        path.push(current);
        current = current.parentId ? db.branches[current.parentId] : null;
    }
    return path.reverse();
}

function indexBranchPath(path) {
    return new Map(path.map((branch, index) => [branch.id, index]));
}

function visibleAtBranchPath(db, record, path, journalSeqByRecord = null, pathIndex = indexBranchPath(path)) {
    const own = pathIndex.get(record.branchId) ?? -1;
    if (own < 0) return false;
    if (own === path.length - 1) return true;
    const child = path[own + 1];
    const sourceSeq = record.seq ?? journalSeqByRecord?.get(record.recordId) ?? 0;
    return sourceSeq <= child.forkSequence;
}

function visibleAtBranch(db, record, branchId) {
    const path = branchPath(db, branchId);
    return visibleAtBranchPath(db, record, path, null, indexBranchPath(path));
}

// Branch-visible record projections are immutable between journal appends.
// Cache both the full historical set and its latest-version/retraction projection
// so prompt retrieval and specialized projections share one branch scan.
const branchRecordViewCache = new WeakMap();

function getBranchRecordView(db, chatId, branchId) {
    assertSession(db, chatId);
    const cached = branchRecordViewCache.get(db);
    if (cached?.branchId === branchId && cached.journal === db.journal
        && cached.journalLength === db.journal.length && cached.recordsObject === db.records) return cached.view;

    const path = branchPath(db, branchId);
    const pathIndex = indexBranchPath(path);
    let journalSeqByRecord = null;
    const records = Object.values(db.records).filter(record => {
        // Modern records carry their own sequence. Only legacy records need the
        // journal fallback map; avoid scanning the entire journal on normal reads.
        if (!Number.isSafeInteger(record.seq) && !journalSeqByRecord) {
            journalSeqByRecord = new Map();
            for (const entry of db.journal) {
                const recordId = entry.operation?.data?.recordId;
                if (recordId && !journalSeqByRecord.has(recordId)) journalSeqByRecord.set(recordId, entry.seq);
            }
        }
        return visibleAtBranchPath(db, record, path, journalSeqByRecord, pathIndex);
    });
    const retracted = new Set(records.filter(record => record.retracted && record.retracts).map(record => record.retracts));
    const latest = new Map();
    for (const record of records) {
        if (record.retracted) continue;
        const key = record.logicalId ?? record.recordId;
        if (!key) continue;
        const previous = latest.get(key);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(key, record);
    }
    const latestRecords = [...latest.values()];
    const latestIndexByLogicalId = new Map(
        latestRecords.map((record, index) => [record.logicalId ?? record.recordId, index]),
    );
    const view = { records, retracted, latestRecords };
    // Keep only the most recently used branch view. Retaining one full record
    // array per historical branch would trade CPU savings for unbounded memory.
    branchRecordViewCache.set(db, {
        branchId,
        journal: db.journal,
        journalLength: db.journal.length,
        recordsObject: db.records,
        latestIndexByLogicalId,
        view,
    });
    return view;
}

// Update a warm branch projection after a normal append-only record operation.
// The cache is advanced only when it was exactly current before this journal
// append and the write belongs to the cached branch. Any uncertainty leaves it
// stale so the next read performs the authoritative full rebuild.
function appendToCachedBranchRecordView(db, branchId, record) {
    const cached = branchRecordViewCache.get(db);
    if (!cached || cached.branchId !== branchId || cached.journal !== db.journal
        || cached.journalLength !== db.journal.length - 1 || cached.recordsObject !== db.records
        || record.branchId !== branchId) return false;

    const view = cached.view;
    view.records.push(record);
    if (record.retracted) {
        if (record.retracts) view.retracted.add(record.retracts);
    } else {
        const logicalId = record.logicalId ?? record.recordId;
        if (logicalId) {
            const index = cached.latestIndexByLogicalId.get(logicalId);
            if (index == null) {
                cached.latestIndexByLogicalId.set(logicalId, view.latestRecords.length);
                view.latestRecords.push(record);
            } else {
                view.latestRecords[index] = record;
            }
        }
    }
    cached.journalLength = db.journal.length;
    return true;
}

/**
 * Return every record visible from a branch, including superseded versions.
 * Source-dependency checks need historical nodes as well as current projections.
 */
export function getBranchVisibleRecords(db, chatId, branchId = db.activeBranchId) {
    return getBranchRecordView(db, chatId, branchId).records.map(clone);
}

/**
 * Return pending items whose branch and sequence are visible from this branch.
 * A source-change marker created after a child branch fork must not leak into
 * that child; markers created before the fork are inherited normally.
 */
export function getBranchVisiblePendingView(db, chatId, branchId = db.activeBranchId) {
    assertSession(db, chatId);
    const revision = getPendingRevision(db);
    const cached = branchPendingViewCache.get(db);
    if (cached?.branchId === branchId && cached.pending === db.pending && cached.revision === revision) {
        return cached.items;
    }

    const path = branchPath(db, branchId);
    const pathIndex = new Map(path.map((branch, index) => [branch.id, index]));
    const items = (Array.isArray(db.pending) ? db.pending : []).filter(item => {
        if (!item?.branchId) return true; // legacy pending: conservative compatibility
        const ownIndex = pathIndex.get(item.branchId);
        if (ownIndex == null) return false;
        if (ownIndex === path.length - 1) return true;
        const nextChild = path[ownIndex + 1];
        // Old markers have no reliable sequence boundary; preserve them
        // conservatively for descendants rather than silently dropping review.
        if (!Number.isInteger(item.invalidationSequence)) return true;
        return item.invalidationSequence <= nextChild.forkSequence;
    });
    // This is an internal read-only view. Callers must not mutate returned items;
    // mutations go through add/update/removePendingItem so the revision advances.
    branchPendingViewCache.set(db, { branchId, pending: db.pending, revision, items });
    return items;
}

export function getBranchVisiblePending(db, chatId, branchId = db.activeBranchId) {
    return getBranchVisiblePendingView(db, chatId, branchId).map(clone);
}

// Runtime-only token-frequency cache; persisted database format remains unchanged.
const recordTokenCache = new WeakMap();
function getRecordTokenFrequencies(record) {
    const tags = Array.isArray(record.tags) ? record.tags : null;
    const cached = recordTokenCache.get(record);
    const tagsUnchanged = cached?.tagsRef === tags
        && (!tags || (cached.tagsSnapshot.length === tags.length
            && tags.every((tag, index) => tag === cached.tagsSnapshot[index])));
    if (cached && cached.proposition === record.proposition
        && cached.subjectId === record.subjectId
        && cached.objectId === record.objectId
        && tagsUnchanged) {
        return cached.frequencies;
    }

    const text = [record.proposition, record.tags?.join(' '), record.subjectId, record.objectId].join(' ');
    const frequencies = new Map();
    for (const term of tokenize(text)) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    recordTokenCache.set(record, {
        proposition: record.proposition,
        subjectId: record.subjectId,
        objectId: record.objectId,
        tagsRef: tags,
        tagsSnapshot: tags ? [...tags] : null,
        frequencies,
    });
    return frequencies;
}
export function rebuildStateIndex(db, chatId, branchId = db.activeBranchId) {
    assertSession(db, chatId);
    const path = branchPath(db, branchId);
    const pathIndex = indexBranchPath(path);
    const visibleRecords = Object.values(db.records).filter(record => visibleAtBranchPath(db, record, path, null, pathIndex));
    const retracted = new Set(visibleRecords.filter(record => record.retracted && record.retracts).map(record => record.retracts));
    const latest = new Map();
    for (const record of visibleRecords) {
        if (record.retracted) continue;
        const key = record.logicalId ?? record.recordId;
        if (!key) continue;
        const previous = latest.get(key);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(key, record);
    }
    // Resolve the latest logical version across all record types before selecting
    // states. A state superseded by an event/relation/etc. must leave the index.
    // Apply retractions after version selection to avoid reviving older states.
    db.stateIndex = Object.fromEntries([...latest.entries()]
        .filter(([, record]) => record.recordType === 'state' && !retracted.has(record.recordId))
        .map(([key, value]) => [key, clone(value)]));
    db.stateIndexBranchId = branchId;
    return clone(db.stateIndex);
}

export function getLiveStateView(db, chatId, branchId = db.activeBranchId) {
    assertSession(db, chatId);
    if (db.stateIndexBranchId !== branchId) rebuildStateIndex(db, chatId, branchId);
    // Internal read-only view for prompt construction. The index object is
    // replaced on every supported state mutation, so this values array is safe
    // to reuse until the next projection update.
    const index = db.stateIndex ?? {};
    const cached = stateIndexValuesCache.get(index);
    if (cached) return cached;
    const records = Object.values(index);
    stateIndexValuesCache.set(index, records);
    return records;
}

export function getLiveState(db, chatId, branchId = db.activeBranchId) {
    return getLiveStateView(db, chatId, branchId).map(clone);
}

export function forkBranch(db, chatId, newBranchId, label = '剧情分支') {
    assertSession(db, chatId);
    if (!newBranchId || db.branches[newBranchId]) throw new Error('new branch ID missing or already exists');
    db.branches[newBranchId] = {
        id: newBranchId,
        parentId: db.activeBranchId,
        forkSequence: db.sequence,
        createdAt: now(),
        label,
    };
    db.activeBranchId = newBranchId;
    touchBranches(db);
    db.updatedAt = now();
    rebuildStateIndex(db, chatId, newBranchId);
    return clone(db.branches[newBranchId]);
}

export function rollbackTo(db, chatId, targetSequence, label = '回滚分支') {
    assertSession(db, chatId);
    if (!Number.isInteger(targetSequence) || targetSequence < 0 || targetSequence > db.sequence) throw new RangeError('invalid rollback sequence');
    const path = branchPath(db, db.activeBranchId);
    let parentId = path[0].id;
    for (const branch of path) {
        if (branch.forkSequence <= targetSequence) parentId = branch.id;
    }
    const newId = `rollback_${Date.now()}_${Object.keys(db.branches).length}`;
    db.branches[newId] = {
        id: newId,
        parentId,
        forkSequence: targetSequence,
        createdAt: now(),
        label,
    };
    db.activeBranchId = newId;
    touchBranches(db);
    db.updatedAt = now();
    rebuildStateIndex(db, chatId, newId);
    return clone(db.branches[newId]);
}

export function switchActiveBranch(db, chatId, branchId) {
    assertSession(db, chatId);
    if (!db.branches[branchId]) throw new Error(`unknown branch: ${branchId}`);
    if (db.activeBranchId !== branchId) {
        db.activeBranchId = branchId;
        touchBranches(db);
    }
    db.updatedAt = now();
    rebuildStateIndex(db, chatId, branchId);
    return branchId;
}

export function forkSession(sourceDb, sourceChatId, childChatId) {
    assertSession(sourceDb, sourceChatId);
    if (!childChatId || childChatId === sourceChatId) throw new Error('child chat ID must be new and distinct');
    const child = clone(sourceDb);
    child.chatId = childChatId;
    child.parentSession = {
        chatId: sourceChatId,
        branchId: sourceDb.activeBranchId,
        sequence: sourceDb.sequence,
        snapshotAt: now(),
    };
    child.createdAt = now();
    child.updatedAt = now();
    child.snapshots = [...(child.snapshots ?? []), {
        snapshotId: id('snapshot'),
        sourceChatId,
        sourceBranchId: sourceDb.activeBranchId,
        sourceSequence: sourceDb.sequence,
        createdAt: now(),
        type: 'session_fork',
    }];
    return child;
}

function tokenize(text) {
    const chunks = String(text ?? '').toLocaleLowerCase().match(/[\u3400-\u9fff]+|[\p{L}\p{N}_-]+/gu) ?? [];
    const tokens = [];
    for (const chunk of chunks) {
        if (/^[\u3400-\u9fff]+$/.test(chunk)) {
            if (chunk.length === 1) tokens.push(chunk);
            else for (let i = 0; i < chunk.length - 1; i++) tokens.push(chunk.slice(i, i + 2));
        } else {
            tokens.push(chunk);
        }
    }
    return tokens;
}

export function tokenizeText(text) {
    return tokenize(text);
}

export function retrieve(db, chatId, query, options = {}) {
    assertSession(db, chatId);
    const branchId = options.branchId ?? db.activeBranchId;
    const audience = options.audience ?? 'author';
    const povCharacterId = options.povCharacterId ?? null;
    const requestedTopK = Number.isFinite(options.topK) ? Math.trunc(options.topK) : 12;
    const topK = Math.max(1, Math.min(requestedTopK, 100));
    const terms = new Set(tokenize(query));
    const branchView = getBranchRecordView(db, chatId, branchId);
    const entityIds = options.entityIds ?? [];
    const recordTypes = options.recordTypes ?? [];
    // Keep only the best K candidates while scanning. A bounded min-heap avoids
    // sorting and retaining every eligible record when the history is large.
    // The original stable-sort tie behavior is preserved by the source order.
    const heap = [];
    const isWorse = (a, b) => a.score < b.score || (a.score === b.score && a.order > b.order);
    const siftUp = index => {
        while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (!isWorse(heap[index], heap[parent])) break;
            [heap[index], heap[parent]] = [heap[parent], heap[index]];
            index = parent;
        }
    };
    const siftDown = index => {
        while (true) {
            const left = index * 2 + 1;
            const right = left + 1;
            let worst = index;
            if (left < heap.length && isWorse(heap[left], heap[worst])) worst = left;
            if (right < heap.length && isWorse(heap[right], heap[worst])) worst = right;
            if (worst === index) break;
            [heap[index], heap[worst]] = [heap[worst], heap[index]];
            index = worst;
        }
    };

    for (let order = 0; order < branchView.latestRecords.length; order++) {
        const record = branchView.latestRecords[order];
        // Visibility and retraction are applied to the latest version, not before
        // version selection, so hidden/retracted updates cannot reveal stale content.
        if (branchView.retracted.has(record.recordId)
            || record.visibility === 'system_only'
            || (audience !== 'author' && record.visibility === 'author_only')
            || (record.visibility === 'character_scoped' && audience !== 'author' && record.subjectId !== povCharacterId)) continue;

        const frequencies = getRecordTokenFrequencies(record);
        let overlap = 0;
        for (const term of terms) overlap += frequencies.get(term) ?? 0;
        const exactSubject = entityIds.includes(record.subjectId) || entityIds.includes(record.objectId) ? 4 : 0;
        const typeBoost = recordTypes.includes(record.recordType) ? 2 : 0;
        const recency = Math.max(0, 1 - (Date.now() - Date.parse(record.createdAt ?? now())) / (1000 * 60 * 60 * 24 * 30));
        const score = overlap + exactSubject + typeBoost + recency * 0.25;
        if (!(score > 0 || terms.size === 0)) continue;

        const candidate = { record, score, order };
        if (heap.length < topK) {
            heap.push(candidate);
            siftUp(heap.length - 1);
        } else if (isWorse(heap[0], candidate)) {
            heap[0] = candidate;
            siftDown(0);
        }
    }

    heap.sort((a, b) => b.score - a.score || a.order - b.order);
    return heap.map(x => ({ ...x.record, retrievalScore: Number(x.score.toFixed(3)) }));
}
export function makeSnapshot(db, chatId, label = '手动快照') {
    assertSession(db, chatId);
    const snapshot = {
        snapshotId: id('snapshot'),
        chatId,
        branchId: db.activeBranchId,
        sequence: db.sequence,
        label,
        createdAt: now(),
        database: clone(db),
    };
    db.snapshots.push({ snapshotId: snapshot.snapshotId, branchId: snapshot.branchId, sequence: snapshot.sequence, label, createdAt: snapshot.createdAt });
    return snapshot;
}

export function restoreSnapshot(snapshot, expectedChatId) {
    if (!snapshot?.database || snapshot.chatId !== expectedChatId || snapshot.database.chatId !== expectedChatId) {
        throw new Error('快照所属会话不匹配，拒绝恢复');
    }
    return clone(snapshot.database);
}

export function getStats(db, chatId) {
    assertSession(db, chatId);
    return {
        chatId,
        branches: Object.keys(db.branches).length,
        turns: db.ledger.length,
        records: Object.keys(db.records).length,
        journalOperations: db.journal.length,
        pending: db.pending.filter(x => x.status !== 'resolved').length,
        liveStateRecords: Object.keys(db.stateIndex ?? {}).length,
        activeBranchId: db.activeBranchId,
        sequence: db.sequence,
    };
}
