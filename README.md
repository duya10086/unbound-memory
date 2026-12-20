# 无界·独立记忆插件（Beta）

面向 **TauriTavern 2.5.1 + Legacy Chat Completion** 的前端扩展项目。设计目标是让记忆按聊天会话独立保存，不依赖某张角色卡或某个预设。

> **当前仓库状态：开发整理中，尚未发布可安装版本。** 请暂时不要把此仓库 URL 输入酒馆的「安装扩展」窗口。完成全部源码同步、CI 验证和实际环境冒烟测试后，才会标记为可安装版本。

## 设计目标

- L1 逐轮场记：保存聊天消息引用、索引、swipe 与内容哈希；聊天原文仍以酒馆记录为准。
- L2 语义记忆：事件、人物、关系、认知、物品、线索、目标和状态。
- L3 阶段归档。
- L4 当前状态索引：从状态记录按当前分支重建。
- 人物认知必须区分主体、事实状态、信息来源、置信度；作者知道不等于人物知道。
- 行动来源区分 user_directed、ai_authored、world_autonomous 与 unknown。
- 生成前检索并注入；同一次正常生成按需输出机器增量块；生成后剥离并保存，不额外调用 Gemini 总结。
- 纠错、分支、回滚、导入导出和消息修改后的待核对机制。
- 复制会话继承依赖宿主复制 chat metadata；若 metadata 未保留，不会按标题或内容猜测来源。

## 目标安装方式

TauriTavern 第三方扩展 Git 安装器需要 Git 仓库 URL。正式发布后预计使用：

`https://github.com/duya10086/unbound-memory`

目前不要安装，直到仓库状态明确改为可安装。

## 验证范围

已在本地 Beta v0.1 压缩包上完成 28 项离线 Node 测试及 JavaScript 语法检查，并审计 TauriTavern v2.5.1 的公开 API。以上不等于用户设备上的实机验收。

详见：
- [STATUS.md](STATUS.md)
- [TauriTavern 2.5.1 API 审计](TAURITAVERN-2.5.1-API审计.md)

Agent Mode 的 headless Prompt Assembly 暂未接入。Gemini 协议遵循率、复制聊天 metadata 继承和实际扩展加载仍需实测。
