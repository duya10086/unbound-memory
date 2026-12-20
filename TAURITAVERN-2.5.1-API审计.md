# TauriTavern 2.5.1 API 审计记录

审计基于项目 `v2.5.1` tag 的公开源码与文档，不以 `main` 分支的新版本文档代替。

## 已在 2.5.1 源码/文档中确认

1. **聊天独立存储**：`api.chat.current.handle()` 返回 `ChatHandle`；`handle.stableId()` 返回可持久化聊天 ID；`handle.store.setJson/getJson/listKeys/deleteJson` 是 per-chat KV。参考 `docs/API/Chat.md`。
2. **会话 metadata**：`handle.metadata.get()` 读取 chat metadata；`handle.metadata.setExtension({ namespace, value })` 写入 `chat_metadata.extensions[namespace]`。参考 `docs/API/Chat.md`。
3. **扩展级全局存储**：`api.extension.store` 提供独立 KV JSON 和 Blob，数据位于数据根目录下的 `_tauritavern/extension-store/`，可随数据目录备份迁移。参考 `docs/API/Extension.md`。
4. **生成前注入**：`CHAT_COMPLETION_PROMPT_READY` 的 payload 是 `{ chat, dryRun }`；在 `src/scripts/openai.js` 的 `prepareOpenAIMessages()` 中通过 `await eventSource.emit(...)` 触发，监听器可以异步完成检索和修改 `eventData.chat` 后再继续生成。
5. **生成后剥离**：`MESSAGE_RECEIVED` 在 `src/script.js` 的回复完成流程中以 `await eventSource.emit(event_types.MESSAGE_RECEIVED, messageId, type)` 触发；之后才执行消息最终渲染，完成后再保存聊天。因此扩展可在该事件监听器内剥离机器增量块并等待记忆保存，不需要在读者可见 DOM 渲染后再清理。
6. **用户消息场记**：`MESSAGE_SENT` 在用户消息保存后触发，参数为消息索引。
7. **事件监听器时序**：`src/lib/eventemitter.js` 的 `emit()` 按顺序 `await` 每个监听器；这使得上面两个阶段都可使用异步 API。
8. **事件名**：`src/scripts/events.js` 中包含 `CHAT_CHANGED`、`CHAT_CREATED`、`MESSAGE_SENT`、`MESSAGE_RECEIVED`、`MESSAGE_EDITED`、`MESSAGE_DELETED`、`MESSAGE_SWIPED`、`MESSAGE_SWIPE_DELETED`、`CHAT_COMPLETION_PROMPT_READY` 等事件。

## 重要限制

- 普通 Legacy Chat Completion 会发出 `CHAT_COMPLETION_PROMPT_READY`。
- `src/scripts/openai.js` 的 headless Agent Prompt Assembly 显式使用 `emitPromptReady: false`，因此该插件 Beta 目前不接管 TauriTavern Agent Mode 的 headless 生成。
- 2.5.1 的公开 API 足以支持会话存储、检索、生成前注入和生成后截取；但**复制聊天是否保留 metadata 扩展字段**仍需实际操作验证。插件的自动继承依赖复制件保留 `chat_metadata.extensions['unbound-memory']`。如果未保留，不会按标题或角色卡猜测来源，可通过导入/导出显式继承。
- 本审计是源码与文档核对，不等于用户设备上的安装实测。Gemini 是否稳定遵循 JSON 增量协议仍需实际生成测试。

## 2.5.1 源码定位

- `ExtensionDEV.md`：扩展加载目录和宿主 ready。
- `docs/API/Chat.md`：ChatHandle、stableId、per-chat store、metadata、history。
- `docs/API/Extension.md`：extension-level global store。
- `src/scripts/events.js`：事件常量。
- `src/scripts/openai.js`：`prepareOpenAIMessages()` 发出并等待 `CHAT_COMPLETION_PROMPT_READY`；Agent headless runtime 关闭该事件。
- `src/script.js`：用户消息、AI 回复事件及渲染/保存顺序。
- `src/lib/eventemitter.js`：事件监听器顺序 await。
