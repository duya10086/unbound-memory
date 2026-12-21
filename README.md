# 无界·创作工具箱（SillyTavern 1.19.1 Beta）

**目标版本：SillyTavern 1.19.1。** 本项目正在从独立记忆扩展演进为模块化创作工具箱。现有记忆数据库命名空间与 IndexedDB 结构保持兼容，升级不得清除浏览器站点数据。

## 产品模块

- **记忆模块**：现有会话隔离记忆引擎，包含记录、检索、注入、人物认知隔离、分支和快照。
- **预设模块**：负责 SillyTavern 预设导入、结构识别、原始文件保留、版本差异和独立个人修改通道。
- **角色卡模块**：负责 PNG/JSON 角色卡解析、元数据识别、原始文件保留和版本差异。
- **资源中心**：通过独立 GitHub 资源仓库分发正式版与个人修改版。
- **叙事模块**：预留为未来独立模块，不与记忆引擎耦合。

## 当前开发基础（0.3.0-beta）

本轮已加入：
- 独立模块生命周期管理器，模块启动失败互相隔离。
- GitHub 资源仓库地址解析、catalog.json 校验、资源原始下载 URL 构造和公开清单读取。
- 预设 JSON 结构解析器，保留完整原始对象并识别提示词字段、变量字段。
- 角色卡 JSON 与 PNG 元数据解析基础，支持常见 chara/ccv3 PNG 文本元数据。
- 对应自动化测试。
- 管理页面基础视觉升级：分层背景、卡片层次、聚焦状态、交互反馈和响应式控件。

**注意：上述资源管理和解析目前是底层基础，不代表完整的资源中心 UI、GitHub 上传、酒馆自动安装流程已经完成。** 后续会逐步接通并进行 SillyTavern 1.19.1 实机验证。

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
- GitHub 公共读取不需要登录；写入授权方案尚待资源中心接入，不能把 ChatGPT 的 GitHub 连接误当成酒馆浏览器里的授权。
- 角色卡 PNG 的压缩 iTXt 元数据及其他非标准扩展字段仍需补充测试。
- 预设存在不同版本和第三方扩展结构，解析器必须保留未知字段，不能假定所有预设都采用同一格式。
- 尚未完成用户本机 SillyTavern 1.19.1 实机验收；CI 通过不等于安装验收。

## Plugin integration

The Unbound creative toolbox reads this catalog from its resource center. Public browsing and downloading require no token. Uploading personal variants uses a GitHub fine-grained personal access token limited to this repository with Contents read/write permission. The plugin keeps the token in page memory only and writes uploads exclusively under `user-modifications/`.


## GitHub resource center

The resource center is connected to the separate public library at `https://github.com/duya10086/u-assets-7f3c2`. It reads `catalog.json`, filters preset/character resources, and downloads catalogued files. Personal uploads use a repository-scoped fine-grained token entered at runtime; the token is not saved in extension settings or browser storage. Uploads are restricted by the UI to `user-modifications/`; official resources are kept separate. Current scope does not yet perform native SillyTavern installation/import or visual version-diff review.


## 多软件适配与酒馆导入

资源中心现在通过平台适配器注册表与具体软件交互。已实现 SillyTavern 1.19.1 适配器：
- 角色卡：调用酒馆原生 `/api/characters/import`，使用 multipart 字段 `avatar` 和 `file_type`；不传固定文件名，让酒馆自行分配名称。
- 预设：调用 `/api/presets/save`，读取当前 API 类型并使用酒馆请求头；以带导入时间的新名称保存，不覆盖原预设，也不自动切换当前预设。
- 当前适配器仅接受 JSON/PNG 角色卡与 JSON 预设。其他软件尚未接入，注册接口已预留。

导入能力依赖酒馆当前页面会话和 1.19.1 的接口，尚待用户本机实测验收。
