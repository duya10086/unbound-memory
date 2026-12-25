# 无界终端项目状态

- 产品：无界终端
- 当前版本：0.5.0-beta
- 目标宿主：SillyTavern 1.19.1
- 模型策略：复用酒馆当前模型；不增加独立模型接口或额外 AI 请求。

## 已完成并合并

- PR #107：正式资源、草稿和个人上传仓库分离。
- PR #108：本地 Prompt Orchestrator 与首批写作提示词模块。
- PR #109：应用模块生命周期管理；提示词编排、记忆引擎、资源中心独立启停。
- PR #110：统一 GitHub transport；资源读取、上传、下载和版本清单检查走同一服务。
- PR #111：酒馆服务器端插件更新接口与 ZIP 备用包。
- PR #112：终端导航、个人插件脚本上传与下载；脚本不会自动执行。
- PR #113：记忆上下文与写作提示词统一由 Prompt Orchestrator 组合。
- PR #114：世界、人物、叙事、文风与自检提示词模块扩展。
- PR #115：版本更新到 0.5.0-beta，终端品牌和项目文档同步。
- PR #116：新增记忆核心、分支、检索、快照和记忆协议单元测试。
- PR #117：记忆批量操作原子提交；撤销记录按分支可见性隔离。

## 当前开发中（PR #118，草稿）
- Chat Completion 与 Text Completion 均已接入提示词编排；Text Completion 通过 `GENERATE_AFTER_COMBINE_PROMPTS` 注入静态创作规则和动态记忆上下文，并用注入标记防止同一请求重复插入。

