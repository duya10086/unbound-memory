const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;

export function createPendingSnapshotCommit({
    chatId,
    snapshot,
    expectedParentSnapshotId = null,
    expectedParentSequence = 0,
    materializedSnapshotId = null,
    schemaVersion = null,
    parentSession = null,
    branchRevision = 0,
    pendingRevision = 0,
}) {
    if (!isNonEmptyString(chatId) || !snapshot || !isNonEmptyString(snapshot.snapshotId)
        || snapshot.chatId !== chatId || !['base', 'delta'].includes(snapshot.kind)
        || !Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 0
        || !Number.isSafeInteger(snapshot.depth) || snapshot.depth < 0
        || (snapshot.kind === 'base' && snapshot.depth !== 0)
        || (snapshot.kind === 'delta' && snapshot.depth < 1)) {
        throw new TypeError('pending snapshot commit metadata is invalid');
    }
    if (expectedParentSnapshotId != null && !isNonEmptyString(expectedParentSnapshotId)) {
        throw new TypeError('pending snapshot parent ID is invalid');
    }
    if (!Number.isSafeInteger(expectedParentSequence) || expectedParentSequence < 0) {
        throw new TypeError('pending snapshot parent sequence is invalid');
    }
    if (materializedSnapshotId != null && !isNonEmptyString(materializedSnapshotId)) {
        throw new TypeError('materialized snapshot ID is invalid');
    }
    if (expectedParentSnapshotId === snapshot.snapshotId
        || (snapshot.kind === 'delta' && (!expectedParentSnapshotId
            || snapshot.parentSnapshotId !== expectedParentSnapshotId
            || snapshot.parentSequence !== expectedParentSequence))) {
        throw new TypeError('pending snapshot parent relationship is invalid');
    }
    if (!Number.isSafeInteger(branchRevision) || branchRevision < 0
        || !Number.isSafeInteger(pendingRevision) || pendingRevision < 0) {
        throw new TypeError('snapshot projection revision is invalid');
    }
    const database = snapshot.kind === 'base' ? snapshot.database : null;
    const lineage = {
        ownerChatId: chatId,
        snapshotId: snapshot.snapshotId,
        snapshotSequence: snapshot.sequence,
        snapshotDepth: snapshot.depth,
        branchId: snapshot.activeBranchId ?? snapshot.branchId ?? database?.activeBranchId ?? null,
        schemaVersion: schemaVersion ?? database?.schemaVersion ?? null,
        parentSession: parentSession ?? snapshot.parentSession ?? database?.parentSession ?? null,
        materializedSnapshotId: materializedSnapshotId ?? null,
        branchRevision,
        pendingRevision,
    };
    return {
        kind: 'pending_snapshot_commit',
        chatId,
        snapshotId: snapshot.snapshotId,
        expectedParentSnapshotId,
        expectedParentSequence,
        snapshotKind: snapshot.kind,
        sequence: snapshot.sequence,
        createdAt: snapshot.createdAt ?? new Date().toISOString(),
        lineage,
    };
}

export function resolvePendingSnapshotCommit(marker, lineage, chatId) {
    if (!marker || marker.kind !== 'pending_snapshot_commit'
        || marker.chatId !== chatId || !isNonEmptyString(marker.snapshotId)
        || !Number.isSafeInteger(marker.sequence) || marker.sequence < 0
        || !['base', 'delta'].includes(marker.snapshotKind)
        || (marker.snapshotKind === 'delta' && !isNonEmptyString(marker.expectedParentSnapshotId))
        || marker.expectedParentSnapshotId === marker.snapshotId
        || !Number.isSafeInteger(marker.expectedParentSequence) || marker.expectedParentSequence < 0
        || !marker.lineage || marker.lineage.ownerChatId !== chatId
        || marker.lineage.snapshotId !== marker.snapshotId
        || marker.lineage.snapshotSequence !== marker.sequence
        || !Number.isSafeInteger(marker.lineage.snapshotDepth)
        || marker.lineage.snapshotDepth < (marker.snapshotKind === 'base' ? 0 : 1)
        || (marker.snapshotKind === 'base' && marker.lineage.snapshotDepth !== 0)
        || !isNonEmptyString(marker.lineage.branchId)
        || (marker.lineage.materializedSnapshotId != null
            && !isNonEmptyString(marker.lineage.materializedSnapshotId))
        || !Number.isSafeInteger(marker.lineage.branchRevision) || marker.lineage.branchRevision < 0
        || !Number.isSafeInteger(marker.lineage.pendingRevision) || marker.lineage.pendingRevision < 0) {
        throw new Error('待恢复的快照提交标记无效或会话归属不匹配');
    }
    const currentSnapshotId = lineage?.snapshotId ?? null;
    if (currentSnapshotId === marker.snapshotId) {
        return { action: 'clear', lineage };
    }
    if (currentSnapshotId !== marker.expectedParentSnapshotId
        || (currentSnapshotId != null && lineage?.snapshotSequence != null
            && lineage.snapshotSequence !== marker.expectedParentSequence)) {
        return { action: 'conflict', lineage };
    }
    return { action: 'promote', lineage: marker.lineage };
}

