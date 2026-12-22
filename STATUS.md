# Repository status

Product: **无界·创作工具箱**
Target host: **SillyTavern 1.19.1**
Current version: **0.4.0-beta**

## Current implementation

- Existing memory engine remains in `index.js` and `memory-core.js`.
- Per-chat IndexedDB storage, chat lineage, immutable base/delta snapshots, branches, rollback, pending increments, and export/import remain in place.
- Memory protocol parsing, prompt injection, and protocol sanitization remain connected to the Chat Completion prompt lifecycle.
- Local raw-history retrieval is connected to the same prompt lifecycle: it searches the already-loaded SillyTavern chat array with bounded lexical matching, runtime-only per-message clean-text/token caching, and edit/swipe cache invalidation. It does not use a separate AI endpoint, embeddings, network requests, or a persistent raw-text index.
- GitHub resource center is mounted in the main panel. It supports catalog browsing, search, type filtering, downloads, SHA-256 verification, and personal-resource uploads.
- Platform adapter registry exists, and the SillyTavern 1.19.1 adapter exposes native character-card and preset import operations.
- Preset and character-card JSON/PNG parsers exist and preserve source fields.
- Specialized prompt projections now resolve only explicit provenance targets from a cached branch-visible record index. Historical knowledge transfers and evidence can retain their exact source plus later revision/retraction markers even when the source is outside top-K retrieval; invalidated sources and their retraction markers remain excluded. Generic retrieval stays bounded to the original top-K result.
- Chat-source changes now create explicit pending reviews. Before prompt injection, the plugin scans branch-visible provenance only while such a review is unresolved, withholds records sourced at or after an edited message, and recursively withholds records that explicitly depend on them. The separately injected live-state projection uses the same filter. SillyTavern 1.19.1 event payloads are handled by event type: committed edits use the emitted message index; message deletion is treated as unknown-index because the host emits the post-deletion chat length, so chat-sourced records are conservatively withheld; swipe selection invalidates only records from non-active swipes at that message; swipe deletion invalidates only the exact deleted message/swipe branch. MESSAGE_UPDATED is not used as a source-change trigger because the host also emits it when editing is cancelled. Persisted records and historical knowledge-transfer records are not deleted or rewritten.

## Important boundaries

- `core/module-manager.js` is integrated into the main entrypoint. The memory engine and GitHub resource center are separate lifecycle modules with persisted, independent enable/disable controls. Preset/character parsers and adapters are not yet independent lifecycle modules.
- Disabling the memory engine unbinds automatic capture/injection events and hides its workspace; re-enabling reloads the currently active chat before showing the workspace. The resource center can be stopped/restarted independently.
- The second host application has not yet been identified in this development context; no dedicated adapter has been claimed.
- Preset import depends on the current SillyTavern API type and the host's native save endpoint. The supported API ID list still needs source-level confirmation and real-instance testing.
- Native character-card and preset imports have automated contract tests, but have not yet passed live installation testing in the user's SillyTavern 1.19.1 instance.
- Memory capture/injection currently covers Chat Completion only; Text Completion and other request paths are not covered.
- Structured memory and raw-history retrieval both currently use local lexical matching. Raw history is scanned on demand (bounded to 1,800 recent messages by default) and cached in memory only; there is no persistent chunk index, embedding, or reranking pipeline.
- PNG compressed iTXt metadata and broader third-party preset compatibility remain incomplete.

## Data preservation

- Do not change the IndexedDB database name, namespace, per-chat key, or chat metadata lineage format without an explicit migration plan.
- Never clear browser site data during an upgrade; that can delete the local IndexedDB memory store.
- Keep raw source material and structured memory separate when adding historical retrieval.
- New modules must be independently disableable and must not mutate another module's data directly.
- Resource uploads must remain restricted to `user-modifications/`; they must never overwrite `official/`.
- Keep imported resource contents as data; never execute scripts embedded in resource files.
- GitHub write tokens must not be committed or persisted in extension settings/localStorage.

## Next P0 work

Completed in the current draft stack:
1. Main-entrypoint and storage lifecycle source audit, including async chat-scope guards.
2. Module manager integration for the memory engine and resource center, with startup failure isolation and reverse-order shutdown.
3. Resource upload content validation, catalog preflight, safe rollback attempts, repository URL normalization, and native import failure tests.
4. README and STATUS reconciled with current implementation boundaries, including persisted module toggles.

Deferred until the user can run the final host test:
5. SillyTavern 1.19.1 install/import acceptance.
6. Live edit/delete/swipe-selection/swipe-deletion regression tests. Source payload semantics have been checked against 1.19.1 source, but runtime event timing remains unverified.

## CI and validation