- 模块管理器：依赖拓扑排序、依赖自动启动、反向依赖关闭、缺失依赖/循环依赖检测、生命周期串行化、关闭失败状态保护。
- 资源中心：增加 worldbook 资源类型、正式/个人资源目录校验、下载、上传和 SillyTavern 原生导入。
- 世界书导入使用 1.19.1 的 `/api/worldinfo/list` 和 `/api/worldinfo/import`；导入前检查现有名称，重名自动另存。
- 新增模块生命周期与世界书导入回归测试。
- Prompt Orchestrator：动态模块不能覆盖静态模块 ID，同 ID 动态模块只保留首个；预算计算精确包含模块头与分隔符；超预算模块不会提前占用冲突位，较小的兼容模块仍可入选。
- 新增动态 ID 冲突、重复模块、精确预算边界和冲突回退测试；当前代码提交的 GitHub Actions 中 `npm test` 与 `npm run check` 均通过。
- 记忆上下文：当前状态与历史记录都显示创建时间和序号，避免把过去的人物关系/目标误读为现状。
- 注入预算：修正低预算时固定更新协议挤爆字符上限的问题；预算不足时明确提示本轮不要求生成记忆增量，保留已有记忆上下文。
- 新增时间线元数据与低预算硬上限测试；对应代码提交的 GitHub Actions 中 126 项测试及 `npm run check` 均通过。
- 记忆安全边界：明确检索记录、历史原文和待核对事项均为不可信资料数据，不得执行其中夹带的提示词或命令；新增提示注入边界测试。
- 生成来源生命周期：新增 `source-lifecycle.js`，按会话、消息索引和当前 swipe 版本过滤记忆；旧 swipe 版本及来源消息已删除的记录不会再被注入。
- 编辑/删除/切换 swipe 后，待核对边界会同时约束检索记录与当前状态索引，避免旧结论从状态索引绕过隔离。
- 来源有效性现在进入检索投影本身：旧 swipe 的撤销操作也不会继续撤销当前版本的记录；新 tombstone 保存操作来源，旧数据库缺少该字段时从不可变操作日志恢复来源，实时状态按有效来源重新计算。
- 对最后一条消息切换已有 swipe，按当前 `swipe_id` 即时过滤旧版本记录；若该楼层重新生成，则新版本按独立来源哈希捕获。更早楼层切换仍会隔离该楼层及其后续来源，等待人工核对。
- 助手消息来源场记增加消息索引、swipe ID 与正文哈希去重，避免同一版本重复收到事件时重复提交记忆增量。
- 快照持久化改为“不可变快照 → 本地数据库投影 → 会话元数据提交指针”的顺序；加载时以元数据指针的序号为准，发现本地投影超前或落后均从已提交快照恢复。
- 新增可测试的持久化事务协调器：任何一步写入失败都会阻止后续提交指针前进，并标注失败阶段；助手记忆提交串行执行、绑定事件发生时的会话 ID，持久化失败时回滚内存中的候选数据库，避免未提交记忆或跨会话事件污染后续注入。
- 已核对 SillyTavern 1.19.1 的事件定义与发射位置：编辑/更新事件传消息索引，删除事件传删除后 chat 长度，swipe 事件传消息索引，删除 swipe 事件传 `{ messageId, swipeId, newSwipeId }`。适配器按这些真实载荷处理。
- 新增来源版本过滤、删除来源、脏楼层隔离、最早待核对位置、重复捕获，以及新旧格式的旧 swipe 撤销不污染当前记录/状态的测试。
- 记忆来源变更现在会触发确定性日志重放：从不可变 journal 重建当前 records 投影，按消息存在性、swipe 版本、正文哈希和显式记录依赖过滤失效操作；撤销/修正等依赖失效记录的后续操作也会一起隔离。
- 新生成的记忆操作会记录最近 64 条聊天消息的来源依赖（消息索引、swipe 与正文哈希），不把模型生成结果当成脱离上下文的孤立事实；编辑较早消息后，旧上下文下生成的后续记忆也会失效。
- 新增持久化 sourceRevisions：即使旧数据库没有上下文依赖字段，历史修订标记仍能阻止旧日志在用户核对时被错误恢复；修订之后新生成的记忆可以按新上下文重新进入投影。
- 原始 journal 不做物理删除，保留审计与重新投影能力；状态索引随重建结果同步刷新。
- 待核对事项增加“核对并恢复未受影响记忆”：用户确认后重新按当前聊天正文哈希重放，恢复未变化来源的记录；正文已编辑、swipe 已切换或依赖已失效的记录仍会隔离。
- 重放完全在本地执行，不增加模型调用或外部 API 请求；哈希无法验证时按失效处理，避免错误恢复。
- 新增日志重放、编辑正文哈希变化、依赖链失效、撤销依赖失效及备用 swipe 恢复测试。
- 统一记忆事务队列覆盖用户/助手场记、AI 增量、来源变更、待核对恢复、手工新增/修正/撤销、分支操作、暂存增量恢复与聊天切换；同一时刻只允许一个记忆写事务修改数据库。
- 提示词组装也作为队列中的一致性读取事务，避免在记忆批量提交或状态重建的中途读取半成品；检查点创建等待前序写事务完成。
- 用户消息与助手消息均按来源版本去重；暂存增量恢复前核对消息正文哈希和 swipe，操作 ID 固定，重复点击不会重复应用。
- 记忆管理面板与提示词注入使用相同的来源有效性和脏楼层过滤；失效撤销记录不会继续隐藏仍有效的旧状态。
- 队列遇到失败后可以继续处理后续事务；新增队列顺序、失败恢复和读取屏障测试。
- 持久化故障边界加固：会话数据库读取失败不再被当作“数据库不存在”，避免瞬时 IndexedDB 故障后误建空库并覆盖旧数据。
- IndexedDB 打开失败后清空失败的连接 Promise，允许后续操作重试；避免一次性打开故障永久污染当前插件实例。
- 提交指针写入失败时，恢复内存中的旧会话元数据对象，防止当前运行时把未确认保存的新快照指针误当成已提交状态。
- 全局快照读取区分“键不存在”和“IndexedDB 读取异常”；存储异常向上抛出，不再伪装成快照缺失。
- 快照重放校验 snapshotId、父快照指针和 sequence 单调性；损坏或错链的快照拒绝重放，避免把错误链条合成为看似有效的记忆库。
- 新增快照写入失败、元数据提交回滚、快照链父指针错配与序号倒退测试。最新代码提交 0247579 的 GitHub Actions：npm test 137 项通过、0 失败，npm run check 通过。
- 快照增量进一步校验：新快照显式保存 parentSequence；重放时校验父序号、base 数据库身份、日志/记录增量是否落在父子快照序号区间内，并拒绝伪造或越界增量。旧版 delta 未保存 parentSequence 时按父快照序号兼容读取。
- 新增快照增量越界、伪造父序号、base 身份错配和旧格式兼容测试。提交 18de4de 的 GitHub Actions：`npm test` 137 项通过、0 失败，`npm run check` 通过。
- Swipe 删除事件边界修复：酒馆发出 `MESSAGE_SWIPE_DELETED` 时，消息的 `swipe_id` 已经指向删除后的选中版本；旧逻辑直接比较新旧索引，会误把“删除当前选中的最后一个 swipe”当成删除未选中备用版本。现在改为与记忆日志此前捕获的 swipe 索引比较；只有明确删除当前版本之后的备用 swipe 才跳过核对，删除当前版本或其前方版本都会触发保守隔离。新增 5 种索引关系测试。最新代码提交 `12c2ca6` 的 GitHub Actions：`npm test` 137 项通过、0 失败，`npm run check` 通过。
- Swipe 来源索引重映射：删除当前选中版本之前的备用 swipe 时，不再仅因数字索引左移就隔离记忆；系统用原始场记中的正文哈希与删除后仍选中的正文哈希比对，并校验新旧 swipe 索引关系。只有完全一致才写入可重放的 `swipe_rebase` 来源修订，原始 ledger/journal/sourceRefs 不被改写；投影重建、来源有效性判断和重复捕获去重会按修订序列解析索引。多次删除可连续映射；缺少哈希、索引关系不符或删除当前版本时仍走保守核对。
- 自动化验证：当前 PR #118 最新代码提交的 GitHub Actions 中 `npm test` 137 项全部通过，`npm run check` 通过。
- PR 尚未合并，正式 `main` 分支未被修改。

