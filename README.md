# 无界终端（SillyTavern 1.19.1 Beta）

**当前版本：0.5.13-beta**

无界终端是《无界》在 SillyTavern 中的统一入口，负责创作认知补充注入、资源管理、GitHub 交互和插件更新。当前版本不包含可运行的记忆引擎；记忆系统已独立归档到草稿库，暂缓开发。

## 当前功能

### 终端与模块管理
- 工作台、创作引擎、资源中心、设置与更新四个视图。
- 应用模块独立启停，状态保存在插件设置中。
- 当前应用模块：创作引擎、资源中心。
- 创作认知模块按主题分组，可独立启停和调整注入优先级。
- 提示词在当前生成请求中本地组合，不会额外调用模型或使用独立 API。

### 创作引擎
- 创作引擎以作者核心认知为基础，整合作品理解、世界与人物、故事生成、叙事表达、信息边界、读者体验和长篇连续性。
- 核心模块为「作者核心认知」，并保留「世界多面性与阶层视野」「人物命名与称谓认知」专项模块。
- 每项认知可独立启停、调整注入优先级；在当前生成请求中本地组合，不额外调用模型。
- 各模块可独立启停、调整注入优先级，在当前生成请求中由本地提示词编排器组合注入，复用酒馆当前模型，不额外调用模型或独立 API。
- 完整原理文档：[《无界》创作引擎基础原理 v1.1](docs/creative-engine-principles-v1.1.md)。
- 创作引擎提供作者认知，不替代角色卡、世界书和预设中的具体作品设定。

### 记忆引擎（暂缓）
- 记忆引擎已从当前插件的运行入口、应用模块列表和记忆管理界面中剥离。
- 当前插件不执行自动记录、记忆检索、记忆上下文注入或分支/快照操作。
- 原记忆引擎源码、集成参考、测试和 API 审计已归档至 [草稿库 memory-engine](https://github.com/duya10086/unbound-drafts/tree/main/memory-engine)。
- 既有浏览器 IndexedDB 数据库 `unbound-memory-st-1191` 不会被本次修改删除、清空或迁移。当前插件也不再读取它。
- 旧聊天记录中的 `<UNBOUND_MEMORY_V1>` 机器协议块仍会在提示词副本中被清理，避免旧数据泄漏给模型；这只是兼容清理，不是记忆功能。

### GitHub 与资源
- GitHub 网络请求统一经过 `core/github-service.js`，由无界终端管理。
- 正式资源库 `duya10086/u-assets-7f3c2`：公开只读。
- 个人上传库 `duya10086/unbound-uploads`：公开仓库，资源清单与下载无需 Token；主动上传资源时仍需配置具有该仓库 Contents: Read and write 权限的 Fine-grained PAT。
- 支持预设和角色卡的上传、下载及酒馆原生导入。
- 支持 JS、MJS、CSS、JSON 插件脚本上传和下载；脚本只作为普通文件保存，不会自动执行。
- 研究草稿库 `duya10086/unbound-drafts` 不进入资源导入流程。

### 插件更新
- 通过统一 GitHub 服务检查版本。
- 优先调用 SillyTavern 1.19.1 的 `/api/extensions/update` 服务端接口。
- Git 拉取失败时提供 ZIP 备用包；ZIP 方式仍需手动替换插件目录。
- 更新不应清除浏览器站点数据。

## 仓库分工

| 仓库 | 用途 |
|---|---|
| `unbound-memory` | 无界终端与当前可用插件源码 |
| `u-assets-7f3c2` | 正式发布资源 |
| `unbound-uploads` | 公开个人上传资源 |
| `unbound-drafts` | 研究稿、架构稿、实验、未发布规格与暂停开发的记忆引擎 |

个人上传库为公开仓库，读取资源不需要 Token。只有主动上传时才需要 Token；Token 只在当前页面会话中使用，不写入插件设置、IndexedDB、localStorage、源码或仓库。建议只授予 `unbound-uploads` 仓库 Contents: Read and write 权限。

## 当前技术边界

- 当前生成提示词接入 SillyTavern Chat Completion 的 `CHAT_COMPLETION_PROMPT_READY`；Text Completion 等其他生成路径尚未接入。
- 当前创作引擎通过提示词为模型提供作者认知；尚未实现独立后台世界模拟、人物状态演算或独立语义验证器。
- 世界书导入尚未接入资源中心。
- 插件脚本可上传和下载，但不会自动安装或执行。
- 插件自动更新和私有 Token 流程仍需在用户自己的 SillyTavern 1.19.1 实例中实测。

## 开发验证

```bash
npm test
npm run check
```


## 0.5.13-beta

- Correctly distinguish GitHub primary/secondary rate limits from ordinary HTTP 403 permission failures.
- Display GitHub rate-limit reset or Retry-After estimates when available.
- Cache resource catalogs in memory for five minutes and deduplicate concurrent catalog requests; clear the cache after a successful upload.


## 0.5.13-beta

- Add the Creative Engine author-cognition core and publish its v1.1 principles.
- Integrate the Creative Engine into Unbound's application-module management while retaining the existing world and naming knowledge modules.
