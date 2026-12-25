# SillyTavern 1.19.1 兼容适配审计

目标宿主：**SillyTavern 1.19.1**。

本文记录代码对照和自动化测试覆盖的接口，不代表已在用户浏览器中完成实机验收。

## 宿主上下文与生命周期

- 入口通过 `window.SillyTavern.getContext()` 获取上下文。
- 使用上下文中的 `eventSource`、`event_types`、`chat`、`chatId`、`chatMetadata`、`saveMetadata()`、`extensionSettings` 与 `saveSettingsDebounced()`。
- Chat Completion 使用 `CHAT_COMPLETION_PROMPT_READY`，在当前请求的 `eventData.chat` 中组合提示词。
- Text Completion 使用 `GENERATE_AFTER_COMBINE_PROMPTS`，在 `eventData.prompt` 中组合提示词；静态创作规则和动态记忆上下文均在当前请求内注入，不额外调用模型。
- `CHAT_CHANGED`、`CHAT_CREATED` 用于切换会话和刷新聊天绑定。
- 消息发送、接收、编辑、更新、删除、swipe 和删除 swipe 均接入来源生命周期处理。
- 提示词注入前会剥离机器记忆块，避免将协议数据再次作为聊天正文发送。

## 原生导入适配

- 角色卡导入使用 `/api/characters/import` multipart 请求；从酒馆上下文获取会话/CSRF 请求头，并让浏览器生成 multipart boundary。
- 世界书导入使用 `/api/worldinfo/list` 检查重名，再通过 `/api/worldinfo/import` 导入；重名时另存，不覆盖现有世界书。
- 预设导入使用酒馆原生 preset manager 保存；导入名称冲突时生成新名称，导入后不自动切换当前预设。
- 导入前校验角色卡、预设和世界书文件格式。

## 存储、隔离与恢复

- 会话记忆数据库和不可变快照存入 IndexedDB；会话数据库键包含稳定聊天 ID。
- 复制继承指针保存在 `chatMetadata.extensions.unbound-memory`；插件设置保存在 `extensionSettings.unbound-memory`。
- 持久化顺序为不可变快照、本地数据库投影、会话元数据提交指针；提交指针是恢复时的权威边界。
- 记忆备份导入限制 20 MB，检查 schema、分支图、日志序号、记录归属和集合数量。
- 导入当前会话的备份可直接恢复；从其他会话导入会建立独立继承副本。导入失败恢复原数据库，不推进提交指针。
- 导出在记忆事务队列中生成一致性副本；切换聊天后到达的旧会话导入请求会被拒绝。

## 安全与资源边界

- GitHub 网络请求统一经过受限 HTTPS transport；访问令牌按请求传入，不保存在服务实例中。
- 访问令牌不会转发到 raw.githubusercontent.com。
- 个人资源上传前验证文件类型，单文件最大 20 MB；资源下载/导入在读取流时限制为 20 MB，并验证清单中的 SHA-256。
- 插件脚本只作为普通文件下载，不自动执行。
- 私有仓库更新令牌只保存在当前页面内存；ZIP 备用更新需要人工备份并保留原有 `.git` 目录。

## 已知限制与待实测事项

1. 尚未在用户的 SillyTavern 1.19.1 实例中完成安装、更新和完整交互验收。
2. 复制聊天是否保留 `chatMetadata.extensions.unbound-memory` 仍需实测；若未保留，不自动猜测来源，使用显式导入/导出继承。
3. Text Completion 的扁平提示词检索相关性需要与 Chat Completion 实际对照。
4. SillyTavern 第三方扩展冲突、长时间运行、浏览器崩溃和 IndexedDB 真实故障注入尚未实测。
5. 当前没有独立后台世界时钟、事件调度器或语义世界模拟器；小说专属的人物、叙事与世界模拟深化按项目计划暂缓。
6. 记忆底层已有事务、分支、来源隔离和备份恢复；逐轮语义场记、事件大总结和高质量记忆提取仍待后续阶段。


## 本地资源读取与导出（补充）

- 本地预设通过酒馆 `scripts/preset-manager.js` 的 `getPresetManager(apiId)`、`getAllPresets()` 和 `getPresetList()` 读取；只复制当前 API 的内存预设列表，不触发选择或保存。
- 本地角色卡列表使用 `POST /api/characters/all`；角色卡导出使用 `POST /api/characters/export`，支持 JSON 和 PNG。
- 资源中心的本地资源区目前为只读清单，支持导出预设/角色卡；没有删除、重命名或覆盖本地资源的操作。
- 角色卡导出头像文件名经过本地校验；所有宿主请求使用运行时 CSRF/会话请求头。


## 预设导入失败边界（补充）

- NovelAI v3 预设转换、预设列表结构和下拉框操作能力均在调用酒馆保存接口前预检。
- 转换器缺失或预设列表不满足安全更新条件时，导入会在远端写入前失败，避免酒馆已保存但插件报告失败。


## 本地世界书与资源版本追踪（补充）

- 本地世界书列表使用 `POST /api/worldinfo/list`，读取单本世界书使用 `POST /api/worldinfo/get`；插件只提供导出，不提供删除或覆盖。
- 资源中心导入成功后记录来源仓库、资源 ID、版本、SHA-256、本地名称及类型；新版本比较使用 SemVer，且按仓库隔离 ID。
- 新版本通过酒馆原生导入器另存为新副本；不覆盖本地资源，因此不需要猜测用户是否做过本地修改。
- 手动安装、未登记来源的本地资源不会自动参与版本检测。