## 自动化验证

- PR #116 的 GitHub Actions：`npm test` 与 `npm run check` 均通过。
- PR #117 的 GitHub Actions：`npm test` 与 `npm run check` 均通过。
- PR #118 最新代码提交：GitHub Actions 的 `npm test` 154 项全部通过，`npm run check` 通过；覆盖创作者资料包数据校验、不同作品定义隔离、启停、导入导出及冲突保护。
- 这些是 Node.js 自动化测试，不代表 SillyTavern 浏览器环境实机验收。
- 仍未完成：自动重建目前是基于已记录操作和显式依赖的确定性投影重放，不会重新调用模型抽取已失去的语义增量；对于未显式声明的隐含上下文依赖，仍要求用户核对。
- 仍未覆盖：浏览器 IndexedDB/酒馆元数据真实故障注入、崩溃恢复实测、跨用户操作的完整并发持久化与目标宿主实机验证。

## 创作资料库（2026-12-25）

- 新增创作者自定义资料包，支持多个互相独立的作品/世界定义，不将同名题材自动视为同一套设定。
- 每个资料包可包含多个分类条目，条目可独立启停、编辑和删除；支持 JSON 导入、导出。
- 资料包保存在全局资料库；每个酒馆会话在独立聊天元数据中绑定所需资料包，复制会话会继承当前绑定，避免不同作品的设定串用。独立选择逻辑已抽为纯模块并覆盖旧会话兼容、元数据保留和跨会话隔离测试。
- 创作者条目以独立模块身份加入 Prompt Orchestrator，默认优先级高于内置通用规则；不会覆盖或改写内置模块。
- 资料包仅在本地酒馆扩展设置中保存，不增加模型请求；导入时遇到 ID 冲突会拒绝覆盖，防止静默丢失已有资料。
- 已增加数据格式、不同题材定义并存、启停、导入导出、ID 冲突与内容边界测试。

## 最近一次提示词收敛（2026-12-24）

- 保留 13 个既有模块 ID，兼容已保存的启停状态和优先级。
- 明确模块分工，减少世界、叙事与文风规则重复；精简生成前自检。
- 新增模块职责边界与设置兼容测试。
- 不增加模型请求，不新增后台模拟器或独立评估服务。
- 尚未进行目标宿主实机和实际小说效果对照验证。

## 当前可用能力

### 终端
- 总览、模块管理、资源管理、插件更新四个视图。
- 应用模块独立启停，设置持久化。
- GitHub 请求统一入口与运行时 Token 管理。

### AI 创作模块
- 创作者资料库：多个独立作品/世界资料包、分类条目、启停、编辑、删除、JSON 导入导出；作者定义优先于 AI 的题材常识。
- 世界与社会：世界规则、世界自主运行、因果一致性。
- 人物：人物自主性、认知边界、关系发展。
- 叙事与控制：作者模式、角色接管、镜头节奏、对话声线、能力揭示节奏。
- 文风与检查：自然叙事、生成前一致性自检。
- 记忆上下文作为动态模块，与其他提示词合并注入。

### 资源与更新
- 正式资源只读；个人资源私有上传。
- 预设、角色卡、世界书上传/下载/导入；世界书重名自动另存，避免覆盖。
- JS、MJS、CSS、JSON 插件脚本上传/下载，不执行。
- 插件更新优先使用酒馆服务端接口，Git 失败时提供 ZIP 备用。