export function needsSnapshotReconstruction(lineage, stored, chatId) {
    if (!lineage?.snapshotId) return false;
    if (!stored || stored.chatId !== chatId) return true;
    if ((stored.sequence ?? 0) < (lineage.snapshotSequence ?? 0)) return true;
    // New-format metadata tracks which immutable snapshot the materialized DB
    // represents. This catches same-sequence changes such as pending reviews
    // and branch selection, which the legacy sequence comparison cannot see.
    if (Object.hasOwn(lineage, 'materializedSnapshotId')
        && lineage.materializedSnapshotId !== lineage.snapshotId) return true;
    return false;
}

export async function commitSnapshotWithRecovery({
    snapshot,
    marker,
    materialize = false,
    writeMaterialized,
    writeSnapshotAndMarker,
    commitMetadata,
    clearMarker,
    fallbackMaterializeOnFailure = false,
}) {
    if (materialize) await writeMaterialized(snapshot);
    try {
        await writeSnapshotAndMarker(snapshot, marker);
        await commitMetadata(marker.lineage);
    } catch (error) {
        // Preserve the previous adapter's durability fallback if the snapshot
        // transaction itself fails. A durable materialized DB can still be
        // loaded even when its inheritance checkpoint must be retried.
        if (!materialize && fallbackMaterializeOnFailure) {
            try {
                await writeMaterialized(snapshot);
            } catch (fallbackError) {
                if (error && typeof error === 'object') error.fallbackError = fallbackError;
            }
        }
        throw error;
    }
    // Metadata is already the commit point. A leftover marker is harmless:
    // recovery recognizes the matching snapshot ID and removes it later.
    try {
        await clearMarker(marker.snapshotId);
    } catch {
        // Deliberately retain the committed marker for idempotent cleanup.
    }
    return marker.lineage;
}

export async function recoverPendingSnapshotCommit({
    marker,
    lineage,
    chatId,
    readSnapshot,
    reconstructSnapshot,
    commitMetadata,
    clearMarker,
    isAncestor,
}) {
    const decision = resolvePendingSnapshotCommit(marker, lineage, chatId);
    if (decision.action === 'clear') {
        try { await clearMarker(marker.snapshotId); } catch { /* retry cleanup on next pass */ }
        return { action: 'clear', lineage };
    }
    if (decision.action === 'conflict') {
        if (lineage?.snapshotId && await isAncestor(marker.snapshotId, lineage.snapshotId)) {
            try { await clearMarker(marker.snapshotId); } catch { /* retry cleanup on next pass */ }
            return { action: 'stale', lineage };
        }
        throw new Error('待恢复快照与当前会话元数据不属于同一提交链；已停止自动覆盖。');
    }

    const snapshot = await readSnapshot(marker.snapshotId);
    if (!snapshot || snapshot.snapshotId !== marker.snapshotId
        || snapshot.chatId !== chatId || snapshot.sequence !== marker.sequence
        || snapshot.kind !== marker.snapshotKind
        || snapshot.depth !== marker.lineage.snapshotDepth
        || (marker.snapshotKind === 'delta'
            && (snapshot.parentSnapshotId !== marker.expectedParentSnapshotId
                || snapshot.parentSequence !== marker.expectedParentSequence))) {
        throw new Error('待恢复快照缺失或会话/序列校验失败；已保留恢复标记。');
    }
    const restored = await reconstructSnapshot(marker.snapshotId);
    if (restored.chatId !== chatId || restored.sequence !== marker.sequence) {
        throw new Error('待恢复快照重建结果不匹配；已保留恢复标记。');
    }
    await commitMetadata(marker.lineage);
    try { await clearMarker(marker.snapshotId); } catch { /* matching metadata makes retry safe */ }
    return { action: 'promote', lineage: marker.lineage, database: restored };
}
