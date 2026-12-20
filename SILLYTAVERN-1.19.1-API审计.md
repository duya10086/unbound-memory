# SillyTavern 1.19.1 兼容适配审计

目标运行环境：**SillyTavern 1.19.1**。本版本不再使用 TauriTavern 2.5.1 的宿主接口。

## 官方源码核对

- `window.SillyTavern.getContext()` 在 1.19.1 的 `public/script.js` 中暴露。
- `getContext()` 提供 `chat`、`chatId`、`getCurrentChatId()`、`chatMetadata`、`saveMetadata()`、`extensionSettings`、`saveSettingsDebounced()`、`eventSource`、`event_types`。
- `CHAT_COMPLETION_PROMPT_READY` 在 `public/scripts/openai.js` 中以 `{ chat, dryRun }` 触发，插件直接修改 `eventData.chat`。
- `MESSAGE_SENT` 在 `public/script.js` 中传入消息索引。
- `MESSAGE_RECEIVED` 在最终消息渲染前传入消息索引与生成类型。
- `CHAT_CHANGED` 传入当前聊天 ID。

## 存储与隔离

- 会话数据库和不可变快照存入浏览器 IndexedDB，数据库键包含聊天 ID。
- 只把复制继承指针写入 `chatMetadata.extensions.unbound-memory`。
- 插件设置存入 `extensionSettings.unbound-memory`。
- 无法取得聊天 ID 时拒绝加载，避免会话串库。

## 明确限制

1. 尚未在用户的 1.19.1 实例中完成实机安装验收。
2. 复制聊天是否保留 `chatMetadata.extensions.unbound-memory` 必须实测；若未保留，不自动猜测来源，使用导入/导出显式继承。
3. 目前只覆盖 Chat Completion 提示词组装路径；文本补全等路径未接入。
4. 1.19.1 稳定上下文未提供此前使用的 `searchMessages()`，当前不调用该接口。
5. 清理浏览器站点数据会删除 IndexedDB，需定期导出备份。
6. Gemini 是否稳定输出符合协议的 JSON 增量仍需真实生成验证。

## 关键保护

机器记忆块在数据库操作前从 assistant 正文剥离；会话 ID 缺失或归属不匹配时拒绝跨会话读取。