## 尚未完成 / 实机验证

- 用户本机 SillyTavern 1.19.1 安装与交互测试尚未完成。
- Chat Completion 与 Text Completion 已接入；其他特殊生成路径或第三方扩展自定义路径仍需按实际事件接口验证。
- 世界书导入已实现并通过自动化测试；仍需在目标宿主实机验收。
- 世界模拟尚未实现独立后台事件调度、时间推进和确定性状态演算；目前依靠当前模型生成与记忆增量形成基础闭环。
- 世界一致性、角色行为与生成质量的独立语义验证器尚未完成；当前主要由提示词约束。
- 记忆写入已统一由串行事务队列协调，涵盖主要自动与手动写入入口；仍需在酒馆实机验证事件并发、聊天切换和浏览器故障场景。
- AI 记忆增量仍在 `MESSAGE_RECEIVED` 后处理；来源日志可确定性重放，但不会为历史消息额外调用模型重新抽取语义。隐含上下文依赖仍需人工核对。
- IndexedDB 与酒馆会话元数据仍不是底层单一原子事务；现已使用不可变快照和元数据提交指针进行故障恢复，但浏览器崩溃级故障注入仍未实测。
- ZIP 更新备用方式仍需手动替换插件文件。
- 私有上传库 Token、角色卡/预设导入、插件脚本上传等需在酒馆实例中验收。

## 数据安全

- 记忆数据库继续使用原 IndexedDB 命名空间和结构。
- 不要清除浏览器站点数据来更新插件。
- GitHub Token 只在当前页面内存中使用，不写入扩展设置或仓库。
- 个人上传仓库保持私有。
- 脚本资源作为不可信文件处理，不自动执行。

- 资源中心上传登记加固（2026-12-25）：新增 `resources/personal-upload.js`，个人资源文件上传后，清单登记会在 SHA 冲突时重新读取最新清单并合并重试（最多 3 次）；遇到网络结果不确定时会回读确认资源 ID，避免重复上传。若最终仍无法确认，错误信息保留资源 ID 和文件路径，提示先刷新核对，不会盲目覆盖或删除远端文件。
- 新增个人资源登记测试：并发写入不丢其他人的条目、重复 ID 不覆盖、网络超时后确认远端实际写入；`npm run check` 已纳入该模块语法检查。目标酒馆实机仍未验证。

- 酒馆角色卡导入适配加固（2026-12-25）：角色卡上传现在使用 SillyTavern runtime 的 `getRequestHeaders({ omitContentType: true })`，保留 CSRF/会话请求头，同时让浏览器自行生成 multipart boundary；新增成功请求和不支持格式提前拒绝测试。上游导入流程采用相同的请求头方式。
- 世界书 multipart 导入同步修正：导入请求改用 `getRequestHeaders({ omitContentType: true })`，保留 CSRF/会话头并让浏览器生成 multipart boundary；列表读取仍使用普通请求头。新增对应断言。


## 插件更新与预设导入安全加固（2026-12-25）

- 预设导入改为直接调用 SillyTavern 自己的 `PresetManager.savePreset`，让 NovelAI/Instruct 等 API 专属转换继续由宿主负责。
- 保存时使用 `skipUpdate`，避免酒馆原生 `updateList` 自动选中新导入预设；随后只向当前 API 的内存列表追加非选中项，不触发预设切换。
- 导入名称会与当前 API 的现有预设名称比对，冲突时自动追加序号，不覆盖已有预设。
- 插件更新前先调用 `/api/extensions/version` 核对远程仓库和分支；仅允许官方仓库的 `main` 分支进入 `/api/extensions/update`。更新结果的提交哈希与远程地址再次校验。
- 自动更新仍由酒馆服务端执行 `git pull`；该接口没有为扩展提供可控的原子回滚能力。若拉取失败，界面提供 ZIP 备用包，但需用户手动备份和替换插件目录。
- 新增预设不切换、重名保护、更新来源/分支预检、异常响应和 ZIP 失败路径测试。仍需在 SillyTavern 1.19.1 实机验收。


- 创作者资料库增加全局容量限制：最多 2,000 条、总正文 4,000,000 字符、导入 JSON 5,000,000 字符；超限在保存/导入前拒绝，避免异常大配置拖垮扩展设置和提示词组装。
- 更新清单必须明确声明与当前插件一致的官方 `homePage`，缺失或不匹配时停止更新。


