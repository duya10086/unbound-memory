export const MEMORY_SCHEMA_VERSION = 1;
export const RECORD_TYPES = new Set(['event', 'entity', 'relation', 'knowledge', 'item', 'clue', 'state', 'goal', 'archive']);
export const TRUTH_STATUSES = new Set(['confirmed', 'disputed', 'rumor', 'hypothesis', 'plan', 'false', 'unknown']);
export const VISIBILITIES = new Set(['author_only', 'reader_known', 'character_scoped', 'system_only']);
export const KNOWLEDGE_STATUSES = new Set(['observed', 'told', 'inferred', 'guessed', 'concealed', 'unknown_to_subject', 'not_applicable']);
export const ACTOR_CONTROLS = new Set(['user_directed', 'ai_authored', 'world_autonomous', 'unknown']);

const now = () => new Date().toISOString();
const clone = (v) => structuredClone(v);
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
        sourceRevisions: [],
    };
}

/**
 * Validate an imported database before it can replace the active chat.
 * The validator is structural and intentionally does not reinterpret memory semantics.
 */
export function validateDatabaseForImport(value, {
    maxBranches = 1000,
    maxLedgerEntries = 250_000,
    maxJournalEntries = 250_000,
    maxRecords = 100_000,
    maxPending = 50_000,
} = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('记忆导入文件必须是 JSON 对象。');
    if (typeof value.chatId !== 'string' || !value.chatId.trim() || value.chatId.length > 512) throw new TypeError('记忆库缺少有效的来源会话 ID。');
    if (value.schemaVersion != null && (!Number.isSafeInteger(value.schemaVersion) || value.schemaVersion < 1 || value.schemaVersion > MEMORY_SCHEMA_VERSION)) {
        throw new Error('记忆库版本不受支持：' + value.schemaVersion);
    }
    const objectLike = item => item && typeof item === 'object' && !Array.isArray(item);
    if (!objectLike(value.branches) || !objectLike(value.records)) throw new Error('记忆库缺少 branches 或 records 对象。');
    for (const [name, rows, limit] of [
        ['ledger', value.ledger, maxLedgerEntries],
        ['journal', value.journal, maxJournalEntries],
        ['pending', value.pending ?? [], maxPending],
        ['snapshots', value.snapshots ?? [], maxJournalEntries],
        ['sourceRevisions', value.sourceRevisions ?? [], maxJournalEntries],
    ]) {
        if (!Array.isArray(rows) || rows.length > limit) throw new Error('记忆库 ' + name + ' 数据格式错误或数量超过限制。');
    }
    const branchIds = Object.keys(value.branches);
    if (!branchIds.length || branchIds.length > maxBranches) throw new Error('记忆库分支数量无效。');
    if (typeof value.activeBranchId !== 'string' || !Object.hasOwn(value.branches, value.activeBranchId)) {
        throw new Error('记忆库当前分支不存在。');
    }
    const sequence = value.sequence ?? 0;
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('记忆库 sequence 必须是非负安全整数。');
    for (const [id, branch] of Object.entries(value.branches)) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !objectLike(branch) || branch.id !== id) {
            throw new Error('记忆库包含无效分支：' + id);
        }
        if (branch.parentId != null && (typeof branch.parentId !== 'string' || !Object.hasOwn(value.branches, branch.parentId))) {
            throw new Error('分支 ' + id + ' 的父分支不存在。');
        }
        if (!Number.isSafeInteger(branch.forkSequence ?? 0) || (branch.forkSequence ?? 0) < 0 || (branch.forkSequence ?? 0) > sequence) {
            throw new Error('分支 ' + id + ' 的 forkSequence 无效。');
        }
    }
    for (const id of branchIds) {
        const seen = new Set();
        let cursor = id;
        while (cursor != null) {
            if (seen.has(cursor)) throw new Error('记忆库分支关系存在循环。');
            seen.add(cursor);
            cursor = value.branches[cursor]?.parentId ?? null;
        }
    }
    for (const [index, turn] of value.ledger.entries()) {
        if (!objectLike(turn) || !['user', 'assistant', 'system', 'tool'].includes(turn.role)
            || !Number.isSafeInteger(turn.seq) || turn.seq < 1 || turn.seq > sequence
            || !Object.hasOwn(value.branches, turn.branchId ?? value.activeBranchId)) {
            throw new Error('记忆库场记第 ' + (index + 1) + ' 项无效。');
        }
    }
    for (const [index, entry] of value.journal.entries()) {
        if (!objectLike(entry) || !Number.isSafeInteger(entry.seq) || entry.seq < 1 || entry.seq > sequence
            || !Object.hasOwn(value.branches, entry.branchId) || !objectLike(entry.operation)) {
            throw new Error('记忆库操作日志第 ' + (index + 1) + ' 项无效。');
        }
    }
    const recordIds = Object.keys(value.records);
    if (recordIds.length > maxRecords) throw new Error('记忆库记录数量超过限制。');
    for (const [id, record] of Object.entries(value.records)) {
        if (!objectLike(record) || record.recordId !== id || !RECORD_TYPES.has(record.recordType)
            || typeof record.proposition !== 'string' || !record.proposition.trim() || record.proposition.length > 2000
            || !Object.hasOwn(value.branches, record.branchId)) {
            throw new Error('记忆库包含无效记录：' + id);
        }
        if (record.seq != null && (!Number.isSafeInteger(record.seq) || record.seq < 1 || record.seq > sequence)) {
            throw new Error('记忆记录 ' + id + ' 的序号无效。');
        }
        if (record.visibility != null && !VISIBILITIES.has(record.visibility)) throw new Error('记忆记录 ' + id + ' 的可见范围无效。');
        if (record.visibility === 'character_scoped' && !record.subjectId) throw new Error('记忆记录 ' + id + ' 缺少认知主体。');
        if (record.truthStatus != null && !TRUTH_STATUSES.has(record.truthStatus)) throw new Error('记忆记录 ' + id + ' 的事实状态无效。');
        if (record.knowledgeStatus != null && !KNOWLEDGE_STATUSES.has(record.knowledgeStatus)) throw new Error('记忆记录 ' + id + ' 的认知状态无效。');
        if (record.actorControl != null && !ACTOR_CONTROLS.has(record.actorControl)) throw new Error('记忆记录 ' + id + ' 的行动控制标记无效。');
        if (record.confidence != null && (typeof record.confidence !== 'number' || record.confidence < 0 || record.confidence > 1)) {
            throw new Error('记忆记录 ' + id + ' 的置信度无效。');
        }
    }
    const imported = clone(value);
    imported.schemaVersion = MEMORY_SCHEMA_VERSION;
    imported.pending ??= [];
    imported.snapshots ??= [];
    imported.sourceRevisions ??= [];
    imported.stateIndex ??= {};
    imported.stateIndexBranchId ??= imported.activeBranchId;
    if (!objectLike(imported.stateIndex)) throw new Error('记忆库 stateIndex 必须是对象。');
    return imported;
}

