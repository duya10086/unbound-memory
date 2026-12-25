# 无界终端（SillyTavern 1.19.1 Beta）

**当前版本：0.5.0-beta**

无界终端是《无界》在 SillyTavern 中的统一入口。它负责模块管理、资源管理、GitHub 交互和插件更新；AI 创作能力由模块管理器组织，不绑定 Gemini 或其他特定模型。

## 已可使用的功能

### 终端与模块管理
- 终端分为总览、模块管理、资源管理和插件更新四个视图。
- 应用模块可独立启停，状态保存在插件设置中。
- AI 创作提示词模块按世界与社会、人物、叙事与控制、文风与检查分组，可独立启停。
- Chat Completion 与 Text Completion 均接入本地提示词编排；记忆检索上下文、内置创作规则和创作者资料包在同一次生成请求中组合，不增加模型请求。
- 创作资料库支持创建多个独立资料包、分类条目、启停、编辑、删除及 JSON 导入导出；资料包在全局资料库保存，但每个聊天独立绑定所需资料包，避免不同作品设定串用。创作者定义优先于 AI 对题材的通用印象；单条不超过 24,000 字符，所有资料总量不超过 4,000,000 字符，导入文件不超过 5,000,000 字符。
- 提示词在当前生成请求中本地组合，不会额外调用模型或使用独立 API。

### AI 创作与记忆
- 世界运行与社会逻辑、场外人物行动、世界因果一致性。
- 人物自主性、人物认知边界、关系自然发展。
- 作者自主叙事、用户接管任意角色、镜头节奏、人物声线、能力与秘密的揭示节奏。
- 生成前一致性自检提示。
- 会话隔离记忆、检索、人物认知隔离、记忆增量协议、分支、回滚、快照、导入和导出。
- 记忆检索作为动态提示词模块加入 Prompt Orchestrator，与叙事规则合并为一个受预算控制的系统消息。