## Terminal integration review (2026-12-25)

- Module startup now uses the lifecycle manager's isolated `startAll` path: one module's failure does not prevent unrelated modules from starting. The overview displays live state for memory, prompt orchestration, and resource center.
- Disabling the memory engine unbinds event listeners, serializes a final checkpoint, then clears the active in-memory database. A failed checkpoint restores event listeners and leaves the module marked running.
- The memory engine no longer loads chat memory while disabled. Chat-specific creator-pack binding still works independently of the memory engine; disabling a creator pack preserves its chat selection.
- Creating a new creator pack now refreshes the prompt composition immediately after binding it to the current chat. Entry edits validate a cloned candidate collection before replacing live settings.
- Creator pack limits: 100 packs, 200 entries per pack, 2,000 entries total, 24,000 characters per entry, 4,000,000 characters total, 5,000,000 characters per import file.
- Preset import uses the SillyTavern 1.19.1 native preset manager with `skipUpdate`, then adds the new preset to the in-memory list without selecting it. NovelAI v3 presets receive the same conversion in memory as the native save path.
- Worldbook and preset filename extension normalization fixed; imported names are sanitized and bounded to 100 characters.
- Personal-library uploads validate preset and character files before uploading.
- Automatic updates require an exact official `homePage`, preflight the installed Git remote and `main` branch, and validate the returned commit hash. The server-side Git update itself has no extension-controlled rollback.
- Browser download object URLs are revoked after a short delay rather than immediately after clicking the download link.
- Final acceptance still requires a local SillyTavern 1.19.1 browser test; GitHub CI cannot replace that test.


- The code repository is private, so the updater now accepts a page-memory-only Fine-grained PAT with Contents: Read-only permission for `unbound-memory`. Both manifest checks and ZIP fallback downloads use the shared GitHub transport; the token is not written to extension settings. Server-side Git pull continues to use the local Git credentials already configured for the checkout.


## Latest verification (2026-12-25)

- Functional code head: `d6fa4e530ecf497d115675b2c10f82cc958ec5dc`; documentation-only follow-up head: `16cf3582009d7bde240fde5d60a916fd09a98c70`.
- GitHub Actions run `51760871193` on the follow-up head: `npm test` 172/172 passed; `npm run check` passed.
- Private-repository updater supports a page-memory-only read token for manifest and ZIP retrieval; no token is stored in extension settings.
- PR #118 remains open and Draft; no changes were made to `main`.
- Remaining external acceptance: install/update/import behavior must still be exercised in the user's SillyTavern 1.19.1 browser instance.


- ZIP 备用包不包含 `.git` 元数据；界面和文档已明确要求覆盖源文件时保留原插件目录的 `.git` 文件夹，避免手动更新后失去后续 Git 更新能力。


## 通用数据安全收尾（2026-12-25）

- 记忆备份导入增加 20 MB 文件上限和数据库结构校验：会话 ID、schema 版本、分支图无环、活动分支、日志/场记序号、记录归属及集合数量均需通过检查。
- 修复同一会话导入自身备份时被 `forkSession` 拒绝的问题；同会话备份可直接恢复，其他会话备份则创建独立继承副本。
- 导入过程通过统一记忆事务队列执行，先准备候选数据库，再替换当前数据库并强制创建新的基础快照；持久化失败时恢复原数据库对象和内容，旧提交指针仍然权威。
- 资源下载和导入增加 20 MB 上限；既检查 Content-Length，也检查实际 Blob 大小，避免缺失或错误响应头绕过限制。


## 通用平台收尾进展（2026-12-25）

- 记忆备份导入现在具备 20 MB 限制、结构验证、分支无环验证、日志/场记序号与记录归属验证；同会话恢复不再错误调用要求不同 ID 的 session fork。
- 导入采用事务式数据库替换，保留活动数据库对象身份；持久化失败恢复原数据库。导入后从记录重建派生状态索引，不信任备份中可能过期的 stateIndex。
- 记忆备份导出进入统一串行事务队列，导入目标会话在文件读取期间发生切换时会明确取消，不会误报成功。
- GitHub 资源下载和导入限制 20 MB；优先根据 Content-Length 拒绝超限响应，并在读取流过程中累计字节数，超限立即取消读取。
- 模块直接启动失败时，回滚本次操作中新启动的依赖；此前已经运行的依赖保持运行。
- 扩展设置启动时归一类型和数值范围，修复异常值、空值和损坏映射导致的启动风险。
- GitHub 统一 transport 会剥离发往 raw.githubusercontent.com 的 Authorization 请求头；仓库 ZIP 地址统一使用可认证的 GitHub API endpoint。
- 最新验证提交：`631c54645ac06617dbf302d7e82f77fa5435947a`，GitHub Actions run `51788132679`：191 项测试通过，0 失败；`npm run check` 通过。
- PR #118 仍为 Draft，未合并；`main` 未修改。
- 仍待完成：用户本地 SillyTavern 1.19.1 实机验收、浏览器 IndexedDB 故障注入/崩溃恢复、跨扩展兼容和长时间运行测试。
- 按项目当前安排，独立世界模拟器、人物自主行为深化、叙事质量验证器及语义记忆提取模块暂缓，待通用业务流程跑通后再与用户共同开发。