- CI runs `npm test` and `npm run check`.
- Latest full code validation: workflow run [51128541757](https://github.com/duya10086/unbound-memory/actions/runs/51128541757), 249 tests passed, 0 failed; `npm run check` succeeded.
- Validation-only PR #104 was closed without merging. The maintained implementation remains draft PR #24.
- The latest validation includes lifecycle generation guards, active event draining, independent module toggles, coalesced module start/stop, resource upload rollback tests, and cached prompt projection indexes.
- CI success is not equivalent to live host compatibility or user-data migration acceptance.

## AI 接口依赖政策

本项目不提供、也不要求用户单独配置第二套 AI 接口。不得引入需要独立 API Key、独立模型服务、额外模型额度或后台独立模型请求才能运行的模块。

允许的实现方式：
- 本地规则、状态机、索引、关键词检索和确定性算法。
- 使用 SillyTavern 当前会话已经配置的主模型，但必须走宿主正常生成流程，不得私自另发模型请求。
- 将 AI 辅助能力设计为可选增强；关闭后核心功能仍须完整可用，且不得要求用户配置另一套接口。

模块处理原则：
- 记忆、原始历史检索、人物档案与关系、人物状态演化、世界模拟、剧情导演均保留为产品方向。
- 摘要、向量化、重排序、人物分析、事件生成等若依赖独立 AI 服务，则不采用该依赖；优先改成本地实现或复用主模型的正常会话流程。
- 不因移除独立 AI 接口而删除上述模块的核心功能。
- GitHub REST API 仅用于资源目录、下载、上传和版本检查，不属于 AI 接口。

当前代码审计：主入口中的网络请求命中为 GitHub 版本检查；memory-core.js 与 protocol.js 未发现独立 AI 请求调用。该结论仅针对当前仓库代码，不代表未来模块已实现。

- Branch-lineage source-invalidation regression tests passed in GitHub Actions via validation-only PR #26: `npm test` and `npm run check` both succeeded on commit 9a62afcac5e9c945b485c2e7edbdf473feb321e6.

- Linear dependency traversal and per-revision invalidation caching passed full GitHub Actions validation on commit bf4ff52ae16f3fb501e6bb8e389d684b7e467312 via validation-only PR #27; `npm test` and `npm run check` both succeeded.

- Orphaned memory increments are restored only if the exact current message content hash and swipe identity still match the captured source; missing or changed source metadata fails closed.

- Orphan restoration source-identity checks passed in GitHub Actions via validation-only PR #28 on commit af7403127b2ef1b517853d8c32a8b0480bb2e607; `npm test` and `npm run check` both succeeded.


## Latest projection audit (2026-12-22)

- The prompt path previously passed only top-K retrieved records into specialized relationship/knowledge/event projections. This could omit an explicitly referenced source record or its later retraction marker, even though the specialized projection functions themselves handled those records correctly when supplied.
- Added branch-visible provenance expansion for explicit `sourceRefs.recordId` links. The expansion includes the exact referenced record and all visible revisions sharing its logical ID, so cross-type supersession and later retraction remain visible to projection logic.
- Generic retrieval remains bounded to the original retrieved set; only specialized projections receive linked context. Branch-visible lookup maps are cached by branch and journal revision rather than rebuilt on every prompt.
- Source-invalidated records and retraction markers for invalidated sources are excluded from the expansion, preventing the projection path from bypassing permanent source invalidation.
- Regression tests cover historical knowledge transfer after source retraction, cross-type revisions, irrelevant-record exclusion, branch-visible input isolation, and invalidation filtering.
- Full stacked validation passed via validation-only PR #29, commit `c98976203c1cb0675d56ce00c4caf68dbf2aa05f`, workflow run `51006959132`: both `npm test` and `npm run check` succeeded. PR #29 is temporary and must not be merged.
- The maintained implementation remains draft PR #24, not merged. Live SillyTavern 1.19.1 verification remains outstanding.


## Branch projection audit (2026-12-22)

- Added integration coverage for parent writes after child forks, cross-type supersession on child branches, rollback to a parent/child sequence boundary, and sibling-isolated retractions.
- Found and fixed a state-index invalidation gap: an `add_record` using the logical ID of an existing live state could replace that state in global projections without marking the live state index dirty. The operation now triggers a rebuild when the current branch state index contains that logical ID.
- Added a regression test proving that a cross-type add cannot leave a stale state in `getLiveState()`.
- Full stacked validation passed via validation-only PR #30, commit `52d1d6c1258134fa087b39926419d5c99acf56dc`, workflow run `51009880228`: both `npm test` and `npm run check` succeeded. PR #30 is temporary and must not be merged.
- No merge to main. Live SillyTavern 1.19.1 verification remains outstanding.


## Snapshot and import integrity audit (2026-12-22)

- Snapshot replay now validates unique snapshot IDs, exact parent-pointer linkage, consistent chat identity across a delta chain, monotonic sequence boundaries, optional declared parent sequence, append-entry ranges, record ownership for delta upserts, and base-snapshot metadata consistency. Invalid or incomplete chains fail closed instead of being replayed into a potentially mixed database.
- New delta snapshots persist their declared `parentSequence`. Legacy deltas without that field remain readable; their append boundaries are checked against the actual parent snapshot sequence.
- Import now validates database identity, schema version, sequence, branch graph/cycle safety, active branch, record structure, and ledger/journal ranges before creating a child session. Inherited records may retain their original source chat ID; that is provenance, not a storage-owner mismatch.
- Fixed an import lineage bug: imported databases now force a new full base checkpoint rather than appending to the destination chat's previous snapshot pointer. This prevents a delta from being replayed against an unrelated destination database.
- File reading is asynchronous. Import now captures the target chat and handle before reading and rejects the operation if the active chat changes before the read completes.
- Runtime caches are WeakMap-keyed by database object, so replacing the active database during import/load does not reuse token, source-invalidation, or branch-projection caches from the previous database object.
- Added regression coverage for valid replay, broken parent pointers, cross-session chains, append sequence boundaries, declared parent sequence mismatch, valid session forks, branch cycles, and missing record source identity.
- Full stacked CI passed via validation-only PR #31, commit `c43e28da3ca61a65a97658e6a1fdaeacbe1ccc1a`, workflow run `51034808718`: `npm test` and `npm run check` both succeeded. PR #31 is temporary and must not be merged.
- Maintained implementation remains draft PR #24 and is not merged. Live SillyTavern 1.19.1 recovery/import testing remains outstanding.

- Follow-up integrity checks now also verify that the snapshot object's embedded ID matches the IndexedDB storage key and reject duplicate operation sequence numbers across base and delta nodes. These checks passed the full stacked workflow via validation-only PR #32, commit `1690d38c60f64e1255796b4c327290479654f188`, run `51035070265` (`npm test` and `npm run check`). PR #32 is temporary and must not be merged.


## Record lifecycle and branch-safety audit (2026-12-22)

- `supersede_record` and `retract_record` now reject targets outside the active branch lineage. A branch can no longer mutate a record that exists only on a sibling branch.
- `supersede_record` must target the latest visible, non-retracted version of that logical record. This prevents a stale reference from reviving an older state after a newer version has already been written.
- New records cannot reuse an existing `recordId`, preventing accidental overwrite of historical provenance.
- Repeated retraction of the same record in the same visible lineage is rejected rather than creating redundant tombstones.
- Explicit operation-ID retries remain idempotent and are recognized before record-ID collision checks.
- Added regression tests for sibling-branch mutation, stale supersession, record-ID overwrite, operation retry, and duplicate retraction.
- Full stacked CI passed via temporary validation-only PR #33, commit `46d016b154ec63b5384b0bfb5b17c54ba4064bf7`, run `51036211242`: `npm test` and `npm run check` both succeeded. PR #33 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern branch and rollback testing remains outstanding.


## Async assistant-message capture identity audit (2026-12-22)

- Assistant-message processing now captures the originating chat ID, message object identity, active swipe ID, and normalized message text before asynchronous storage loading.
- After storage loading, all four are rechecked before any turn ledger entry or memory operations are committed. If the chat/message/swipe/text changed, the increment is preserved as an orphaned item and is not applied to the current database.
- When the originating chat ID cannot be established, orphan data is stored under a non-restorable `unknown-chat` scope rather than falling back to whichever chat happens to be active after the async wait.
- Added pure regression tests for chat switch, message object replacement, swipe change, text edit, and missing chat identity.
- Full stacked CI passed via temporary validation-only PR #34, commit `a874b2e3ed9a8e7f4b979acfd6f30fabfbbcb98c`, run `51036527994`: `npm test` and `npm run check` both succeeded. PR #34 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live ST event timing and swipe-switch behavior still require in-app verification.


## Historical knowledge-source revision audit (2026-12-22)

- Knowledge-transfer projections now distinguish a source record that was later superseded from one that was explicitly retracted.
- The transfer keeps the exact historical source proposition and truth status originally communicated to the recipient. A later correction to the sender's belief is surfaced as a revision marker with the latest record ID/type; it does not silently rewrite the recipient's memory or auto-correct their belief.
- Explicit retraction remains a separate status. Retraction does not erase the historical transfer; the prompt marks the source as later retracted.
- Added regression tests for superseded sender knowledge and the distinction between supersession and retraction.
- Full stacked CI passed via temporary validation-only PR #35, commit `79169cc3db6fb2ef7ed7aacd15e51ea0ae97a1ff`, workflow run `51067582737`: both `npm test` and `npm run check` completed successfully. PR #35 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.


## Orphaned increment recovery integrity audit (2026-12-22)

- Fixed a data-loss path in manual orphan recovery: partial success no longer deletes the original orphan payload. Only successfully applied operations are removed; failed operations and malformed blocks remain available in the orphan store.
- Added deterministic operation IDs for orphan retries. If database persistence succeeds but updating the orphan store fails, retrying the stale orphan is idempotent rather than duplicating successful records.
- Normal assistant-message capture now also assigns deterministic operation IDs. Failed operations retain their complete operation payload in pending review details and are saved as a retryable orphan; successful operations are not replayed.
- Repeated failure review entries use stable pending IDs and are updated rather than duplicated.
- Added `modules/orphan-recovery.js` and regression tests for stable retry IDs, failed-operation retention, and missing operation results.
- Full stacked CI passed via temporary validation-only PR #37, commit `cc911504d80288143282e7bb78cd6878214e8430`, workflow run `51068487935`: `npm test` and `npm run check` both succeeded. Temporary validation PRs #36 and #37 are not to be merged.
- Main implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 runtime verification remains outstanding.


## Orphan capture deduplication audit (2026-12-22)

- Repeated host events could previously save the same orphaned assistant increment under a fresh random storage key, creating duplicate recovery cards for identical captured payloads.
- Orphan storage keys are now deterministic across chat, message index, swipe ID, and a SHA-256 hash of the exact parsed operation/block payload. Repeated delivery of the same payload updates one entry; a changed payload remains a separate recovery item.
- Stable operation IDs are derived from the deterministic orphan key, so a repeated capture remains idempotent even if the orphan was partially recovered or a prior store update failed.
- Added regression tests for stable keys and separation across changed payloads/swipes.
- Full stacked CI passed via temporary validation-only PR #38, commit `a6bd3914d7a503c2b191388d13bb4d7033f55f93`, workflow run `51069479809`: `npm test` and `npm run check` both succeeded. PR #38 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.


## Provenance interpretation audit (2026-12-22)

- Specialized relationship, goal, and world-event projections already preserve explicit retracted links as historical references and mark them; unresolved or branch-invisible references remain unresolved. Narrative-pressure generation excludes retracted links rather than treating them as active pressure.
- Tightened the prompt contract: a revoked source may remain as historical context, but must not be treated as current valid evidence; unresolved sources must not be guessed or completed by the model.
- Added a regression test that checks both a retracted historical event reference and a missing reference in the final prompt text.
- Full stacked CI passed via temporary validation-only PR #39, commit `6de0ed87f72296a9ac98af8a69299104e3eb012c`, workflow run `51069760119`: `npm test` and `npm run check` both succeeded. PR #39 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.


## Superseded provenance audit (2026-12-22)

- Added a shared provenance resolver for explicit record-to-record links. It preserves the exact historical target while distinguishing current, superseded, retracted, and unresolved references.
- Character relationship evidence, character-goal links, and world-event links now expose later revisions (latest record ID/type) instead of silently presenting an older target as if it were current. Historical propositions and statuses remain attached to the original referenced record.
- Prompt rendering now labels later revisions explicitly. It does not replace the old proposition with the new one, preserving the history of what the relationship, goal, or event originally depended on.
- Narrative-pressure generation continues to require currently resolved, non-retracted targets; superseded targets that no longer identify the current goal/event do not create stale pressure lines.
- Added regression tests for superseded relationship evidence, goal links, and world-event dependencies. Added the new provenance module to syntax checks.
- Full stacked CI passed via temporary validation-only PR #40, commit `87900b56b673276048ff9122d517b9b9cdf416ce`, workflow run `51070179025`: `npm test` and `npm run check` both succeeded. PR #40 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.


## Recovery inspection UI audit (2026-12-22)

- Failed operations from normal assistant capture were preserved in pending review details, and orphan recovery retained complete operation payloads, but the panel showed only counts/reasons. This made it difficult to inspect what had failed before retrying.
- Added expandable, read-only JSON details to pending review cards and orphan recovery cards. The preview uses `textContent`, not HTML injection, and caps displayed content at 16,000 characters; underlying stored data is not truncated or modified.
- This is inspection only: it does not silently edit or retry operations. Existing explicit recovery action remains unchanged.
- Full stacked CI passed via temporary validation-only PR #41, commit `0f36d7254ccb11453f9acfdd48b01e239c8a03ef`, workflow run `51070423683`: `npm test` and `npm run check` both succeeded. PR #41 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.


## Latest-revision retraction and fork provenance audit (2026-12-22)

- A source could be superseded by a newer logical revision and that newer revision could later be retracted. The retrieval layer correctly did not revive the older version, but provenance labels could still describe the withdrawn revision as the current version.
- The shared provenance resolver now exposes `latestRecordRetracted` and a distinct `superseded_retracted` status. Prompt wording says the later revision was withdrawn and that no usable newer version remains; it does not claim the old source became current again.
- Knowledge-transfer projection now separately exposes `sourceLatestRetracted`, distinguishing retraction of the exact source originally transmitted from retraction of a later sender revision. The recipient's historical belief remains unchanged.
- Added regression coverage for relationship evidence, goal/world-event provenance resolution, knowledge-transfer history, and final prompt wording.
- Added a fork-session snapshot integration test: parent records remain addressable as inherited provenance in the child, child writes use the child chat identity, parent writes made after the fork do not leak into the child, and the inherited reference still resolves after base+delta snapshot replay.
- CI for the latest-revision retraction implementation passed via validation-only PR #42, commit `25d33fab9539bd52fef0ea4e12a22650bfda5c66`, workflow run `51072955603`: `npm test` and `npm run check` both succeeded.
- The additional fork-session snapshot integration test is running in temporary validation-only PR #43 (commit `aa6e38fd509898604868e1bdcec213f9c2c0b4b4`). Do not merge validation PRs.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.

- Full stacked CI for the fork-session snapshot integration test passed via temporary validation-only PR #43, commit `aa6e38fd509898604868e1bdcec213f9c2c0b4b4`, workflow run `51073066419`: `npm test` and `npm run check` both succeeded. PR #43 is now closed.


## Pending-review import lineage audit (2026-12-22)

- Import validation previously checked that `pending` was an array but did not validate the branch identity or sequence boundary of individual review items. A malformed source-invalidation marker could therefore be silently excluded by branch projection after import.
- Import validation now rejects pending items that are not objects, contain duplicate/invalid pending IDs, refer to missing branches, or declare an invalid/future `invalidationSequence`.
- Legacy pending items without branch metadata or IDs remain accepted for backward compatibility; they continue to be handled conservatively by branch projection.
- Added regression tests for missing branch lineage, impossible sequence boundaries, duplicate pending IDs, and legacy pending compatibility.
- Full stacked CI passed via temporary validation-only PR #44, commit `fce0864a2d20c4405d6e0fe3291ae7ccebd0173a`, workflow run `51073321121`: `npm test` and `npm run check` both succeeded. PR #44 is now closed.
- Maintained implementation remains draft PR #24, unmerged. Live SillyTavern 1.19.1 verification remains outstanding.

## 2026-12-22 long-term performance audit (continued)

- Replaced repeated linear scans of the append-only operation journal (journal.some(...)) with a runtime-only WeakMap-backed Set of operation IDs. The cache is keyed by database object and validated against journal array identity/length; appends update it incrementally, while imports/replacements or external length changes rebuild it. This preserves idempotent retry behavior without changing the persisted schema or adding an API/model call.
- Added a regression test for duplicate operation IDs inside one batch. Full stacked CI passed via temporary validation-only PR #45, commit 45554af8caa3e5ef2d8222047cf79d69569ed95f, run 51082054807 (npm test and npm run check). PR #45 is temporary and must not be merged.
- Snapshot chain audit: checkpoints are created at a maximum delta depth / sequence distance of 50; reconstruction also has a bounded hop guard. Old immutable snapshot nodes are currently retained after a new base checkpoint. Automatic garbage collection is intentionally deferred: child sessions may retain a historical parentSession.snapshotId, while other chat metadata can still point at older roots; the current storage layer has no complete, authoritative cross-chat reference registry. Deleting by age or by the active chat's latest pointer would risk breaking session inheritance.
- Remaining performance target: prompt-time retrieval still rebuilds branch visibility/latest-version candidates by scanning the record set, even though source-invalidation and specialized projection indexes are cached. The next optimization should share a branch/revision-scoped immutable projection between generic retrieval and specialized projections, with explicit invalidation on journal/branch changes and no change to ranking or visibility semantics.

- Added a shared branch-visible record view cache for generic retrieval and specialized projections. It reuses the full branch-visible historical record set plus latest-version/retraction projections while the journal revision is unchanged; a journal append, record-object replacement, or branch switch invalidates/rebuilds it. The cache retains only the most recently used branch per database to avoid multiplying full-history arrays across many branches.
- Full stacked CI for the bounded branch-view cache passed via temporary validation-only PR #47, commit adb6743ddd597ba2ba5f92b0f7f1bf8d40afb3d3, run 51082508915 (npm test and npm run check). PR #47 is now closed and was not merged.

## 2026-12-22 projection and batch-scan optimization

- Operation batches now build the branch-visible lifecycle view only when the first supersede/retract operation needs it, then update visible IDs, latest logical versions, and retraction IDs incrementally as the batch proceeds. This removes repeated full-record scans for each supersede/retract while preserving branch-lineage checks, latest-version checks, duplicate-retraction rejection, and same-batch sequential behavior.
- Added regression coverage for two successive supersessions in one batch (including cross-type replacement), duplicate retraction, and a new logical version after a retraction. Full stacked CI passed via temporary validation-only PR #48, commit 96edf43bcff4895d3fdfe4316ef63ad10d17a76e, run 51088966517 (npm test and npm run check). PR #48 is closed, not merged.
- Prompt construction now shares one branch projection snapshot between source invalidation and specialized provenance expansion. Cache validity checks include branch ID, journal array identity and length, and records-object identity; source-invalidation cache also includes marker signature. This avoids cloning and indexing the same branch-visible history twice per prompt and prevents stale reuse after journal/record replacement.
- Character relation, knowledge, goal, world-event, and knowledge-transfer projections now accept and reuse one shared provenance index. Narrative-pressure generation reuses the already computed goals and world events instead of projecting them a second time. Standalone projection calls retain their previous behavior through local fallback index creation.
- Added parity regression coverage for shared provenance index and precomputed narrative projections. Full stacked CI passed via temporary validation-only PR #50, commit 08aadb64b5e16a55ca3a63469f4fdbd9f4e2b511, run 51089742737 (npm test and npm run check). PR #50 is closed, not merged.


## Source invalidation scaling audit (2026-12-22)

- Replaced the nested marker-by-record scan in `collectInvalidatedRecordIds()` with indexed marker evaluation. Chronological message-range markers are sorted by message index and reduced to prefix maximum sequence cutoffs; each source reference then uses binary search to find whether a visible marker covers its message index and record sequence.
- Unknown-index markers are aggregated by sequence cutoff. Deleted-swipe markers are indexed by exact message/swipe pair; selected-swipe markers are indexed by message and active swipe. The existing conservative behavior for legacy references, chat-only references, incomplete swipe markers, branch-visible records, and per-marker sequence boundaries is preserved.
- The resulting direct-source check is approximately O(P log P + R log P + S), where P is the number of source-change markers, R is the number of historical records/source references, and S is the number of matching active-swipe variants inspected; it avoids the previous O(P × R) scan. Dependency propagation remains a separate O(R + sourceRefs) reverse-graph traversal.
- Added regression tests for overlapping range markers with different sequence boundaries, unknown-index legacy scope, exact swipe behavior, and incomplete swipe markers.
- Tightened the source-invalidation cache signature to include the explicit `invalidatesSources` flag and the presence of legacy `eventArgsShape` arrays, preventing stale reuse if a pending marker is edited in place.
- Full stacked CI passed via temporary validation-only PR #51, final commit `7eb65caedf782436f94c3739e2f77fa3ed81bc54`, workflow run `51096814563`: `npm test` and `npm run check` both succeeded. PR #51 is temporary and must not be merged.
- Maintained implementation remains draft PR #24, unmerged. This is an algorithmic optimization; no real-world latency benchmark has yet been run. Live SillyTavern 1.19.1 runtime verification remains outstanding.


## Bounded top-K retrieval audit (2026-12-22)

- `retrieve()` previously scored all eligible records, materialized a ranked object for every match, sorted the entire result set, and then sliced to the requested top K.
- Replaced the full sort with a bounded min-heap. The scan retains at most K candidates, keeps the same scoring formula and visibility/retraction rules, and uses original source order as the tie-breaker to preserve stable-sort behavior.
- Complexity changes from O(R log R) sorting and O(R) ranked-result storage to O(R log K) selection and O(K) candidate storage, followed by an O(K log K) final sort. Tokenization cache and branch projection behavior are unchanged.
- Added a regression test for equal-score stable ordering at topK=1 and topK=2. Full stacked CI passed via temporary validation-only PR #51, commit `15b6cfe91ef4ede3e3ae985c1de22b3bbeb547c8`, workflow run `51097197853`: `npm test` and `npm run check` both succeeded.
- No real-world latency benchmark has been run. Maintained implementation remains draft PR #24, unmerged; live SillyTavern 1.19.1 runtime verification remains outstanding.


## Pending-view and live-state index audit (2026-12-22)

- Added runtime-only pending mutation revisions and centralized pending writes through `addPendingItem`, `updatePendingItem`, and `removePendingItem`. The revision is intentionally not persisted: each restored/imported database starts with a cold cache, while the authoritative pending records and snapshot format remain unchanged.
- Added `getBranchVisiblePendingView()` as an internal read-only, branch-scoped view cached by pending-array identity, pending revision, and branch ID. The existing `getBranchVisiblePending()` API still returns defensive copies for callers that need isolation.
- Converted all plugin-owned pending additions, updates, and removals to the revisioned helpers. A repository scan confirms no remaining direct pending-array mutation in `index.js` or `memory-core.js`.
- Cached the source-invalidation marker projection by the stable branch-pending view. The invalidated-record cache now keys on the branch-pending view identity instead of rebuilding a full marker signature on every prompt. Any supported pending mutation creates a new view and invalidates both caches; branch visibility is recalculated for each branch.
- Added tests for view reuse, invalidation after add/update/remove, branch fork sequence visibility, and defensive-copy behavior of the public getter.
- Replaced full `rebuildStateIndex()` scans after state mutations with incremental logical-ID updates. Branch changes still trigger one authoritative rebuild; normal adds/supersessions/retractions update only affected logical IDs. The index object is replaced when state changes to preserve existing reference semantics.
- Cross-type replacement, stale-version retraction, same-batch add/retract, branch isolation, and existing state projection behaviors are covered. Proxy-based tests verify that a normal cross-type add no longer enumerates the full records object, and a state supersession performs only its required lifecycle scan rather than a second full state-index rebuild scan.
- Full stacked CI passed via temporary validation-only PR #51, final run `51102893690`: `npm test` and `npm run check` both succeeded. Earlier failed validation attempts exposed a regression fixture issue and an existing object-identity contract; both were corrected and the final full run is green.
- No live performance benchmark has been run. These are algorithmic and allocation reductions; actual speedup depends on history size and browser runtime. Live SillyTavern 1.19.1 verification remains outstanding.


## Current character-state projection fast path (2026-12-22)

- Added internal `getLiveStateView()` for prompt construction. It returns read-only references from the already-maintained state index; public `getLiveState()` continues returning defensive copies.
- The prompt path filters invalidated state records from that read-only view without cloning every state record.
- `projectCharacterStates()` now accepts an explicit `currentProjection` mode. Only the internal live-state-index path enables it; this skips rebuilding a latest-version map and retraction set that have already been resolved by the state index. General callers retain the original full-projection behavior.
- Added equivalence and mutation-isolation tests. Full stacked CI passed in temporary validation PR #51, run `51103448886`: `npm test` and `npm run check` succeeded.
- This removes redundant projection work and defensive-copy allocations on the prompt path; no runtime benchmark has been collected.


## Cached live-state values view (2026-12-22)

- Added a WeakMap cache keyed by the immutable `stateIndex` object for its `Object.values()` view. Supported state mutations and authoritative branch rebuilds replace the state-index object, so the cached values array naturally expires without persisting cache metadata.
- The prompt path now reuses the same state-record array between turns when the live-state index is unchanged. Public `getLiveState()` still returns cloned records and cannot mutate internal state.
- Added tests for stable view identity between turns, invalidation after a state mutation, and public-copy isolation.
- Full stacked CI passed in temporary validation PR #51, run `51103763560`: `npm test` and `npm run check` succeeded.
- This removes repeated values-array allocations from the prompt path; no runtime benchmark has been collected.


## Incremental branch record projection cache (2026-12-22)

- The branch-visible record projection cache previously became stale after every journal append, forcing the next prompt/retrieval to rescan the full record set even when the write was an ordinary add, supersession, retraction, or archive append.
- Added a guarded append-only cache update. When the cached branch, journal identity, record-object identity, and pre-append journal length all match, the new visible record is appended directly and the latest logical-record slot or retraction set is updated in place.
- Cross-branch writes do not mutate a cached sibling/parent view. Branch switches, record-object replacement, journal replacement, unexpected journal-length changes, and any non-contiguous cache state still fall back to the authoritative full rebuild.
- The cache remains runtime-only and bounded to one branch view per database. No persisted schema, snapshot format, memory semantics, AI/API calls, or historical record retention changed.
- Regression tests cover ordinary adds, cross-type supersession, retraction, archive append, and branch isolation. Full stacked CI passed via temporary validation-only PR #52, commit `32b68b44ac85a460ae37dcd02b4e0f6af74479ef`, workflow run `51107436307`: all 172 tests and `npm run check` succeeded. PR #52 is closed and must not be merged.
- This is an algorithmic optimization; no live latency benchmark or SillyTavern 1.19.1 runtime test has been performed.


## Snapshot persistence cost audit (2026-12-22)

- Snapshot deltas are bounded by a checkpoint policy: a new base snapshot is created when the previous delta depth approaches 50 or the sequence distance reaches 50. Snapshot replay also has structural and hop validation.
- The current persistence path still clones the entire active database synchronously in `queuePersist()`, writes the full materialized database to per-chat IndexedDB, and then creates a delta snapshot. Delta creation additionally filters the complete ledger, journal, and record collection to select entries newer than the previous snapshot sequence.
- This means delta snapshots reduce retained snapshot payload size, but do not yet make each save proportional only to the changed records. For large histories, full-database cloning and IndexedDB serialization are likely to dominate the remaining save cost.
- No low-risk change was made in this pass. Coalescing queued saves, deferring materialized-database writes, or introducing sequence indexes would affect crash durability, snapshot-parent ordering, and chat-switch isolation. These require a separate design with failure-injection tests before implementation.
- Historical snapshot garbage collection remains deferred: parent-session metadata and other chat records may still reference older snapshot roots, and the current store has no authoritative cross-chat reference registry. Deleting old snapshots based only on the active chat pointer could break inherited sessions.
- Next persistence work should first add instrumentation for clone time, IndexedDB write time, delta construction time, and snapshot replay time on representative large databases; then evaluate safe save coalescing and delta-indexing independently.


## Coalesced persistence queue (2026-12-23)

- Added `core/save-coordinator.js` and routed `queuePersist()` through it.
- Save requests for the same live database coalesce while waiting behind earlier serialized writes. The coordinator captures one immutable database clone when the batch reaches the head of the queue, ORs together `forceBase` requests, and resolves every joined caller only after that shared persistence operation succeeds.
- Once a batch starts, later requests create a separate batch; the in-flight clone cannot be mutated. Different database objects or handles never coalesce, and all actual writes remain globally serialized so each chat's snapshot parent pointer is advanced in order.
- A failed batch rejects all callers joined to it; the queue recovers for subsequent writes. No caller is told the save succeeded before IndexedDB, snapshot storage, and chat metadata updates complete.
- Added five regression tests covering same-turn coalescing, force-base propagation, immutable in-flight snapshots, different-chat serialization, failure recovery, and same-chat database replacement isolation.
- Full stacked CI passed via temporary validation-only PR #53, commit `2519f89900ac41dd3a892669cc4f355cdcec75fb`, workflow run `51110761125`: 177 tests passed, 0 failed; `npm run check` succeeded. PR #53 is closed and must not be merged.
- This reduces redundant full database clones and writes when multiple save requests accumulate while another save is in progress. It does not yet remove the per-save full clone, full materialized IndexedDB write, or full record filtering in delta snapshot construction. No live latency benchmark or SillyTavern runtime test has been performed.


## Journal-indexed delta record selection (2026-12-23)

- Delta snapshot creation previously enumerated every record and filtered by sequence on each save. Normal record creation is already represented in the append-only journal, so the snapshot can identify newly created/updated records directly from the journal tail.
- Added optional `tombstoneRecordId` to newly written `retract_record` journal operations. Add, supersede, archive, and retraction operations now all identify the exact record created at that operation sequence.
- `makeDeltaSnapshot()` derives `recordsUpsert` from the new journal entries and looks up only those record IDs. It falls back to the original full record scan for legacy retraction entries, missing IDs, or unrecognized journal operations; older databases remain replay-compatible and complete.
- No schema version bump or migration is required; the new journal field is optional and old snapshots remain readable.
- Regression tests verify zero full-record enumeration for new add/supersede/retract/archive deltas and one conservative full scan for a legacy retraction entry.
- Full stacked CI passed via temporary validation-only PR #54, commit `9db538da4e92ae9935264ac5557a30eb7a840cef`, workflow run `51111363998`: 179 tests passed, 0 failed; `npm run check` succeeded. PR #54 is closed and must not be merged.
- Ledger and journal tail selection still uses full-array filtering, and each save still requires an immutable full database snapshot for the materialized IndexedDB record. These remain separate optimization candidates; no live benchmark or ST runtime test has been performed.


## Incremental ledger and journal delta tails (2026-12-23)

- Delta snapshot creation previously filtered the complete ledger and journal arrays on every save. The save coordinator now passes the source arrays and their exact lengths captured alongside the immutable database clone.
- `snapshot-chain.js` maintains runtime-only monotonic-sequence validation caches per source array. The first use validates ordering; later appends validate only the new tail, then binary-search the first sequence after the parent checkpoint and slice the matching immutable snapshot arrays.
- If source identity/length does not match the captured snapshot, the array is truncated/replaced, or sequence ordering is invalid, delta creation falls back to the original full filter. Unsorted legacy data therefore remains supported.
- Cache metadata is held in a WeakMap and is never persisted. No database schema/version migration is introduced.
- Regression tests cover incremental tail reads, unsorted fallback, and truncation fallback. Full stacked CI passed via temporary validation-only PR #55, final validation commit `5bc0ee57aa59998cb41ced66352e9ec9eb6c9006`, workflow run `51111950568`: 181 tests passed, 0 failed; `npm run check` succeeded. PR #55 is closed and must not be merged.
- Together with journal-indexed record upserts, normal delta construction now avoids scanning all records, ledger entries, and journal entries on every save after the first sequence-order validation for a live database. Full database cloning and full materialized IndexedDB writes remain unchanged.


## Detached base-checkpoint clone fast path (2026-12-23)

- The save queue captures one detached database snapshot before persistence. Base checkpoint creation previously cloned that detached snapshot a second time. The later shallow-snapshot optimization is documented below.
- `makeBaseSnapshot` now retains its defensive-clone default for ordinary callers, while the persistence path explicitly marks its queue-owned snapshot as detached and reuses it. This removes one redundant full-database clone on checkpoint saves without changing snapshot contents or caller ownership guarantees on the normal API path.
- Regression tests verify both default isolation and the explicit detached fast path.
- Full stacked CI passed via temporary validation-only PR #56, workflow run `51113244830`: 183 tests passed, 0 failed; `npm run check` succeeded. PRs #56 and #57 are closed and must not be merged.
- This was a narrow checkpoint-only allocation reduction at the time. Subsequent WAL-backed persistence removes full materialized IndexedDB writes from ordinary delta saves; the queue still captures a detached snapshot. No live benchmark or SillyTavern runtime test has been performed.


## Branch ancestry projection indexing (2026-12-23)

- Branch-visible record projection and state-index rebuild previously used `path.findIndex()` for every record, making visibility checks proportional to record count multiplied by branch depth.
- Both paths now build one branch-ID-to-depth map per projection and use constant-time ancestry lookup for each record. Branch path construction also uses append plus one reverse rather than repeated front insertion, avoiding quadratic array movement on deep branch histories.
- Branch lineage cutoffs remain unchanged: ancestor records written after the next child fork are still excluded. A regression test covers an 80-level branch chain and post-fork ancestor writes.
- Full stacked CI passed via temporary validation-only PR #59, workflow run `51113818035`: 184 tests passed, 0 failed; `npm run check` succeeded. PR #59 is closed and must not be merged.
- This reduces branch-projection CPU work when histories have deep branch trees; it does not change storage format or AI/model calls. No live browser benchmark or SillyTavern runtime test has been performed.

## Snapshot replay validation hardening (2026-12-23)

- Snapshot recovery now validates base ledger/journal sequence bounds against the base sequence, validates base database identity/branch/record/pending structure, and checks final reconstructed database invariants before exposing it.
- Delta replay rejects malformed append containers and duplicate record IDs before applying them. Ledger and journal sequence checks now iterate without constructing temporary concatenated arrays.
- Added regression coverage for out-of-range base entries, invalid base record branch identity, duplicate delta record IDs, and malformed delta append containers.
- Full stacked CI passed via temporary validation-only PR #61, workflow run `51114776234`: 188 tests passed, 0 failed; `npm run check` succeeded. PRs #60 and #61 are closed and must not be merged.
- This hardens recovery against corrupted or partially malformed persisted snapshot data. It does not alter the snapshot format or delete historical snapshots. No live browser or SillyTavern runtime test has been performed.

## Retrieval token-frequency cache optimization (2026-12-23)

- Retrieval previously rechecked every token in each candidate record on every query and rebuilt a concatenated token source string even when the record had not changed.
- Record tokenization now caches term frequencies by record object. Query scoring iterates unique query terms and sums cached frequencies, preserving the previous duplicate-token weighting and ranking semantics.
- Cache validation compares proposition/subject/object fields and a snapshot of tag values, so in-place edits to proposition or tags invalidate the cache without rebuilding the full source string on unchanged records.
- Added regression coverage for repeated-token weighting and in-place tag-array edits; existing in-place proposition-edit coverage remains.
- Full stacked CI passed via temporary validation-only PR #62, workflow run `51115282996`: 189 tests passed, 0 failed; `npm run check` succeeded. PR #62 is closed and must not be merged.
- Runtime cache only; no persisted schema changes, AI calls, or additional memory database fields. No live browser benchmark or SillyTavern runtime test has been performed.

## First-message and asynchronous host-context identity guards (2026-12-23)

- User-message capture previously relied on `activeChatId`, which can still be empty before the first database load. A delayed load could then associate a captured message with whichever chat became active afterward.
- User and assistant message capture now capture the host's stable chat ID before asynchronous work and verify the same chat, message object, swipe ID, and message text before writing. The user path checks again after hashing/loading; unknown chat identity fails closed.
- Prompt injection and source-change event handling now also capture/check the host's stable chat identity across asynchronous loads and history search, preventing stale work from being applied to a newly active chat.
- Full stacked CI passed via temporary validation-only PR #64, workflow run `51116041016`: 189 tests passed, 0 failed; `npm run check` succeeded. PR #64 is closed and must not be merged.
- No data format or model/API behavior changed. Host event timing still needs the final user-side ST 1.19.1 regression pass.

## Additional P0 performance and recovery hardening (2026-12-23)

- Branch-graph import/recovery validation previously walked each branch's full ancestry independently. It now validates parent references once and uses an iterative three-state traversal, O(branches), avoiding quadratic work and recursion limits. Added a 1,500-level branch-chain regression test.
- Branch-visible record projection now builds the journal sequence fallback map lazily, and only if it encounters a legacy record without its own sequence. Modern records no longer trigger a full journal scan on a cold branch projection. Tests assert zero journal iteration for modern records and exactly one fallback scan for legacy records.
- Delta snapshot creation now reuses the save queue's already detached `branches`, `pending`, and `parentSession` subtrees rather than cloning those structures a second time. The default API path still creates owned copies. The base-checkpoint path already had the equivalent detached-copy optimization.
- Snapshot replay validates ledger/journal ordering and cross-array sequence uniqueness with a two-pointer merge rather than allocating a Set containing every operation sequence. Duplicate record IDs are checked against the restored record map itself, avoiding another full-history Set allocation. Restored record insertion uses `Object.defineProperty` to avoid prototype-setter behavior for malformed IDs.
- Database validation no longer concatenates ledger and journal into a temporary array; both are checked in separate passes.
- Full stacked CI passed via temporary validation-only PR #71, workflow run `51117620968`: 194 tests passed, 0 failed; `npm run check` succeeded. PR #71 is closed and must not be merged.
- These changes do not alter the persisted database schema or add model/API calls. Snapshot deletion remains intentionally disabled: chat metadata in separate SillyTavern chat files and copied-session lineages can still reference old snapshots, and the extension cannot enumerate every external reference safely.

## Branch validation, lazy legacy fallback, and detached delta snapshot reuse (2026-12-23)

- Branch graph validation now uses an iterative three-state ancestry walk after validating parent references, reducing import/recovery validation from repeated ancestry scans to O(branches). Added a 1,500-level branch-chain test.
- Branch-visible record projection now builds the journal sequence fallback map only when it encounters a legacy record without a valid sequence. Modern records no longer trigger a full journal scan during a cold projection. Tests assert zero journal iterations for modern records and exactly one for legacy records.
- Delta snapshot creation reuses the save queue's detached `branches`, `pending`, and `parentSession` subtrees rather than cloning them again. Ordinary callers retain cloned subtrees; only the persistence-owned detached path opts into reuse.
- Snapshot replay sequence uniqueness uses ordered two-pointer overlap checks instead of a full-history sequence Set. Duplicate record IDs are checked against the restored record map, and records are inserted with `Object.defineProperty` to avoid prototype setter behavior.
- Full stacked CI passed via temporary validation-only PR #71, workflow run `51117620968`: 194 tests passed, 0 failed; `npm run check` succeeded. PR #71 is closed and must not be merged.
- Snapshot cleanup remains disabled because snapshots may be referenced by chat metadata stored outside this IndexedDB store and by copied-session lineages. The extension cannot prove global unreachability, so deleting old nodes would risk breaking recovery.

## Prompt/UI render and raw-history retrieval efficiency (2026-12-23)

- `onPromptReady` previously called the full management-panel renderer after every prompt injection. That renderer also ran top-K memory retrieval, rebuilt branch selectors, rendered pending cards, and started orphan-store reads. Prompt injection now updates only the status line.
- User/assistant turn capture now refreshes only the overview counters when no semantic memory block changed. Full record/pending/orphan panels are rerendered only when the response actually contains memory blocks or when a user explicitly refreshes/changes the panel.
- When auto-capture is disabled and an assistant response contains no memory protocol block, the plugin now skips database loading, cloning, and persistence entirely.
- Raw-history search caches token frequencies and lowercase clean text per message. Scoring sums cached frequencies for unique query terms, preserving repeated-token weights; phrase matching and snippet positioning reuse cached lowercase text. Editing the original message still invalidates the cache by source-text comparison.
- Added repeated-token ranking regression coverage. Full stacked CI passed via temporary validation-only PR #73, workflow run `51118452293`: 195 tests passed, 0 failed; `npm run check` succeeded. PR #73 is closed and must not be merged.
- No AI/API calls or persistent schema changes. These are local runtime optimizations; no live browser benchmark has been performed.

## IndexedDB adapter retry resilience (2026-12-23)

- A rejected IndexedDB open promise was previously cached for the entire page lifetime, making every later storage operation fail even if the original failure was transient.
- The adapter now clears the cached open promise after failure so later operations can retry. Delete transactions also reject explicitly on abort, not only on request error.
- Added adapter regression coverage. Full stacked CI passed via temporary validation-only PR #74, workflow run `51119205236`: 196 tests passed, 0 failed; `npm run check` succeeded. PR #74 is closed and must not be merged.
- This changes no database name, object-store version, key format, or stored data.

## Version display consistency (2026-12-23)

- The management panel still displayed 0.3.0-beta while the manifest, package, and update checker were already at 0.4.0-beta.
- Both the hero version and update-status default now interpolate the single `CURRENT_VERSION` constant, avoiding future display drift.
- Added a regression test. Full stacked CI passed via temporary validation-only PR #75, workflow run `51119502697`: 197 tests passed, 0 failed; `npm run check` succeeded. PR #75 is closed and must not be merged.

## Module lifecycle manager integration (2026-12-23)

- The module manager is now connected to the main entrypoint. The memory engine's SillyTavern event bindings and the GitHub resource center are registered as separate lifecycle modules.
- Startup is isolated: if the resource center fails to mount, the memory engine can still start. Shutdown stops modules in reverse registration order, removes event listeners, and clears the resource-center container.
- The module tiles reflect whether the registered module actually started. Preset and character-card modules remain marked as in development; they have parsers/adapters but are not yet separate lifecycle modules.
- Added lifecycle ordering and entrypoint-wiring regression tests. Full stacked CI passed via temporary validation-only PR #76, workflow run `51119942353`: 199 tests passed, 0 failed; `npm run check` succeeded. PR #76 is closed and must not be merged.
- This is lifecycle/failure-isolation integration, not yet persisted user-facing per-module enable/disable settings.

## Resource upload validation and rollback (2026-12-23)

- Added local upload validation before any GitHub write: only preset/character types, supported JSON/PNG extensions, 20 MB limit, preset JSON parsing, character JSON parsing, and PNG signature validation.
- The current catalog is fetched and validated before uploading the file, and the new resource ID is checked before any file write.
- File upload and catalog registration remain two GitHub Contents API commits rather than one atomic Git commit. If catalog registration fails, the plugin re-reads the latest catalog: if the entry is present it treats the operation as committed; if absent it attempts to delete the just-uploaded file using its returned SHA. If the result cannot be verified, it deliberately does not delete the file and reports the uncertain path. If rollback fails, the path is shown for manual cleanup.
- Added tests for invalid/valid files, size/type checks, successful registration, catalog conflicts, safe rollback, uncertain commit outcomes, and lost responses.
- Full stacked CI passed via temporary validation-only PR #77, workflow run `51120870609`: 206 tests passed, 0 failed; `npm run check` succeeded. PR #77 is closed and must not be merged.
- GitHub token remains runtime-only; no token is written to extension settings or localStorage.

## Upload and native-import failure coverage (2026-12-23)

- Resource upload validation now runs before any remote write; catalog validation and ID collision checks run before file upload. A catalog write failure triggers a fresh catalog read before any rollback attempt. An already-committed catalog entry is treated as success; an absent entry triggers deletion of the just-uploaded file by SHA; an uncertain outcome is never blindly deleted.
- Added tests for valid/invalid preset and character files, PNG signature, type/size/extension restrictions, catalog commit success, conflict rollback, uncertain outcomes, and lost catalog responses.
- Expanded SillyTavern adapter tests for character HTTP/host failures, preset malformed JSON, missing runtime headers, HTTP errors, and malformed success responses.
- Module tile status styling now removes the stale planned-state class after a registered module starts.
- Full stacked CI passed via temporary validation-only PR #79, workflow run `51121490092`: 210 tests passed, 0 failed; `npm run check` succeeded. PR #79 is closed and must not be merged.
- Upload and catalog writes remain two separate GitHub commits, not a single atomic Git commit; rollback is best-effort and reports manual cleanup when it cannot safely complete.

## Persisted independent module toggles (2026-12-23)

- Added per-module enablement settings under the existing extension settings object for `memory-engine` and `resource-center`; legacy settings without a `modules` object inherit both defaults as enabled.
- The management tiles now expose independent enable/disable controls. Disabling the memory engine unbinds Chat Completion and source-change listeners and hides its workspace; re-enabling rebinds events and reloads the currently active chat so a chat switch during the disabled period cannot leave stale session data active.
- Disabling the resource center clears its container without affecting memory capture/injection; re-enabling mounts it again. Startup failures remain isolated, and a failed start can be retried from the tile.
- Module manager now supports stopping a single module while leaving peers running. Added lifecycle, settings migration, UI wiring, and active-chat reload tests.
- Full stacked CI passed via temporary validation-only PR #82, workflow run `51122763847`: 213 tests passed, 0 failed; `npm run check` succeeded. PR #82 is closed and must not be merged.
- Module enablement is stored in SillyTavern extension settings only; it does not alter the IndexedDB memory database or make extra AI/API calls.

## Module toggle lifecycle hardening (2026-12-23)

- The module manager can now stop one registered module without stopping its peers. Per-module enablement is persisted in SillyTavern extension settings, with legacy settings defaulting both current modules to enabled.
- The memory workspace is hidden while the memory engine is disabled. Re-enabling it rebinds event listeners and reloads the current chat, covering chat switches that happened while the module was stopped.
- If memory-engine startup fails partway through event registration, partial listeners are removed before the module manager reports failure. Resource-center startup similarly clears partial UI on failure.
- Added tests for independent stop, persisted settings defaults/merge, active-chat reload, and partial startup cleanup. Full stacked CI passed via temporary validation-only PR #83, workflow run `51123205107`: 214 tests passed, 0 failed; `npm run check` succeeded. PR #83 is closed and must not be merged.
- Only module preferences are stored in extension settings; no memory IndexedDB schema changes.

## Persistence flush before module shutdown (2026-12-23)

- Disabling the memory engine now waits for the serialized save queue to drain before unbinding event listeners. If the flush fails, the toggle is rolled back and the engine remains enabled.
- Plugin deactivation/pagehide now performs a best-effort save-queue flush before stopping modules and releasing the active database. Failures are logged; shutdown continues rather than hanging indefinitely.
- Added entrypoint regression coverage. Full stacked CI passed via temporary validation-only PR #84, workflow run `51123649720`: 215 tests passed, 0 failed; `npm run check` succeeded. PR #84 is closed and must not be merged.
- This is a best-effort lifecycle safeguard; browsers do not guarantee that asynchronous work will finish after a page is being discarded.

## Cached prompt projection indexes (2026-12-23)

- The branch-visible projection cache is now paired with a provenance-index cache keyed by the branch projection object and the stable invalidation-set identity. This avoids rebuilding `byId`, retraction, and latest-logical-version maps across prompts when neither records nor source markers changed.
- `withoutInvalidatedRecords` now caches filtered views by source-array and invalidation-set identity. The live character-state path therefore reuses the same filtered array instead of allocating a new array every prompt.
- `projectCharacterStates(..., { currentProjection: true })` now caches the projected character groups by live-state array identity and automatically invalidates the cache at the earliest future `expiresAt`. General/public projections remain uncached.
- Added cache-identity, invalidation-change, and expiry-boundary tests. Full stacked CI passed via temporary validation-only PR #87, workflow run `51124962459`: 229 tests passed, 0 failed; `npm run check` succeeded. PR #87 is closed and must not be merged.
- All caches are runtime-only WeakMaps; no persisted schema or model/API calls changed.

## Lifecycle generation guard and in-flight event draining (2026-12-23)

- Added a lifecycle generation guard so asynchronous chat loads and memory handlers can detect plugin deactivation or a newer activation and avoid writing into stale session state.
- SillyTavern host event callbacks are now tracked as async tasks. Stopping the memory engine first unbinds listeners, waits for already-running handlers, then flushes the serialized save queue. Full plugin deactivation follows the same order before releasing the active database.
- This closes the race where an assistant-message handler could finish an async orphan-recovery step after deactivation and enqueue a save after the shutdown flush.
- Module toggles now roll back to their prior runtime state if stopping/starting or the associated save flush fails; stale toggle callbacks after deactivation are ignored.
- Added lifecycle generation, task-drain, module rollback, and stale-callback tests. Full stacked CI passed via temporary validation-only PR #100, workflow run `51127488246`: 239 tests passed, 0 failed; `npm run check` succeeded. PR #100 is closed and must not be merged.
- Pagehide persistence remains best-effort because the browser may terminate the page before asynchronous work finishes.

## Concurrent module lifecycle coalescing (2026-12-23)

- `createModuleManager` now coalesces concurrent starts/stops for the same module, makes stop wait for an in-flight start, and makes `stopAll` include modules that are still starting.
- In-flight locks are registered before invoking module hooks, so synchronous throws cannot leave stale `starting`/`stopping` entries. Runtime module tiles expose starting/stopping states and disable conflicting toggles.
- Added tests for concurrent start/stop coalescing, stop-during-start, stopAll during startup, and synchronous hook failures.
- Full stacked CI passed via temporary validation-only PR #104, workflow run `51128541757`: 249 tests passed, 0 failed; `npm run check` succeeded. PR #104 is closed and must not be merged.
- This only affects runtime lifecycle coordination; module settings and memory database formats are unchanged.

## WAL-backed incremental materialization and crash recovery (2026-12-23)

- Delta saves no longer rewrite the full materialized database on every save. A delta snapshot and its per-chat pending-commit marker are written atomically in one IndexedDB readwrite transaction; strict transaction durability is requested where supported, with a compatibility fallback.
- The snapshot is published to SillyTavern chat metadata only after the IndexedDB transaction completes. On restart or before a later save, the pending marker is validated against chat identity, expected parent snapshot ID and sequence, snapshot kind/depth, and reconstructed database identity before metadata is advanced. Conflicting or missing chains fail closed and retain the marker.
- A failed delta commit attempts the previous full-database materialization fallback. Base checkpoints still write the full database. After a delta commit, the loader detects stale materialization by snapshot ID as well as sequence, including same-sequence pending-review and branch changes, then reconstructs and refreshes the materialized database.
- Existing metadata without a `materializedSnapshotId` remains compatible and uses the legacy sequence check. The WAL and revision metadata are optional extension/store keys; no IndexedDB object-store version or memory database schema migration was introduced.
- Added fault-order, WAL promotion, stale-marker, parent-sequence, missing-snapshot, and same-sequence reconstruction tests. Full stacked CI passed via temporary validation-only PR #98, workflow run `51127010762`: 238 tests passed, 0 failed; `npm run check` succeeded. PR #98 is closed and must not be merged.

## Revision-aware delta projections and shallow save snapshots (2026-12-23)

- Runtime-only branch and pending revisions now track all supported mutations. Delta snapshots omit the `branches` and `pending` replacement projections when those values have not changed; replay inherits the previous snapshot's values. Legacy deltas that include both fields remain unchanged.
- Save batches capture the revisions alongside the immutable source arrays. The WAL metadata preserves the revisions needed to continue correctly after a failed save in the same runtime; after reload, revisions are reset against the restored database state.
- Added `cloneDatabaseForPersistence`: it detaches mutable containers, branch metadata, pending-review objects, parent-session metadata, and unknown extension fields while sharing append-only record, ledger, and journal nodes. Audited current writers: committed records/ledger/journal entries are replaced or appended, not mutated in place. The general-purpose deep clone remains available for other paths.
- Branch switching now goes through `switchActiveBranch`, ensuring branch revisions advance consistently. Tests cover revision increments, omitted delta projections and replay, and isolation of the shallow detached snapshot from later live database mutations.
- Full stacked CI passed via temporary validation-only PR #103, workflow run `51128575890`: 249 tests passed, 0 failed; `npm run check` succeeded. PR #103 is closed and must not be merged.
- These are algorithmic and allocation reductions; no live browser benchmark or SillyTavern runtime test has been run.

## Snapshot replay transaction batching (2026-12-23)

- Snapshot-chain reconstruction now reads the complete newest-to-base chain through one IndexedDB readonly transaction, queueing each parent read from the preceding request callback. This replaces up to one transaction per snapshot node with one transaction for the chain.
- Ancestry checks reuse the same batched reader. The existing chain-depth cap, cycle detection, storage-key identity validation, replay validation, and fail-closed behavior remain in place.
- Delta replay now clones branch and pending projections only when the delta actually carries a replacement; omitted projections inherit the prior node without repeated cloning.
- Full stacked CI passed via temporary validation-only PR #106, workflow run `51129199679`: 249 tests passed, 0 failed; `npm run check` succeeded. PR #106 is closed and must not be merged.