### GitHub 与资源
- GitHub 网络请求统一经过 \`core/github-service.js\`，由无界终端管理。
- 正式资源库 \`duya10086/u-assets-7f3c2\`：公开只读。
- 个人上传库 \`duya10086/unbound-uploads\`：私有仓库，运行时输入 Fine-grained PAT。
- 支持预设、角色卡和世界书的上传、下载及酒馆原生导入。
- 个人资源登记采用清单 SHA 冲突重读与合并重试；遇到网络结果不确定时会回读确认，失败提示保留已上传文件的资源 ID 和路径，避免盲目重复上传。
- 支持 JS、MJS、CSS、JSON 插件脚本上传和下载；脚本只作为普通文件保存，不会自动执行。
- 研究草稿库 \`duya10086/unbound-drafts\` 不进入资源导入流程。

### 插件更新
- 通过统一 GitHub 服务检查版本。
- 优先调用 SillyTavern 1.19.1 的 \`/api/extensions/update\` 服务端接口。
- Git 拉取失败时提供 ZIP 备用包；ZIP 方式仍需手动替换插件目录。
- 更新不应清除浏览器站点数据；记忆数据库继续保存在原 IndexedDB 命名空间中。

## 仓库分工

| 仓库 | 用途 |
|---|---|
| \`unbound-memory\` | 无界终端与插件源码 |
| \`u-assets-7f3c2\` | 正式发布资源 |
| \`unbound-uploads\` | 私有个人上传资源 |
| \`unbound-drafts\` | 研究稿、架构稿、实验和未发布规格 |

个人上传库 Token 只在当前页面会话中使用，不写入插件设置、IndexedDB、localStorage、源码或仓库。建议只授予 \`unbound-uploads\` 仓库 Contents: Read and write 权限。

## 当前技术边界

- Chat Completion 使用 \`CHAT_COMPLETION_PROMPT_READY\`；Text Completion 使用 \`GENERATE_AFTER_COMBINE_PROMPTS\`。两条路径均支持内置规则、创作者资料包和动态记忆上下文；Text Completion 的扁平提示词检索相关性仍需实机对照。
- 世界模拟目前由模型在当前生成请求中依照提示词推进；尚无独立后台时钟、事件调度器或确定性社会模拟器。世界模拟与小说专属叙事深化按当前计划暂缓。
- 世界一致性和生成评估目前以提示词约束为主，尚未实现完整的独立语义验证器。
- 世界书通过酒馆原生 `/api/worldinfo/list`、`/api/worldinfo/get` 与 `/api/worldinfo/import` 管理；支持本地列表、导出和导入，导入前检查重名，必要时自动另存，避免覆盖现有世界书。
- 插件脚本可上传和下载，但不会自动安装或执行。
- 插件自动更新和私有 Token 流程仍需在用户自己的 SillyTavern 1.19.1 实例中实测。

## 开发验证

\`\`\`bash
npm test
npm run check
\`\`\`


## Import and update safeguards

- Presets are saved through SillyTavern's native preset manager, including API-specific handling; imports receive a unique name and do not switch the active preset.
- Character JSON/PNG, preset JSON, and worldbook JSON are validated before personal-library upload.
- Automatic extension updates first verify the installed Git remote and branch against the official repository; only the official `main` checkout is eligible for the server-side update endpoint.
- The updater does not claim transactional rollback: if SillyTavern's `git pull` fails, use the ZIP fallback only after backing up the extension directory and checking the server-side Git state.
- The terminal attempts all independent modules during startup, reports each module's live state, and persists the memory database before disabling the memory engine.
- Creator packs remain chat-scoped even when the memory engine is disabled; disabling a pack does not erase the chat's selection.


### Private repository updates

The updater supports private repositories without persisting credentials. Enter a Fine-grained Personal Access Token with **Contents: Read-only** access to `duya10086/unbound-memory` in the update panel. The token remains in the current page's memory only and is used for manifest/ZIP downloads; the SillyTavern server's Git update still relies on the Git credentials already configured for that installation.


ZIP 备用更新包不包含 Git 元数据。手动覆盖时请先备份原插件目录，并保留原有的 `.git` 文件夹（如果存在），否则后续酒馆 Git 更新将无法使用。


- 资源下载和导入共用 20 MB 文件大小上限；优先检查响应的 Content-Length，并在读取后再次检查实际 Blob 大小，避免不可信清单引导下载超大文件。
- 记忆备份导入先进行结构、分支关系、记录、日志和数量校验；支持导回当前会话，也支持从其他会话独立继承。导入失败会恢复原数据库，并且不会推进快照提交指针。


## 通用数据与运行安全

- 扩展设置在启动时进行类型归一和数值边界校验，损坏或旧格式设置不会直接污染模块启动。
- 记忆备份导入支持恢复当前会话或从其他会话独立继承；导入前验证数据库结构和分支关系，失败时回滚内存数据。
- 记忆备份导入文件最大 20 MB；资源下载和导入采用流式 20 MB 上限，避免先将超大响应完整读入内存。
- 模块启动失败时，会回滚该次启动过程中刚启动的依赖；原本已运行的依赖不会被误关闭。
- 资源下载/导入使用 SHA-256 校验；私有 GitHub 凭据不会转发给 raw 内容域名。


- 资源清单最大 5 MB、最多 10,000 项；单项描述、预览和版本元数据均有长度限制，避免异常清单造成过量内存和 UI 负担。
- 上传前校验资源名称/描述长度，使用随机唯一资源 ID，降低并发上传时 ID 冲突概率。
- 插件更新使用 SemVer 版本比较，正确处理数字版本段、预发布版本、构建元数据和禁止降级。


- IndexedDB 存储已独立封装：打开失败可重试；被其他连接阻塞后即使迟到成功也会关闭泄漏连接；版本变更会关闭旧连接并允许重开；扩展停用时关闭连接。


- 资源中心新增本地资源区：读取当前 API 的本地预设、角色卡和世界书，标记当前预设，支持导出预设 JSON、角色卡 JSON/PNG、世界书 JSON。导入资源时记录来源仓库、资源 ID、版本和本地名称；发现新版时可选择以新副本方式导入，不覆盖原有资源或用户修改。当前不提供本地删除、重命名或原位覆盖。


- IndexedDB 不可用时不会在插件入口加载阶段直接崩溃；只有记忆存储实际启动时才报告存储不可用，模块管理器可隔离记忆模块故障，其他模块继续运行。
- 预设导入会在写入酒馆前完成 API 专属转换与内存列表预检，避免转换器缺失时出现“提示导入失败、实际已保存”的不一致。


- 版本追踪仅针对由资源中心导入并记录过来源的本地资源；手动安装的旧资源不会自动猜测来源。更新检测按来源仓库、资源 ID、类型和 SemVer 版本比较。
- 新版始终以独立副本导入，旧版本和本地修改保留；导入新版后记录新副本，避免反复提示同一版本。


- 资源中心将模块按“创作系统”和“资源管理”分组展示；资源管理包含远端资源、本地预设、角色卡、世界书及非破坏式版本副本导入。
- 资源清单版本、上传表单和已安装资源登记统一使用 SemVer 校验；非法版本会在文件上传/导入前被拒绝。


## 实机验收

代码自动化测试不能替代真实酒馆环境验证。按 [SillyTavern 1.19.1 实机验收清单](ACCEPTANCE-1.19.1.md) 逐项检查安装、模块启停、本地资源、远端上传/导入、私有更新、记忆备份恢复和生成入口兼容性。

- 私有资源下载在 Base64 解码前检查 GitHub 文件与 Blob 大小，资源仍限制 20 MB；ZIP 更新备用包采用流式 100 MB 上限。
- 个人资源文件上传若遇到网络错误或结果不确定，界面会保留资源 ID 与远端路径，要求先刷新核对，避免盲目重复上传。
- SillyTavern 1.19.1 适配器从官方 `public/scripts/st-context.js` 读取 `getContext()`；当前 API 字段使用 `mainApi`，不直接假定 `public/script.js` 导出请求头方法。