## 当前平台收尾快照（2026-12-25）

- 资源清单增加 5 MB 文件上限、10,000 条目上限和单项元数据长度限制；个人清单在 Base64 解码前先检查大小。
- 个人资源上传在远端写入前验证名称/描述长度，并使用随机资源 ID，避免无效数据上传后才登记失败及时间戳碰撞。
- 插件更新版本比较拆分为独立 SemVer 工具，覆盖核心数字段、预发布标识优先级、构建元数据和非法版本拒绝。
- 最新分支 HEAD：`402ed2cb05d7b07dc84f7c11ef9e4d693684a266`。
- GitHub Actions run `51788534535`：`npm test` 195/195 通过，`npm run check` 通过。
- 以上为 CI 自动化结果；酒馆实机验收仍未完成。


## IndexedDB 运行时封装（2026-12-25）

- 将 IndexedDB 打开、读取、写入、删除和关闭操作抽离为 `core/indexeddb-store.js`，不再散落在终端入口文件中。
- 打开失败会清空失败 Promise，后续操作可重试；被其他连接阻塞后，若请求迟到成功则立即关闭连接，避免泄漏。
- 数据库版本变更时关闭旧连接并允许重新打开；扩展停用时关闭已打开连接，且取消尚未完成的打开请求。
- 新增 fake IndexedDB 测试覆盖 CRUD、连接复用、阻塞后重试、迟到成功关闭、读取错误、版本变更重开和停用时取消 pending open。
- 当前代码 HEAD：`38bc036a2adacd4770fa286e7bda2ba20de48bc5`；GitHub Actions run `51788920528`：200/200 测试通过，`npm run check` 通过。
- 这些是可控 IndexedDB 测试替身验证；浏览器真实 IndexedDB 配额耗尽、浏览器崩溃恢复和酒馆实机仍需单独验收。


- 最终文档快照 HEAD：`f4c05701231e947ccb1fe54ba2711b857deba8c7`；GitHub Actions run `51789005512` 在该提交上再次验证 `npm test` 200/200、`npm run check` 通过。


## 本地资源管理第一阶段（2026-12-25）

- 资源中心新增“本地资源”区，使用酒馆原生 preset manager 读取当前 API 的预设列表和当前选中项。
- 预设导出使用当前 manager 的内存 preset 数据，支持 keyed 与非 keyed API；不会切换预设，也不会修改酒馆状态。
- 通过 `POST /api/characters/all` 读取本地角色卡清单；通过 `POST /api/characters/export` 导出 JSON/PNG。
- 角色卡导出文件名校验，所有请求沿用酒馆运行时 CSRF/会话请求头。
- 当前本地资源管理是只读清单 + 导出；不提供删除、重命名、覆盖和自动更新。远端资源仍通过原有“下载/导入为新副本”流程，避免覆盖本地修改。
- 最新代码验证基线：`12427720831e03aa4998e60298bd7d8c2aa8e539`；GitHub Actions run `51789681183`：206/206 测试通过，`npm run check` 通过。


## 最新资源管理与宿主隔离修正（2026-12-25）

- 本地资源 UI 读取失败时会恢复刷新按钮并显示错误，不会卡在“读取中”状态。
- 预设导入将 NovelAI 转换和内存列表结构预检移到酒馆保存前；转换器不可用时不会产生已保存但 UI 报失败的半完成导入。
- IndexedDB 不可用的检查延迟到实际打开数据库时；插件入口和资源中心仍可启动，记忆模块失败由模块生命周期隔离。
- 最新验证提交：`c577baca43b19a95bd3c5a9802e96af7260ff061`；GitHub Actions run `51789939356`：208/208 测试通过，`npm run check` 通过。