/**
 * Replace one chat database with an imported backup and persist it as one
 * recoverable operation. The live object identity is retained for listeners.
 */
export async function replaceDatabaseWithImport(currentDb, sourceValue, targetChatId, persist) {
    if (!currentDb || currentDb.chatId !== targetChatId) throw new Error('当前记忆库与导入目标会话不匹配。');
    if (typeof persist !== 'function') throw new TypeError('导入操作需要持久化回调。');
    const source = validateDatabaseForImport(sourceValue);
    const inherited = source.chatId !== targetChatId;
    const candidate = inherited ? forkSession(source, source.chatId, targetChatId) : source;
    // The live-state index is a projection, not an authority. Rebuild it from
    // validated records so stale/corrupt exported projections cannot be restored.
    rebuildStateIndex(candidate, targetChatId, candidate.activeBranchId);
    const before = clone(currentDb);
    for (const key of Object.keys(currentDb)) delete currentDb[key];
    Object.assign(currentDb, candidate);
    try {
        await persist();
    } catch (error) {
        for (const key of Object.keys(currentDb)) delete currentDb[key];
        Object.assign(currentDb, before);
        throw error;
    }
    return { sourceChatId: source.chatId, inherited };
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

function appendJournal(db, branchId, operation, source = {}) {
    const opId = operation.opId ?? id('op');
    if (db.journal.some(x => x.opId === opId)) return { duplicate: true, opId };
    const entry = {
        seq: ++db.sequence,
        opId,
        branchId,
        operation: clone(operation),
        source: clone(source),
        createdAt: now(),
    };
    db.journal.push(entry);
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
    for (const op of operations) {
        if (!op || typeof op.op !== 'string') { results.push({ ok: false, error: 'invalid operation' }); continue; }
        try {
            if (op.op === 'add_record' || op.op === 'supersede_record') {
                const data = clone(op.data ?? {});
                validateRecord(data);
                const recordId = data.recordId ?? id('rec');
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
                if (op.op === 'supersede_record') {
                    const prior = db.records[data.supersedes];
                    if (!prior) throw new Error(`superseded record not found: ${data.supersedes}`);
                    record.supersedes = prior.recordId;
                    record.logicalId = prior.logicalId;
                }
                const journalResult = appendJournal(db, branchId, { ...op, data: record }, context.source ?? {});
                if (!journalResult.duplicate) { record.seq = journalResult.seq; db.records[recordId] = record; }
                results.push({ ok: true, ...journalResult, recordId });
            } else if (op.op === 'retract_record') {
                const target = db.records[op.recordId];
                if (!target) throw new Error(`record not found: ${op.recordId}`);
                const journalResult = appendJournal(db, branchId, op, context.source ?? {});
                if (!journalResult.duplicate) {
                    const tombstoneId = id('retract');
                    db.records[tombstoneId] = {
                        recordId: tombstoneId, logicalId: target.logicalId, recordType: target.recordType,
                        proposition: `撤销：${target.proposition}`, truthStatus: 'unknown', visibility: 'system_only',
                        confidence: 1,
                        sourceRefs: [
                            ...(target.sourceRefs ?? []),
                            ...(Number.isInteger(context.source?.messageIndex) ? [{
                                chatId: context.source.chatId ?? chatId,
                                messageIndex: context.source.messageIndex,
                                swipeId: context.source.swipeId ?? null,
                                contentHash: context.source.contentHash ?? null,
                            }] : []),
                        ],
                        branchId, chatId,
                        retracts: target.recordId, seq: journalResult.seq, createdAt: now(), retracted: true,
                    };
                }
                results.push({ ok: true, ...journalResult, retracted: op.recordId });
            } else if (op.op === 'append_archive') {
                const archiveData = clone(op.data ?? {});
                if (typeof archiveData.proposition !== 'string' || !archiveData.proposition.trim() || archiveData.proposition.length > 2000) throw new Error('archive proposition is required and must be <= 2000 characters');
                const archive = { ...archiveData, recordId: id('archive'), logicalId: id('archive_logical'), recordType: 'archive', branchId, chatId, truthStatus: 'confirmed', visibility: 'author_only', confidence: 1, sourceRefs: context.source ? [{ chatId: context.source.chatId, messageIndex: context.source.messageIndex ?? null, swipeId: context.source.swipeId ?? null, contentHash: context.source.contentHash ?? null }] : [], createdAt: now() };
                const journalResult = appendJournal(db, branchId, { op: 'append_archive', data: archive }, context.source ?? {});
                if (!journalResult.duplicate) { archive.seq = journalResult.seq; db.records[archive.recordId] = archive; }
                results.push({ ok: true, ...journalResult, recordId: archive.recordId });
            } else {
                throw new Error(`unsupported operation: ${op.op}`);
            }
        } catch (error) {
            results.push({ ok: false, error: error.message, operation: op.op });
        }
    }
    rebuildStateIndex(db, chatId, branchId);
    return results;
}

/**
 * Apply a batch as one logical commit. The working copy is discarded if any
 * operation fails, so callers never persist a partially applied batch.
 */
export function applyOperationsAtomic(db, chatId, operations, context = {}) {
    assertSession(db, chatId);
    if (!Array.isArray(operations)) throw new TypeError('operations must be an array');
    if (operations.length > 20) throw new TypeError('too many operations in one commit');

    const working = clone(db);
    const results = applyOperations(working, chatId, operations, context);
    if (results.some(result => !result.ok)) {
        return results.map(result => result.ok
            ? { ...result, ok: false, batchAborted: true, error: 'batch aborted because another operation failed' }
            : { ...result, batchAborted: true });
    }

    for (const key of Object.keys(db)) delete db[key];
    Object.assign(db, working);
    return results.map(result => ({ ...result, committed: true }));
}

function branchPath(db, branchId) {
    const path = [];
    let current = db.branches[branchId];
    if (!current) throw new Error(`unknown branch: ${branchId}`);
    while (current) {
        path.unshift(current);
        current = current.parentId ? db.branches[current.parentId] : null;
    }
    return path;
}

function visibleAtBranch(db, record, branchId) {
    const path = branchPath(db, branchId);
    const own = path.findIndex(x => x.id === record.branchId);
    if (own < 0) return false;
    if (own === path.length - 1) return true;
    const child = path[own + 1];
    const sourceSeq = record.seq ?? db.journal.find(x => x.operation?.data?.recordId === record.recordId)?.seq ?? 0;
    return sourceSeq <= child.forkSequence;
}

export function rebuildStateIndex(db, chatId, branchId = db.activeBranchId) {
    assertSession(db, chatId);
    const retracted = new Set(Object.values(db.records)
        .filter(r => r.retracted && visibleAtBranch(db, r, branchId))
        .map(r => r.retracts));
    const latest = new Map();
    for (const record of Object.values(db.records)) {
        if (record.recordType !== 'state' || record.retracted || retracted.has(record.recordId)) continue;
        if (!visibleAtBranch(db, record, branchId)) continue;
        const previous = latest.get(record.logicalId);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(record.logicalId, record);
    }
    db.stateIndex = Object.fromEntries([...latest.entries()].map(([key, value]) => [key, clone(value)]));
    db.stateIndexBranchId = branchId;
    return clone(db.stateIndex);
}

export function getLiveState(db, chatId, branchId = db.activeBranchId, options = {}) {
    assertSession(db, chatId);
    if (typeof options.isSourceValid === 'function') {
        const validRecords = Object.values(db.records).filter(record =>
            visibleAtBranch(db, record, branchId) && options.isSourceValid(record));
        const retracted = new Set(validRecords.filter(record => record.retracted).map(record => record.retracts));
        const latest = new Map();
        for (const record of validRecords) {
            if (record.recordType !== 'state' || record.retracted || retracted.has(record.recordId)) continue;
            const previous = latest.get(record.logicalId);
            if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(record.logicalId, record);
        }
        return [...latest.values()].map(clone);
    }
    if (db.stateIndexBranchId !== branchId) rebuildStateIndex(db, chatId, branchId);
    return Object.values(db.stateIndex ?? {}).map(clone);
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
    db.updatedAt = now();
    rebuildStateIndex(db, chatId, newId);
    return clone(db.branches[newId]);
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

export function retrieve(db, chatId, query, options = {}) {
    assertSession(db, chatId);
    const branchId = options.branchId ?? db.activeBranchId;
    const audience = options.audience ?? 'author';
    const povCharacterId = options.povCharacterId ?? null;
    const topK = Math.max(1, Math.min(options.topK ?? 12, 100));
    const requireTextMatchTypes = new Set(options.requireTextMatchTypes ?? []);
    const terms = new Set(tokenize(query));
    const contextTerms = new Set(tokenize(options.contextQuery ?? ''));
    const isSourceValid = typeof options.isSourceValid === 'function' ? options.isSourceValid : () => true;
    const retracted = new Set(Object.values(db.records)
        .filter(r => r.retracted && visibleAtBranch(db, r, branchId) && isSourceValid(r))
        .map(r => r.retracts));
    const latest = new Map();
    for (const record of Object.values(db.records)) {
        if (!visibleAtBranch(db, record, branchId) || !isSourceValid(record)) continue;
        if (record.retracted || retracted.has(record.recordId)) continue;
        if (record.visibility === 'system_only') continue;
        if (audience !== 'author' && record.visibility === 'author_only') continue;
        if (record.visibility === 'character_scoped' && audience !== 'author' && record.subjectId !== povCharacterId) continue;
        const previous = latest.get(record.logicalId);
        if (!previous || (record.seq ?? 0) > (previous.seq ?? 0)) latest.set(record.logicalId, record);
    }
    const ranked = [...latest.values()].map(record => {
        const haystack = tokenize([record.proposition, record.tags?.join(' '), record.subjectId, record.objectId].join(' '));
        const haystackTerms = new Set(haystack);
        const primaryOverlap = [...terms].filter(term => haystackTerms.has(term)).length;
        const contextOverlap = [...contextTerms].filter(term => haystackTerms.has(term)).length;
        const exactSubject = options.entityIds?.includes(record.subjectId) || options.entityIds?.includes(record.objectId) ? 4 : 0;
        const typeBoost = options.recordTypes?.includes(record.recordType) ? 2 : 0;
        const recency = Math.max(0, 1 - (Date.now() - Date.parse(record.createdAt ?? now())) / (1000 * 60 * 60 * 24 * 30));
        const entityMatched = exactSubject > 0;
        const matched = primaryOverlap > 0 || contextOverlap > 0 || entityMatched || typeBoost > 0;
        const textMatched = primaryOverlap > 0 || contextOverlap > 0;
        // Normalize by query length: a long preceding assistant passage must not
        // overwhelm a short but explicit latest user turn merely by containing
        // many more words. Current-turn evidence has the stronger coefficient.
        const primaryRelevance = primaryOverlap / Math.max(1, terms.size);
        const contextRelevance = contextOverlap / Math.max(1, contextTerms.size);
        const score = primaryRelevance * 2 + contextRelevance * 0.6 + exactSubject + typeBoost + recency * 0.25;
        return { record, matched, textMatched, entityMatched, score };
    }).filter(x => ((terms.size === 0 && contextTerms.size === 0) || x.matched) &&
        (!options.requireEntityMatch || x.entityMatched) &&
        (!options.requiredRecordType || x.record.recordType === options.requiredRecordType) &&
        (!options.requireTextMatch || x.textMatched) &&
        (!requireTextMatchTypes.has(x.record.recordType) || x.textMatched))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
    return ranked.map(x => ({ ...x.record, retrievalScore: Number(x.score.toFixed(3)) }));
}

/**
 * Expand a direct contextual retrieval through the people and objects it finds.
 * This is deterministic local retrieval: it adds related records without an AI
 * classification call, while retaining direct lexical matches in the final set.
 */
export function retrieveWithEntityExpansion(db, chatId, query, options = {}) {
    const topK = Math.max(1, Math.min(options.topK ?? 12, 100));
    const seedTopK = Math.min(topK, Math.max(4, Math.ceil(topK / 2)));
    const seeds = retrieve(db, chatId, query, {
        ...options,
        requireTextMatchTypes: [...new Set([...(options.requireTextMatchTypes ?? []), 'clue'])],
        topK: seedTopK,
    });
    const entityIds = [...new Set(seeds.flatMap(record => [record.subjectId, record.objectId])
        .filter(value => typeof value === 'string' && value.trim()))];
    const entityPairs = seeds
        .filter(record => typeof record.subjectId === 'string' && record.subjectId.trim() &&
            typeof record.objectId === 'string' && record.objectId.trim())
        .map(record => [record.subjectId, record.objectId]);

    if (!entityIds.length) return retrieve(db, chatId, query, { ...options, topK });

    const expanded = retrieve(db, chatId, query, {
        ...options,
        entityIds,
        requireTextMatchTypes: [...new Set([...(options.requireTextMatchTypes ?? []), 'clue'])],
        topK: Math.min(100, topK * 2),
    });

    // Reserve a small number of durable records for entities found in direct
    // contextual matches. This avoids letting a long run of ordinary events
    // crowd every goal, relationship stage, or clue out of the final context.
    // These are historical records, not proof that a goal or relationship is
    // still active; the model must interpret their time and surrounding facts.
    const durableLimits = { goal: 2, relation: 3, clue: 2 };
    const durable = Object.entries(durableLimits).flatMap(([recordType, limit]) =>
        retrieve(db, chatId, recordType === 'clue' ? query : '', {
            ...options,
            entityIds,
            recordTypes: [recordType],
            requiredRecordType: recordType,
            requireEntityMatch: true,
            // Clues are dormant until the current turn or nearby scene context
            // provides a textual connection; goals and relationship history
            // remain a small amount of character background.
            ...(recordType === 'clue' ? { requireTextMatch: true } : {}),
            topK: recordType === 'relation' ? Math.min(100, topK * 8) : limit,
        })
    );

    const merged = new Map();
    for (const record of [...seeds, ...durable, ...expanded]) {
        const previous = merged.get(record.recordId);
        if (!previous || (record.retrievalScore ?? 0) > (previous.retrievalScore ?? 0)) {
            merged.set(record.recordId, record);
        }
    }

    const ranked = [...merged.values()]
        .sort((a, b) => (b.retrievalScore ?? 0) - (a.retrievalScore ?? 0));
    const selected = new Map();
    const seedRecordIds = new Set(seeds.map(record => record.recordId));
    const activePairRelationIds = entityPairs.length
        ? new Set(ranked.filter(record =>
            record.recordType === 'relation' && entityPairs.some(([left, right]) =>
                (record.subjectId === left && record.objectId === right) ||
                (record.subjectId === right && record.objectId === left))
        ).map(record => record.recordId))
        : new Set();
    const add = record => {
        if (record && !selected.has(record.recordId) && selected.size < topK) {
            selected.set(record.recordId, record);
        }
    };

    // Direct contextual hits remain protected before associative expansion.
    for (const record of seeds.sort((a, b) => (b.retrievalScore ?? 0) - (a.retrievalScore ?? 0))) add(record);

    // Keep durable records tied to the discovered entities, with bounded
    // per-type space so no one category can monopolize the memory budget.
    for (const [recordType, limit] of Object.entries(durableLimits)) {
        const matches = ranked.filter(record =>
            record.recordType === recordType &&
            (entityIds.includes(record.subjectId) || entityIds.includes(record.objectId))
        );
        const pairMatches = recordType === 'relation' && entityPairs.length
            ? matches.filter(record => entityPairs.some(([left, right]) =>
                (record.subjectId === left && record.objectId === right) ||
                (record.subjectId === right && record.objectId === left)))
            : [];
        // If the active scene establishes a specific pair, prefer that pair's
        // relationship history and do not fill the reserved slots with another
        // relationship belonging to only one of the same characters.
        const preferred = pairMatches.length ? pairMatches : matches;
        for (const record of preferred.slice(0, limit)) add(record);
    }

    for (const record of ranked) {
        if (record.recordType === 'relation' && activePairRelationIds.size &&
            !activePairRelationIds.has(record.recordId) && !seedRecordIds.has(record.recordId)) continue;
        add(record);
    }
    return [...selected.values()];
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
