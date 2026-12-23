# 无界·创作工具箱（SillyTavern 1.19.1 Beta）

**目标版本：SillyTavern 1.19.1。** 本项目正在从独立记忆扩展演进为模块化创作工具箱。现有记忆数据库命名空间与 IndexedDB 结构保持兼容，升级不得清除浏览器站点数据。

## 产品模块

- **记忆模块**：现有会话隔离记忆引擎，包含记录、检索、注入、人物认知隔离、分支和快照。
- **预设模块**：负责 SillyTavern 预设导入、结构识别、原始文件保留、版本差异和独立个人修改通道。
- **角色卡模块**：负责 PNG/JSON 角色卡解析、元数据识别、原始文件保留和版本差异。
- **资源中心**：分别连接正式资源库、研究草稿库和个人上传库；草稿不进入可导入清单。
- **叙事模块**：预留为未来独立模块，不与记忆引擎耦合。

## 当前开发基础（0.4.0-beta）

本轮已加入：
- 独立模块生命周期管理器，模块启动失败互相隔离。
- GitHub 资源仓库地址解析、catalog.json 校验、资源原始下载 URL 构造和公开清单读取。
- 预设 JSON 结构解析器，保留完整原始对象并识别提示词字段、变量字段。
- 角色卡 JSON 与 PNG 元数据解析基础，支持常见 chara/ccv3 PNG 文本元数据。
- 对应自动化测试。
- 管理页面基础视觉升级：分层背景、卡片层次、聚焦状态、交互反馈和响应式控件。

**当前边界：** 资源中心 UI、GitHub 个人修改版上传和酒馆原生导入入口已经接通；但尚未完成完整版本差异界面、独立模块启停和用户本机 SillyTavern 1.19.1 实机验收。

## GitHub 资源仓库

资源分为三个独立仓库，插件源码另存于本仓库：

| 仓库 | 用途 | 插件权限 |
|---|---|---|
| `duya10086/u-assets-7f3c2` | 正式发布资源 | 公开只读 |
| `duya10086/unbound-drafts` | 研究、架构、实验和未完成规格 | 不接入资源导入 |
| `duya10086/unbound-uploads` | 用户个人预设、角色卡、世界书和原始资源 | 私有仓库；运行时 Token 读写 |

个人上传库使用独立 `catalog.json`。预设存放于 `presets/`，角色卡存放于 `character-cards/`。正式资源库不接受资源中心上传；草稿库不作为可导入资源源。

资源中心可公开读取正式资源。访问私有个人上传库时，用户在当前页面输入仅限 `unbound-uploads` 仓库 Contents 读写权限的 Fine-grained PAT。令牌只保存在页面内存，不写入插件设置、IndexedDB、localStorage 或源码。个人上传与正式发布必须经过独立审核和复制流程。

详细约定见 [resources/README.md](resources/README.md)。

## 更新

manifest 中的 `auto_update` 保持 `false`，避免酒馆原生自动更新流程在当前网络环境下触发 `git-upload-pack` 超时。无界终端通过统一 GitHub 服务检查版本，优先调用 SillyTavern 1.19.1 的 `/api/extensions/update` 服务器接口更新已安装的 Git 仓库；若 Git 拉取失败，则提供 ZIP 备用包。ZIP 仍需手动替换插件目录。

## 开发验证

```bash
npm test
npm run check
```

## 已知边界

- 记忆注入当前仍接入 Chat Completion 的 `CHAT_COMPLETION_PROMPT_READY`；Text Completion 等路径尚未覆盖。
- 正式资源公开读取不需要登录；私有个人上传库的目录读取、文件下载和上传均需要在资源中心运行时输入仅限 `unbound-uploads` 的 Fine-grained PAT。ChatGPT 的 GitHub 连接不等于酒馆浏览器里的授权。
- 角色卡 PNG 的压缩 iTXt 元数据及其他非标准扩展字段仍需补充测试。
- 预设存在不同版本和第三方扩展结构，解析器必须保留未知字段，不能假定所有预设都采用同一格式。
- 尚未完成用户本机 SillyTavern 1.19.1 实机验收；CI 通过不等于安装验收。

## Plugin integration

The resource center separates public official resources from private personal uploads. It never loads the draft repository as an importable catalog. Public official downloads require no token; private personal catalog reads, downloads and uploads use a Fine-grained PAT restricted to `unbound-uploads` with Contents read/write permission. The token stays in page memory only.

## GitHub resource center