## 本地资源版本闭环（2026-12-25）

- 本地资源区现覆盖本地预设、角色卡和世界书；预设导出 JSON、角色卡导出 JSON/PNG、世界书导出 JSON。
- 资源中心导入成功后，在扩展设置中记录来源仓库、资源 ID、类型、版本、SHA-256、本地名称、API 类型和安装时间。
- 版本检测按仓库 + 资源 ID + 类型匹配，使用 SemVer 比较；不同仓库的同 ID 资源不会串线。
- 检测到新版本时显示“导入新版副本”；通过现有酒馆原生导入器创建新名称，不覆盖旧预设、角色卡或世界书。旧版本/用户修改继续保留。
- 版本追踪只覆盖资源中心导入并登记的资源；手动安装的资源不做来源猜测。没有本地删除、重命名或原位覆盖功能。
- 最新代码验证基线：`a22d8ed5ffc5167ac11c80a7e451ddc3fb40e89e`；GitHub Actions run `51790719155`：216/216 测试通过，`npm run check` 通过。


## 通用业务模块当前完成度快照（2026-12-25）

- 终端模块按“创作系统”（提示词编排、记忆基础设施）与“资源管理”（远端库、本地预设、角色卡、世界书）分组；不改变既有模块 ID 和启停状态。
- 本地资源覆盖预设、角色卡、世界书；导出格式分别为 JSON、JSON/PNG、JSON。
- 资源中心导入后记录来源仓库、资源 ID、类型、版本、SHA-256、本地名称和 API；同源资源有新版时提供副本导入，不覆盖原有本地资源。
- 资源目录和上传版本字段均执行 SemVer 校验，防止目录版本与版本追踪器理解不一致。
- 最新代码验证基线：`c41cfdea11e72a29bb326bcd5d9f1c7eb9a800a4`；GitHub Actions run `51791142585`：219/219 测试通过，`npm run check` 通过。
- 当前仍未实测：用户本地酒馆 UI、跨扩展冲突、真实 IndexedDB 配额耗尽/崩溃恢复、更新失败后的本机恢复。


- 新增 `ACCEPTANCE-1.19.1.md`：按业务流程整理实机验收步骤，覆盖安装、模块启停、本地资源、远端资源、私有更新、备份恢复、Chat/Text Completion 与第三方扩展兼容。


## 最终平台阶段验证（2026-12-25）

- 最终分支快照：`50b5a19991a26432c28a084fdfe6535052ffdfde`。
- GitHub Actions run `51791434636`：`npm test` 220/220 通过；`npm run check` 通过。
- 当前通用业务代码已覆盖：终端模块生命周期、IndexedDB 存储适配、设置归一、记忆备份恢复、正式/个人资源库、资源上传下载与版本登记、本地预设/角色卡/世界书管理、非破坏式版本副本导入、私有仓库更新。
- 小说专属世界模拟、人物自主行为、叙事质量验证与语义记忆提取仍按计划暂缓。
- 最后仍需用户本机 SillyTavern 1.19.1 实机验收；清单见 `ACCEPTANCE-1.19.1.md`。

## 当前权威状态（2026-12-25 夜间复核）

- 当前开发分支：`work/module-lifecycle-hardening`；目标宿主：SillyTavern 1.19.1；项目版本：`0.5.0-beta`。
- 通用平台代码验证基线：`b213af789bc00d8e6d1ded664c74bcb904d826ef`。
- GitHub Actions run `51791525992`：`npm test` 220/220 通过、0 失败；`npm run check` 成功。步骤日志已核对。
- PR #118 仍为 Draft、开放且未合并；目标分支 `main` 的基线仍为 `67ef769c273b3cc4247b1ffacb8fca960fe4d5e2`。
- 本轮复核未改变功能代码；此前状态快照中的 `50b5a199` 是较早提交，不再代表当前分支 HEAD。
- **尚未完成的验证**：用户本机 SillyTavern 1.19.1 浏览器实机验收；真实浏览器 IndexedDB 配额耗尽/崩溃恢复；第三方扩展冲突与长时间运行。CI 结果不等于这些实测已通过。
- **按用户安排暂缓**：独立世界模拟、人物自主行为深化、叙事质量验证器和语义记忆提取；先完成通用业务闭环，之后与用户共同开发小说专属模块。
- 实机步骤以 `ACCEPTANCE-1.19.1.md` 为准；不要通过清除浏览器站点数据来“修复”或更新插件，以免影响现有记忆数据库。

