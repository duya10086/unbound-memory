# 无界·创作工具箱（SillyTavern 1.19.1 Beta）

**目标版本：SillyTavern 1.19.1。** 本项目正在从独立记忆扩展演进为模块化创作工具箱。现有记忆数据库命名空间与 IndexedDB 结构保持兼容，升级不得清除浏览器站点数据。

## 产品模块

- **记忆模块**：现有会话隔离记忆引擎，包含记录、检索、注入、人物认知隔离、分支和快照；可独立启停，停用时解绑自动事件并隐藏工作区。
- **预设模块**：已有 JSON 结构识别和酒馆原生导入适配；完整独立管理页面、版本差异和个人修改工作流仍在开发。
- **角色卡模块**：已有 PNG/JSON 解析和酒馆原生导入适配；完整独立管理页面、压缩 iTXt 支持和版本差异仍在开发。
- **资源中心**：通过独立 GitHub 资源仓库分发正式版与个人修改版；可独立启停，不影响记忆模块。
- **叙事模块**：预留为未来独立模块，不与记忆引擎耦合。

## 当前开发基础（0.4.0-beta）

本轮已加入：
- 模块生命周期管理器已接入主入口，记忆引擎和 GitHub 资源中心具有持久化的独立启停设置；启动失败互相隔离。预设与角色卡解析/导入能力尚未拆成独立生命周期模块。
- GitHub 资源仓库地址解析、catalog.json 校验、资源原始下载 URL 构造和公开清单读取。
- 预设 JSON 结构解析器，保留完整原始对象并识别提示词字段、变量字段。
- 角色卡 JSON 与 PNG 元数据解析基础，支持常见 chara/ccv3 PNG 文本元数据。
- 对应自动化测试。
- 管理页面基础视觉升级：分层背景、卡片层次、聚焦状态、交互反馈和响应式控件。

**当前边界：** 资源中心 UI、GitHub 个人修改版上传和酒馆原生导入入口已经接通；上传前会校验文件与清单，清单提交失败时会核对远端状态并尝试回滚未登记文件。文件与清单仍是两个 GitHub 提交，回滚并非原子事务。尚未完成完整版本差异界面、预设/角色卡独立模块页面和用户本机 SillyTavern 1.19.1 实机验收。

## GitHub 资源仓库规范（规划）

资源仓库与插件代码仓库分离。正式版与个人修改版必须物理分目录保存，上传个人修改不会覆盖正式资源。每个资源通过 catalog 条目记录稳定 ID、类型、版本、路径、格式、来源版本和 SHA-256。

建议目录：

```text
library/
├── catalog.json
├── official/
│   ├── presets/
│   └── characters/
└── user-modifications/
    ├── presets/
    └── characters/
```

## 更新

manifest 中的 `auto_update` 保持 `false`，避免 SillyTavern 1.19.1 原生 Git 自动版本检查触发 `git-upload-pack` 超时。插件版本检查通过 GitHub REST API 查询；浏览器端无法直接覆盖酒馆服务器文件，插件更新目前仍需下载 ZIP 后手动替换。

## 开发验证

```bash
npm test
npm run check
```

## 已知边界

- 记忆注入当前仍接入 Chat Completion 的 `CHAT_COMPLETION_PROMPT_READY`；Text Completion 等路径尚未覆盖。
- GitHub 公共读取不需要登录；上传个人修改版需要在资源中心运行时输入仅限资源仓库 Contents 读写权限的 Fine-grained PAT，不能把 ChatGPT 的 GitHub 连接误当成酒馆浏览器里的授权。
- 角色卡 PNG 的压缩 iTXt 元数据及其他非标准扩展字段仍需补充测试。
- 预设存在不同版本和第三方扩展结构，解析器必须保留未知字段，不能假定所有预设都采用同一格式。
- 尚未完成用户本机 SillyTavern 1.19.1 实机验收；CI 通过不等于安装验收。

## Plugin integration

The Unbound creative toolbox reads this catalog from its resource center. Public browsing and downloading require no token. Uploading personal variants uses a GitHub fine-grained personal access token limited to this repository with Contents read/write permission. The plugin keeps the token in page memory only and writes uploads exclusively under `user-modifications/`.


## GitHub resource center

The resource center is connected to the separate public library at `https://github.com/duya10086/u-assets-7f3c2`. It reads `catalog.json`, filters preset/character resources, downloads files with SHA-256 verification, and supports personal uploads under `user-modifications/` using a repository-scoped fine-grained token entered at runtime. Native SillyTavern import actions are available through the 1.19.1 adapter. Visual version-diff review and live host acceptance remain outstanding.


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
