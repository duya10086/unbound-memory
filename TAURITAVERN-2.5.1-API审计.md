# TauriTavern 2.5.1 API 审计记录

审计基于项目 v2.5.1 tag 的公开源码与文档，不以 main 分支的新版本文档代替。

## 已在 2.5.1 源码/文档中确认

1. **聊天独立存储**：api.chat.current.handle() 返回 ChatHandle；handle.stableId() 返回可持久化聊天 ID；handle.store.setJson/getJson/listKeys/deleteJson 是 per-chat KV。参考 docs/API/Chat.md。
2. **会话 metadata**：handle.metadata.get() 读取 chat metadata；handle.metadata.setExtension({ namespace, value }) 写入 chat_metadata.extensions[namespace]。参考 docs/API/Chat.md。
3. **扩展级全局存储**：api.extension.store 提供独立 KV JSON 和 Blob，数据位于数据根目录下的 _tauritavern/extension-store/，可随数据目录备份迁移。参考 docs/API/Extension.md。
4. **生成前注入**：CHAT_COMPLETION_PROMPT_READY 的 payload 是 { chat, dryRun }；普通 Chat Completion 在 prepareOpenAIMessages() 中通过 await eventSource.emit(...) 触发，监听器可以异步完成检索和修改 eventData.chat 后再继续生成。
5. **生成后剥离**：MESSAGE_RECEIVED 在回复完成流程中以 await eventSource.emit(...) 触发；之后才执行消息最终渲染，完成后再保存聊天。因此扩展可在该事件监听器内剥离机器增量块并等待记忆保存。
6. **用户消息场记**：MESSAGE_SENT 在用户消息保存后触发，参数为消息索引。
7. **事件监听器时序**：eventemitter 的 emit() 按顺序 await 每个 listener。
8. **事件名**：包含 CHAT_CHANGED、CHAT_CREATED、MESSAGE_SENT、MESSAGE_RECEIVED、MESSAGE_EDITED、MESSAGE_DELETED、MESSAGE_SWIPED、MESSAGE_SWIPE_DELETED、CHAT_COMPLETION_PROMPT_READY 等事件。

## 重要限制

- 普通 Legacy Chat Completion 会发出 CHAT_COMPLETION_PROMPT_READY。
- Agent headless Prompt Assembly 显式关闭该事件，因此 Beta 目前不接管 Agent Mode 的 headless 生成。
- 复制聊天是否保留 metadata 扩展字段仍需实际操作验证。自动继承依赖复制件保留 chat_metadata.extensions['unbound-memory']。若未保留，可通过导入/导出显式继承。
- 本审计是源码与文档核对，不等于用户设备上的安装实测。Gemini 是否稳定遵循 JSON 增量协议仍需实际生成测试。