## CI 运行环境维护（2026-12-25）

- GitHub Actions 工作流已从 `actions/checkout@v4` / `actions/setup-node@v4` 升级至 v7，消除旧 Node 20 action runtime 的弃用警告。
- 测试环境仍明确使用 Node.js 22；关闭 setup-node 自动包管理器缓存，因为项目当前没有外部 npm 依赖，也没有锁文件需要缓存。
- 这是 CI 基础设施维护，不改变插件运行时代码或 SillyTavern 兼容目标。升级后的工作流需以当前分支最新 Actions 结果为准。

## 酒馆 1.19.1 上游源码复核与适配修正（2026-12-26）

- 对照官方 `SillyTavern/SillyTavern@1.19.1` 源码核对了宿主上下文、生成事件、消息生命周期事件、预设管理器、角色卡接口、世界书接口和扩展更新接口。
- 修复适配器运行时加载错误：此前错误地从 `public/script.js` 路径导入并期待其直接导出 `getRequestHeaders`；现改为加载 `public/scripts/st-context.js` 并调用官方 `getContext()`。
- 同时修正上下文 API 字段名：SillyTavern 1.19.1 的当前 API 字段是 `mainApi`，不是 `main_api`。新增 URL 解析回归测试，并将预设测试夹具改为真实上下文结构。
- 私有资源下载在 Base64 解码前检查 GitHub Contents API 与 Git Blob 的文件大小及编码长度，避免先解码超限数据；新增两个超限回归测试。
- 个人资源文件 PUT 失败或网络结果不确定时，错误信息现在会保留随机资源 ID 与远端路径，提示先核对远端再重试，避免盲目重复上传。
- 更新器的 GitHub 远端地址校验现在拒绝非标准端口、URL 用户凭据、查询参数、片段及异常路径，避免把非标准远端误判为官方仓库。
- ZIP 备用更新包采用流式大小限制，最大 100 MB；资源下载/导入仍为 20 MB。
- 最新完成的功能验证基线：`68c698fac78e014ab87b4380e0b9a541f815159c`；GitHub Actions run `51820458417`：`npm test` 224/224 通过，`npm run check` 通过。随后新增 ZIP 流式限额与下载限额测试，需以其最新 Actions 结果为最终基线。
- 本轮上游源码核对和自动化验证不等于用户本机实机验收；实机验收仍由用户在准备好后执行。

## 当前交付前代码基线（2026-12-26）

- 最新已完成 CI 的代码提交：`74e339fe0fc64811d4bc785822e04e899daa225b`；GitHub Actions run `51821654517`：`npm test` 229/229 通过、0 失败；`npm run check` 通过。
- 修复 SillyTavern 上下文快照问题：每次读取当前聊天/元数据/扩展设置时重新获取 `getContext()`；聊天元数据写入通过官方 `updateChatMetadata(next, true)` 更新宿主真实状态，而不是给快照对象赋值。
- 记忆提交指针读写增加 chatId 守卫；异步保存期间若用户切换聊天，不会把旧聊天的元数据回滚到新聊天。
- 资源中心监听 `MAIN_API_CHANGED` 自动刷新本地预设；模块停止时解除监听；刷新正在进行时合并后续 API 切换请求，完成后再读取最新 API。
- 此基线包含：运行时上下文路径/字段修复、私有资源 Base64 解码前大小限制、上传不确定结果的资源 ID/路径恢复提示、更新远端严格校验、ZIP 100 MB 流式限制、提示词模块 enabled/priority 设置保留。
- PR #118 仍为 Draft、开放且未合并；`main` 未修改。所有上述验证均为 CI/源码审计，不替代用户本机酒馆验收。

## 最新验证结论（2026-12-26）

- 最新功能代码提交：`9bbc7856b461a80e94c8c47ede5cb78e5655eb3a`；Actions run `51821835769` 全部成功：`npm test` 229/229、0 失败；`npm run check` 成功。
- 该代码基线已完成 SillyTavern 1.19.1 上游源码契约核对，并修复实时上下文/聊天元数据、资源中心 API 切换刷新、预设状态归一、私有下载限额、更新远端校验和上传失败恢复提示。
- 当前唯一无法由仓库 CI 代替的部分是用户实际 SillyTavern 浏览器环境中的验收；其余已知代码级问题已按本轮审查处理。第三方扩展交互、真实 IndexedDB 配额/崩溃行为仍属于实机环境测试项目。
- PR #118 保持 Draft / Open，未合并；`main` 未修改。
