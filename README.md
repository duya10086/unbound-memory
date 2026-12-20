# 无界·独立记忆插件 Beta v0.1

面向 **TauriTavern 2.5.1 + 普通 Chat Completion（包括 Gemini）** 的前端扩展。记忆数据库按聊天 `stableId()` 独立保存，不依赖角色卡或预设。

## 当前实现

- 每会话独立 KV 数据库，所有读写校验稳定会话 ID。
- 生成前通过 `CHAT_COMPLETION_PROMPT_READY` 注入相关记忆、L4 当前状态索引和同一会话历史原文检索片段。
- 正常正文后按需输出 `<UNBOUND_MEMORY_V1>` 增量块；插件在消息最终渲染前剥离机器块并保存解析结果，不额外调用 Gemini 总结。
- L1 场记、L2 语义记录、L3 阶段归档、L4 可重建状态索引。
- 记录来源、事实状态、置信度、人物认知主体、可见性，以及 `user_directed / ai_authored / world_autonomous` 行动归属。
- 分支、回滚、追加式纠错/撤销、手动编辑、搜索、导入导出。
- 复制聊天通过不可变快照链继承；子会话建立独立数据库，每 50 次提交建立完整检查点。
- 源消息编辑、删除或切换 swipe 后，相关记忆进入待核对状态，受影响来源暂不注入。

## 安装

将 `unbound-memory` 文件夹放入 TauriTavern 扩展目录，例如：

`data/default-user/extensions/unbound-memory/`

然后在扩展管理器启用并刷新。**当前仓库是 Beta 开发版本；在你的 TauriTavern 环境完成冒烟测试前，不建议把 main 分支当作稳定发行版。**

## 开发与测试

需要 Node.js 22 或更高版本：

```bash
npm test
npm run check
```

GitHub Actions 会在 push 到 main 和 pull request 时运行测试与语法/manifest 检查。

## 重要限制

1. 依据 TauriTavern v2.5.1 公开源码/API 编写；详细依据见 `TAURITAVERN-2.5.1-API审计.md`。宿主实际加载、事件参数与生成链路仍需本机验证。
2. 仅支持普通 Legacy Chat Completion；Agent Mode 的 headless Prompt Assembly 不触发普通 prompt-ready 事件，当前未接入。
3. Gemini 不保证每轮严格遵循机器增量协议。解析失败时正文保留、机器块剥离并进入待核对流程；不会自动补发模型请求。
4. 当前检索是本地词项/实体匹配，不是向量语义检索。
5. 复制会话自动继承依赖宿主复制时保留 `chat_metadata.extensions['unbound-memory']`；若未保留，使用面板导入/导出显式继承，不根据标题猜测来源。
6. 全局快照暂不自动清理，避免误删仍被复制会话引用的快照。
7. 尚未完成用户本机 TauriTavern + Gemini 实机验收；Beta 离线测试不能替代实机测试。