The resource center reads the official catalog from `u-assets-7f3c2` and, when the user enters the private repository token, merges personal resources from `unbound-uploads`. Presets are uploaded under `presets/`; character cards under `character-cards/`. Private files are retrieved through the authenticated Contents API, with a Git Blob fallback for files above the inline Contents response limit. SHA-256 verification is retained. The draft repository is not exposed to import or upload actions.

The repository separation and authenticated access have automated tests. Live private-token behavior and SillyTavern 1.19.1 installation/import still require real-instance verification.


## 多软件适配与酒馆导入

资源中心现在通过平台适配器注册表与具体软件交互。已实现 SillyTavern 1.19.1 适配器：
- 角色卡：调用酒馆原生 `/api/characters/import`，使用 multipart 字段 `avatar` 和 `file_type`；不传固定文件名，让酒馆自行分配名称。
- 预设：调用 `/api/presets/save`，读取当前 API 类型并使用酒馆请求头；以带导入时间的新名称保存，不覆盖原预设，也不自动切换当前预设。
- 当前适配器仅接受 JSON/PNG 角色卡与 JSON 预设。其他软件尚未接入，注册接口已预留。

导入能力依赖酒馆当前页面会话和 1.19.1 的接口，尚待用户本机实测验收。

## AI 接口依赖原则

无界·创作工具箱不要求用户单独配置第二套 AI 接口，也不依赖独立模型服务、额外 API Key 或额外模型额度。

功能实现优先采用本地规则、状态机、索引和检索。需要语言模型能力时，只能复用 SillyTavern 当前会话已配置的主模型正常生成流程，不得由插件在后台另发模型请求。

记忆、原始历史检索、人物档案与关系、人物成长、世界模拟和剧情导演仍是产品方向，不会因为移除副模型依赖而整体删除。原本依赖独立模型的摘要、向量化、重排序、人物分析或事件生成能力，必须改成本地方案或主模型流程；如果无法在不增加独立接口的情况下实现，则不纳入功能。


## Prompt modules (v1)
The local Prompt Orchestrator composes independently enabled writing modules and injects them into SillyTavern's existing Chat Completion prompt lifecycle. Modules support priorities, scopes, declared conflicts, a global character budget and duplicate-injection protection. This does not make additional model requests or require a separate API. The initial modules cover world foundations, character agency, knowledge boundaries, author-mode narration and prose quality. The first integration currently targets `CHAT_COMPLETION_PROMPT_READY`; other generation paths remain pending.


## Unbound Terminal and module lifecycle
The extension panel is the Unbound Terminal entry point. It registers the Prompt Orchestrator, memory engine, and resource center through the application module manager. These application modules can be enabled or disabled independently, and their states are persisted in extension settings. AI-writing prompt modules are managed within the Prompt Orchestrator. The terminal/GitHub service unification and complete update/install workflow are still being implemented.


## Unified GitHub transport
All GitHub network requests initiated by the UI extension are routed through `core/github-service.js`, owned by Unbound Terminal. The service centralizes HTTPS/host validation, API headers, JSON requests, archive URL generation, and per-request token handling. Fine-grained tokens are never retained by the service. Resource catalog access, downloads, personal uploads and update-manifest checks use this transport.


## Plugin updater (v1)
The terminal checks the plugin manifest through the shared GitHub service. It first offers SillyTavern 1.19.1's own server-side extension update endpoint, with an explicit user/global installation scope. If the server-side Git pull fails (for example, a GitHub transport timeout), the terminal keeps a ZIP archive fallback. The update API and ZIP fallback do not clear or migrate the existing IndexedDB memory database. Reload SillyTavern after a successful update.


## Resource scripts and terminal navigation
The resource center can store and download personal plugin scripts under `scripts/` (JS, MJS, CSS and JSON). Scripts are treated as untrusted data and are never executed by the resource center. The terminal UI is divided into Overview, Module Management, Resource Management and Plugin Updates views.


## Unified prompt assembly
Memory retrieval is now a dynamic module inside the Prompt Orchestrator. Static writing rules and the current session's retrieved memory are composed into one managed system message, ordered by priority and constrained by a shared character budget. The Prompt Orchestrator and memory engine have separate event lifecycles: disabling memory stops capture/retrieval but does not disable narrative prompt modules.


## Expanded writing module library
The Prompt Orchestrator now includes grouped, independently switchable modules for world foundations and autonomous world activity, causal consistency, character agency and knowledge, relationships, role takeover, narrative direction, dialogue voices, gradual ability/secret reveals, prose quality and in-generation consistency checks. These modules are model-agnostic and run inside the existing generation request; they do not make additional AI calls.
