# Repository status

Product: **无界·创作工具箱**
Target host: **SillyTavern 1.19.1**
Current version: **0.4.0-beta**

## Current implementation

- Existing memory engine remains in `index.js` and `memory-core.js`.
- Per-chat IndexedDB storage, chat lineage, immutable base/delta snapshots, branches, rollback, pending increments, and export/import remain in place.
- Memory protocol parsing, prompt injection, and protocol sanitization remain connected to the Chat Completion prompt lifecycle.
- GitHub resource center is mounted in the main panel. A reviewed change is staged in PR #107 to read public official resources from `u-assets-7f3c2`, read/write private personal resources in `unbound-uploads` using a session-only Fine-grained PAT, and keep `unbound-drafts` outside the import pipeline. Automated tests pass on the latest functional code commit; live private-token and ST host testing remain pending.
- Platform adapter registry exists, and the SillyTavern 1.19.1 adapter exposes native character-card and preset import operations.
- Preset and character-card JSON/PNG parsers exist and preserve source fields.

## Important boundaries

- `core/module-manager.js` is currently a foundation only. The main entrypoint does not yet register and manage all modules through it.
- The resource center currently mounts directly from the main entrypoint; it is not yet a fully independent module with persisted enable/disable settings.
- The second host application has not yet been identified in this development context; no dedicated adapter has been claimed.
- Preset import depends on the current SillyTavern API type and the host's native save endpoint. The supported API ID list still needs source-level confirmation and real-instance testing.
- Native character-card and preset imports have automated contract tests, but have not yet passed live installation testing in the user's SillyTavern 1.19.1 instance.
- Memory capture/injection currently covers Chat Completion only; Text Completion and other request paths are not covered.
- The memory retrieval path still relies primarily on local lexical matching; there is no dedicated persistent raw-history chunk index or embedding/reranking pipeline yet.
- PNG compressed iTXt metadata and broader third-party preset compatibility remain incomplete.

## Data preservation

- Do not change the IndexedDB database name, namespace, per-chat key, or chat metadata lineage format without an explicit migration plan.
- Never clear browser site data during an upgrade; that can delete the local IndexedDB memory store.
- Keep raw source material and structured memory separate when adding historical retrieval.
- New modules must be independently disableable and must not mutate another module's data directly.
- Resource uploads must target only `unbound-uploads`; the official catalog is read-only, and the draft repository is never an import source. Legacy `user-modifications/` paths remain accepted only for compatibility.
- Keep imported resource contents as data; never execute scripts embedded in resource files.
- GitHub write tokens must not be committed or persisted in extension settings/localStorage.

## Next P0 work

1. Complete source-level audit of the main entrypoint and resource upload/import paths.
2. Integrate the module manager without moving or rewriting the memory database.
3. Complete review and merge of PR #107 after its checks and private-repository flow are accepted.
4. Perform live private-token, download, upload, and SillyTavern 1.19.1 import verification.
5. Add worldbook import support only after the preset/character-card flow is stable.

## CI and validation

- CI runs `npm test` and `npm run check`.
- The latest known workflow run for commit `5d4812c2d81afd4701a2e5173b2fd2765d8e3e1a` completed successfully.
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


## Prompt Orchestrator v1
- Added `modules/prompt-orchestrator.js`: local prompt-module registry, priority ordering, scope filtering, declared-conflict handling, character-budget guard, idempotent injection and dry-run protection.
- Integrated five optional writing modules into the existing Chat Completion prompt-ready event: world foundations, character agency, knowledge boundaries, author-mode narration and prose quality.
- Module toggles and priority state are saved in `extensionSettings.unbound-memory`; no additional model/API calls are made.
- The prompt module manager is visible in the extension panel. The existing IndexedDB memory schema and namespace were not changed.
- This is a first integration, not full module-management completion. Remaining work: lifecycle integration for memory/resource modules, terminal navigation and unified GitHub service, prompt trigger/model adapters, update/install workflow, and live SillyTavern 1.19.1 tests.


## Terminal and application module lifecycle v1 (in development)
- The extension shell is now named **无界终端** and registers prompt orchestration, memory engine, and resource center through the application module manager.
- Application modules can be independently enabled/disabled; their enabled state is persisted in extension settings.
- Memory event listeners are attached only while the memory module is enabled. The resource center is mounted/unmounted through its module lifecycle.
- The prompt orchestrator is now lifecycle-managed; its writing prompt modules remain independently switchable inside Module Management.
- Existing memory IndexedDB namespace and schema remain unchanged.
- Remaining P0: move every GitHub request behind the terminal GitHub service, add terminal navigation and resource/update views, and validate full update/install limits on the SillyTavern server side.


## Unified GitHub service v1 (in development)
- Added `core/github-service.js` as the single GitHub transport used by the terminal.
- Resource catalog reads, private downloads, personal uploads, and plugin manifest checks are routed through the shared service.
- The service enforces HTTPS and an allowlist of GitHub hosts, applies standard API headers, and accepts the personal token per request without retaining it.
- Archive URLs are generated by the same service; the browser opens the ZIP download rather than making an independent GitHub API call.
- Automated tests cover host restrictions, request headers, object-body encoding, one-time token handling, and archive URL validation.


## Plugin updater v1
- Added a SillyTavern 1.19.1 adapter method for `POST /api/extensions/update`, using the host's own request headers and explicit user/global installation scope.
- The terminal now offers server-side Git update first and keeps the GitHub ZIP archive as a fallback when the server Git pull fails.
- Automated contract tests cover request body, CSRF/request headers, unsafe extension-name rejection, and Git failure reporting.
- Live update behavior remains unverified on the user's own SillyTavern instance; ZIP fallback still requires manual replacement.


## Terminal navigation and script resources v1
- Added terminal views for Overview, Module Management, Resource Management and Plugin Updates.
- Added personal plugin-script resource type under `scripts/`; supported file formats are JS, MJS, CSS and JSON.
- Script resources can be uploaded, listed, SHA-256 verified and downloaded. The resource center deliberately disables direct import/execution for scripts.
- Catalog validation rejects script paths outside `scripts/`.


## Unified prompt assembly v1
- Memory retrieval now contributes a dynamic `memory-context` module to the Prompt Orchestrator rather than inserting a separate system message.
- Static writing modules and retrieved memory are composed into one managed system message with shared priority ordering, duplicate protection and a shared character budget.
- Prompt Orchestrator event listeners are independent from memory-engine event listeners. Disabling memory does not disable narrative prompt modules; disabling the orchestrator disables prompt injection while memory capture can continue.
- Increased the default prompt assembly budget to accommodate memory plus writing rules; memory retrieval retains its own existing per-injection cap.


## Writing module library v1
- Expanded the Prompt Orchestrator to grouped modules for world/social rules, world autonomy, causal consistency, character agency, knowledge boundaries, relationship development, user role takeover, author mode, scene direction, dialogue voice, gradual ability/secret reveals, prose quality and in-generation self-check.
- Module groups are displayed separately in Module Management; each module remains independently switchable and retains its saved state.
- The self-check is an instruction within the same generation, not a second model call.
