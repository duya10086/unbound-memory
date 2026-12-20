# 无界·独立记忆插件（SillyTavern 1.19.1 Beta）

**目标版本：SillyTavern 1.19.1。** 本版本使用旧版 SillyTavern UI Extension API，不依赖 TauriTavern 2.5.1。

## 更新

已将清单中的 `auto_update` 设为 `false`，避免 SillyTavern 1.19.1 对本插件执行原生 Git 自动版本检查/自动更新。插件设置面板中的“检查更新”改为通过 GitHub REST API 查询版本，不调用酒馆的 `/api/extensions/version` 或 `/api/extensions/update` Git 更新接口。发现新版本后可下载官方仓库 ZIP。

**当前浏览器扩展 API 无权安全地覆盖酒馆服务器上的插件目录，因此 ZIP 更新需要手动安装：**

1. 下载更新 ZIP 并解压。
2. 打开酒馆安装目录下的 `data/<用户目录>/extensions/third-party/unbound-memory/`（全局安装则位于 `public/scripts/extensions/third-party/`，以实际安装位置为准）。
3. 备份旧目录，将 ZIP 解压出的项目文件复制覆盖到原插件目录；不要删除浏览器中的 IndexedDB 数据。
4. 刷新酒馆页面，重新检查版本。

此方式绕过 Git `git-upload-pack` 通信，但不会修复酒馆扩展管理器自身的 Git 更新超时。
n## 安装

在 SillyTavern「扩展」→「安装扩展」中输入：

```text
https://github.com/duya10086/unbound-memory
```

安装后刷新页面，在扩展面板中启用插件。

## 当前实现

- L1 逐轮场记、L2 语义档案、L3 阶段归档、L4 当前状态索引。
- 会话数据库按聊天 ID 隔离；人物认知与作者层资料分开。
- 生成前注入相关记忆，同一次生成按需输出机器增量，不额外调用模型总结。
- 记忆协议由插件捕获、清理和注入，不依赖角色卡、预设或 Regex 脚本；聊天显示与后续提示词均有独立清理保护。
- 支持普通文本消息与 Chat Completion 多模态消息中的协议块清理。
- 支持分支、回滚、纠错、撤销、手动编辑、导入/导出。
- IndexedDB 保存记忆数据库与不可变快照；聊天 metadata 保存复制继承指针。
- 编辑、删除、swipe 变化会标记待核对事项。

## 兼容设计

角色卡和预设无需添加任何正则规则。插件在 `MESSAGE_RECEIVED` 阶段读取并移除模型输出的机器记忆块；在 `CHAT_COMPLETION_PROMPT_READY` 阶段再对即将发送的消息做一次兜底清理，避免旧聊天或旧 swipe 中残留的协议块重新进入模型上下文。AI 只接收插件筛选后的记忆注入，不需要看到机器协议原文。

## 限制与待实机验证

- 当前记忆注入仍只接入 Chat Completion 的 `CHAT_COMPLETION_PROMPT_READY`；Text Completion 等其他生成路径尚未覆盖。
- 复制聊天是否保留扩展 metadata，需在 1.19.1 实例实测；若未保留，请用导入/导出显式继承。
- Gemini 是否稳定遵循增量 JSON 协议仍需真实生成测试。
- 清理浏览器站点数据会删除 IndexedDB，请定期导出备份。
- **尚未完成用户本机实机验收；离线测试不等于安装验收。**

## 开发验证

```bash
npm test
npm run check
```
