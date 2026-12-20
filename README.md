# 无界·独立记忆插件 Beta v0.1

面向 **TauriTavern 2.5.1 + Chat Completion（包括 Gemini）** 的前端扩展。记忆数据库按聊天 `stableId()` 独立保存；不依赖角色卡或预设。

## 已实现的功能
- 每会话独立 KV 数据库；所有读写以 `stableChatId` 校验。
- 生成前通过 `CHAT_COMPLETION_PROMPT_READY` 注入当前会话检索结果，并调用 TauriTavern `searchMessages()` 检索同一会话的历史原文片段。
- 模型在正常正文后按需输出 `<UNBOUND_MEMORY_V1>` 增量块；插件在 `MESSAGE_RECEIVED` 阶段剥离后再进入消息渲染。
- 同一轮生成完成，不额外调用 Gemini 总结。
- L1 场记只保存聊天消息引用、索引、swipe 与哈希；原文仍以聊天记录为准。
- L2 事件、人物、关系、认知、物品、线索、状态和目标记录；L3 阶段归档；L4 当前状态索引会随分支自动重建。
- 人物认知主体、事实状态、置信度、来源引用和可见性标记；事件还区分用户明确控制、AI 自主创作与世界自主发生。
- 分支创建/切换、追加式撤销、回滚分支、手动快照、导入导出；可在面板中手动新增、修正和撤销记录。
- 复制会话默认继承：每次记忆提交产生不可变全局快照链（增量记录 + 每 50 个提交的完整检查点），并在会话 metadata 保存快照指针。复制聊天若继承该 metadata，新 stableId 会重建快照并创建独立记忆库。
- 编辑、删除、切换 swipe 后标记相关记忆待核对，并暂时停止注入受影响楼层及其后续来源的记录；用户核对后可恢复。

## 安装
把 `unbound-memory` 文件夹放到 TauriTavern：

`data/default-user/extensions/unbound-memory/`

然后在扩展管理器启用并刷新。

## 快照继承实现

- 每个聊天的主数据库保存在 per-chat KV。
- 全局快照采用不可变增量链：首个快照为完整基准，后续只保存新增场记、增量日志、记录变更和轻量状态投影。
- 每 50 个提交自动建立完整检查点；复制聊天时从指针重建当时状态，再为新会话创建自己的基准快照。
- 这样复制时继承的是当时的完整记忆，同时避免每轮都重复存一份完整数据库。

## 数据存储
- 每会话主库：TauriTavern `api.chat.current.handle().store`。
- 复制继承快照：TauriTavern `api.extension.store` 的不可变快照 key。
- 会话 lineage 指针：`handle.metadata.setExtension({ namespace: 'unbound-memory', value })`。
- 不把记忆正文塞进聊天历史、角色卡或预设。

## 重要限制
1. 当前 Beta 已依据 TauriTavern v2.5.1 tag 的公开源码/API 编写；详细依据见 `TAURITAVERN-2.5.1-API审计.md`。仍需在实际安装环境中验证事件、Gemini 服务端输出格式和复制聊天的 metadata 复制行为。
2. 生成前钩子是普通 Legacy Chat Completion 路径；TauriTavern Agent 的 headless Prompt Assembly 不触发普通 `CHAT_COMPLETION_PROMPT_READY`，因此 Agent Mode 尚未接入。
3. Gemini 不保证每次都严格遵守 JSON 增量协议。解析失败时正文仍保留，机器块被剥离并进入待核对区；不会额外发起模型调用补救。
4. 目前检索是本地词项/实体匹配，不是向量语义检索；没有自动总结服务。
5. 复制会话自动继承依赖宿主复制聊天时保留 `chat_metadata.extensions['unbound-memory']`。若宿主不复制 metadata，插件不会按标题或内容猜测来源；可通过导出/导入功能显式继承。
6. 全局快照采用不可变存储，当前不自动清理旧快照，以免误删仍被复制会话引用的快照。后续会加入引用追踪与安全清理。

## 离线测试
在本目录运行 `npm test`。当前 28 项离线测试覆盖记忆核心和机器块解析；它们不替代 TauriTavern / Gemini 实机测试。