## 本地资源版本检测与模块分组（补充）

- 终端模块按创作系统、资源管理两个业务域分组显示，模块启停仍由原模块生命周期管理器处理。
- 本地预设、角色卡和世界书清单会与已登记来源的资源清单匹配；发现更高 SemVer 版本时提供副本导入。
- 上传表单、资源目录和安装记录共用 SemVer 比较逻辑；无效版本号不会进入资源清单。

## 上游源码复核补充（2026-12-26）

本节对照官方仓库标签 `SillyTavern/SillyTavern@1.19.1` 的源码核实；它是源码契约审计，不代表目标用户浏览器实机验收。

### 运行时上下文

- 第三方扩展适配器位于 `public/scripts/extensions/third-party/<extension>/adapters/`；从该目录向上五层再进入 `scripts/st-context.js`，得到 `public/scripts/st-context.js`。
- `st-context.js` 导出 `getContext()`；其返回对象包含 `getRequestHeaders`、`mainApi`、`getCurrentChatId`、`eventSource`、`event_types`、`chatMetadata` 等。
- `public/script.js` 本身并不直接导出 `getRequestHeaders`。适配器现已改为导入 `st-context.js` 并调用 `getContext()`，且使用真实字段名 `mainApi`。此处曾存在路径与字段名错误，已修复并添加路径回归测试。

### 生成与消息事件

- Chat Completion 在 `public/scripts/openai.js` 中触发 `CHAT_COMPLETION_PROMPT_READY`，事件数据含可修改的 `chat` 与 `dryRun`。
- Text Completion 在 `public/script.js` 的生成入口触发 `GENERATE_AFTER_COMBINE_PROMPTS`，事件数据含 `prompt` 与 `dryRun`。
- 消息来源事件已核对：`MESSAGE_SENT(index)`、`MESSAGE_RECEIVED(index, generationType)`、`MESSAGE_EDITED(index)`、`MESSAGE_UPDATED(index)`、`MESSAGE_DELETED(length)`、`MESSAGE_SWIPED(index)`、`MESSAGE_SWIPE_DELETED({ messageId, swipeId, newSwipeId })`。
- 会话事件：`CHAT_CHANGED(chatId)`、`CHAT_CREATED()`。以上事件名称均存在于 1.19.1 的 `public/scripts/events.js`。

### 本地资源接口

- 预设管理器由 `public/scripts/preset-manager.js` 导出 `getPresetManager(apiId)`；管理器公开 `getAllPresets()`、`getPresetList()`、`isKeyedApi()`、`getSelectedPresetName()` 和 `savePreset(name, settings, { skipUpdate })`。
- `getPresetList()` 中普通 API 的 `preset_names` 为名称到索引的映射；TextGen 与 Advanced Formatting API 使用名称数组。适配器分别处理这两种结构。
- 角色卡：`POST /api/characters/all` 返回列表；`POST /api/characters/export` 接收 `{ avatar_url, format }`；`POST /api/characters/import` 使用 multipart 字段 `avatar` 与 `file_type`，返回 `file_name`。
- 世界书：`POST /api/worldinfo/list` 返回 `file_id` 与显示名称；`POST /api/worldinfo/get` 接收 `{ name }`；`POST /api/worldinfo/import` 使用 multipart 字段 `avatar` 并返回 `{ name }`。导入前先检查 `entries`，重名另存。

### 更新接口

- `POST /api/extensions/version` 返回 `currentBranchName`、`currentCommitHash`、`isUpToDate`、`remoteUrl`。
- `POST /api/extensions/update` 返回 `shortCommitHash`、`extensionPath`、`isUpToDate`、`remoteUrl`。
- 更新前必须核对本地 Git 仓库、官方远端与 `main` 分支；远端 URL 校验还会拒绝非标准端口、URL 凭据、查询参数和片段。

### 下载大小限制

- 资源下载/导入仍限制 20 MB，私有 GitHub Contents API 与 Git Blob 响应在 Base64 解码前也会检查大小。
- ZIP 备用更新流式限制 100 MB；超限会取消响应流，不会先完整读入浏览器内存。

## 当前聊天上下文快照与元数据写入补充（2026-12-26）

- 1.19.1 的 `getContext()` 每次返回新的对象字面量，其中 `chatMetadata` 是当时的 `chat_metadata` 对象引用，`mainApi` 是当时 API 字段值；这些属性不是动态 getter/setter。
- 酒馆在加载/切换聊天时会重新赋值模块级 `chat_metadata`。长期持有旧 context 会读到旧聊天元数据；直接执行 `context.chatMetadata = next` 只会替换扩展自己手里的快照属性，不会更新酒馆模块级变量。
- 现有实现通过 `getLiveContext()` 在操作时重新调用 `getContext()`；写入整份聊天元数据时调用官方 `updateChatMetadata(next, true)`，然后调用 `saveMetadata()`。回滚也通过 `updateChatMetadata(before, true)` 完成。
- 记忆数据库 handle 绑定创建时的 chatId；读取/写入提交指针前都重新核对当前 chatId。异步保存失败时，只有仍处于原聊天才允许回滚，避免旧聊天的回滚覆盖新聊天元数据。
- `MAIN_API_CHANGED({ apiId })` 是 1.19.1 正式事件。资源中心在该事件后自动刷新本地预设，并在模块停用时解除监听；并发刷新时会排队补一次最新状态读取。
- 相关回归覆盖已纳入 CI；最新已完成基线见 `STATUS.md`。
