# Lumia Core 边界备忘录（功能设计视角）

> 性质：设计思考，仅供评审；不含代码改动、不涉及部署。
> 依据：`src/lib/agent/*`、`src/lib/context/*`、`src/lib/skills/*`、`src/lib/{kb,kbStore,srs,study,memory}.ts`、`src/lib/mcp/*`、`docs/agent-design.md`、`docs/agent-architecture-audit.md`。
> 结论口径：**core = 一组可被别人调用的合同，不是一个"什么都有"的功能集合。**

## 0. 一句话结论

Lumia Chat 里真正够格进 core 的，只有「一次对话运行」这一条主链 + 它的 5 个合同（模型、工具、上下文、知识/记忆读取、事件与存储端口）；现有的 13 个插件里只有 `kb`、`mcp` 具备跨产品语义，其余全部是 app 场景。**先解耦再拆包**：当前有 3 处硬耦合，不解开就抽包，只会得到一个"带 localStorage 和 Vite 的假 core"。

## 1. 结论（6 条）

1. **core 的最小不可拆集是 6 个合同，不是 6 个功能**：运行循环、模型适配、工具协议、上下文装配、知识与记忆读取、事件/存储端口。合同 = 数据类型 + 纯函数或端口 + 失败语义 + 事件，缺一不进。
2. **知识层进 core 的是接口与调度语义，不是内容源**。知识库条目、Notion、学习课件、记忆条目、产物，在 core 里统一为 `KnowledgeSource` 实现；core 只认 `Chunk {sourceId, heading, score}`。
3. **三档模式（fast/auto/deep）是 app 的 UX，不是 core 的概念**。它现在污染了 4 处：`BUDGET[mode]`（`piRunner.ts:28`）、`ToolContext.mode`（`plugins/types.ts:24`）、`webPlugin` 的 deep 参数、`ChatPreferences` 的三档文案。core 应以 `TurnPolicy` 取代，由自适应编排产出并带 reason。
4. **Live2D、TTS、Notion、文章生成、搜索代理、面板控制、产物浏览、学习工作流、Anki 复习 UI，全部留 app**。它们要么绑定单一产品的场景，要么绑定某个厂商/部署。
5. **平台壳只出端口，不出功能**：存储、密钥、网络传输、文件、通知、生命周期。桌面/Android 的差异应被吸收在壳里，而不是在 core 里写 `if (isDesktop)`。
6. **现在抽 core 的最大阻塞不是能力划分**，而是：`import.meta.glob` 自动发现（Vite 专有）、插件注册表直接读 `localStorage`、`learning/session.ts` 用 `useSyncExternalStore`（React 进数据层）。这三处必须在建包之前处理。

## 2. 分层清单

### L0 平台壳（Shell）——只做"翻译"，不做决策

| 端口 | 职责 | 当前状态 | 备注 |
|---|---|---|---|
| `StoragePort` | KV/JSON 读写、修订号、配额失败 | 直接 `localStorage.getItem`，89 个 key 无命名空间 | 桌面→文件/SQLite，Android→文件；**key 前缀规范必须现在定** |
| `SecretPort` | API Key / Notion Token | `btoa` 混淆存 localStorage（`types.ts:102`） | 桌面用系统钥匙串，Web 保持现状 |
| `TransportPort` | LLM/工具 HTTP、CORS 与代理 | `worker.js` 边缘代理 + 直连混用 | 桌面可直连，Web 必须走 `/api`；core 里不能出现 worker 概念 |
| `FsPort` | 导入导出 Markdown/JSON、附件 | `<a download>` + Blob（`kb.ts:31`） | 桌面保存对话框、Android 分享面板 |
| `NotificationPort` / `LifecyclePort` | 系统通知、前后台、恢复 | 无 | 桌面托盘/常驻、Android 后台中断 |
| `UpdaterPort` | 版本与更新 | 无 | 仅桌面 |

**平台壳特性（不进 core，也不进 app 业务）**：窗口/托盘/全局快捷键/深链/开机自启/后台保活/权限申请（麦克风）/更新通道/多窗口。它们以"能力开关 + 端口实现"的形式出现在壳里，app 只读能力声明。

### L1 Core —— 6 个合同

| # | 合同 | 现有落点 | 处置 | 关键边界 |
|---|---|---|---|---|
| C1 | **运行循环** `runtime` | `agent/piRunner.ts`、`agent/checkpoint.ts` | 保留，去 mode、去写死工具清单 | 只负责"一轮怎么跑、什么时候收尾"，不认识任何具体工具 |
| C2 | **模型适配** `model` | `agent/piLlm.ts`、`agent/capability.ts`、`modelRouter.ts` | 保留；`modelRouter` 的 bot 注册表改为注入 | 流式、tool 支持探测缓存、角色路由（primary/fast/verifier） |
| C3 | **工具协议** `tools` | `agent/plugins/types.ts`、`plugins/index.ts`、`shared.ts` | 改造：注册表改注入式；`writes/destructive` 由插件声明 | 工具名唯一、守卫、confirm 判定、ok/fail |
| C4 | **上下文装配** `context` | `skills/registry.ts`、`skills/util.ts`、`contextMode.ts`、`context/{messages,turns,interaction}.ts` | 保留机制，移出产品语气段 | section 协议 + 顺序契约 + 字符预算裁剪 + 轮次/选项状态 |
| C5 | **知识与记忆** `knowledge` | `kb.ts`（条目）、`context/memory.ts`、`srs.ts` | 保留模型，检索接口必须重写 | `KnowledgeSource` + `Chunk` + 记忆 supersede + 卡片与调度 |
| C6 | **事件与存储语义** `events` / `storage` | `avatarEvents.ts`、`storageGuard.ts` | 保留，扩展为领域事件 | 事件只描述"发生了什么"，不含表现层 |

C5 内部再分三小块（这是"统一知识架构"的落点）：
- `knowledge/store`：条目/页树/快照（数据）
- `knowledge/retrieval`：`search(query, scopes) → Chunk[]`（**当前是整条 `includes`，见第 4 节准入门槛 K6**）
- `learning`：`StudyCard` + `Scheduler` + `ReviewLog`（算法与数据，**不含"Anki"这个牌子，也不含复习页面**）

### L2 App 场景功能（Lumia Chat）

| 场景功能 | 现有落点 | 归属理由 |
|---|---|---|
| 对话壳（会话列表/搜索/重命名/置顶/反馈/重试） | `AIChat.tsx`、`chatSettings.ts` | 产品形态 |
| 产物（article/doc/search/web/kb/image/note） | `artifacts.ts`、`Artifacts*` | 会话级浏览体验，不是知识真相源 |
| 学习工作流（科目/知识点/课件/练习/进度） | `study.ts`、`studyPlugin.ts`、`StudyWorkspace` | 单产品教学法 |
| 复习体验（今日到期/队列/四档按钮/对话内复习卡） | `ReviewSession`、`StudyChatCard`、`learning/session.ts` | UI 与交互节奏；调度算法在 core |
| 联网研究（搜索规划、深度检索、文章生成、网页打开、图搜） | `search*.ts`、`webPlugin`、`mediaPlugin` | 依赖边缘代理与搜索供应商 |
| 连接器：Notion（读写/同步/备份） | `notion.ts`(1331)、`notionPlugin`、`backupSync.ts` | 厂商绑定 |
| 角色表现（Live2D、口型、lore） | `live2dCore.ts`(2279)、`live2dPlugin`、`Live2DStage` | 表现层，重依赖（pixi） |
| 语音（TTS 缓存与音色） | `ttsCache.ts` | 产品体验 |
| 面板控制、待办、AI 自写插件（forge） | `panelPlugin`、`todo.ts`、`forge.ts` | 界面导航 / 单产品能力 / 实验性 |
| 站点文档、设置、引导授权 | `siteDoc.ts`、`SettingsTab`、`ConsentPage` | 部署与合规 |

### L3 分发

`@lumia/chat`（Web/PWA）、`lumia-chat-desktop`（Electron/Tauri 壳）、`lumia-chat-android`（WebView 或原生桥）。三者共用 `@lumia/core` + `@lumia/shell-*`，**不共享 UI 组件**（视觉可另立 design-kit，不混进 core）。

## 3. 颗粒度与命名规则

### 3.1 三种颗粒度（判定尺度）

| 颗粒度 | 定义 | 必须交付什么 | 反例 |
|---|---|---|---|
| **core 能力** | 一个可被 ≥2 个宿主用同样语义调用的合同 | 数据类型 + 纯函数/端口 + 失败码 + 事件 + 迁移与导出 | "复习页"（是页面）、"深度模式"（是 UX） |
| **app 场景功能** | 一个用户可独立完成的任务入口 | 入口 + 状态 + 空态 + 失败路径 + 验收标准 | "kb_save"（是实现，不是场景） |
| **平台壳特性** | 一项操作系统/宿主能力 | 端口接口 + 各平台实现 + 能力声明 | "深色主题"（是 app 表现） |

一句话判据：**用户能点到的 = app；两个产品都要调、且不含 UI 的 = core；换平台才不同的 = 壳。**

### 3.2 命名规则

- 包：`@lumia/core`、`@lumia/core/knowledge`、`@lumia/core/tools`；app 为 `@lumia/chat`；壳为 `@lumia/shell-web|desktop|android`。
- 工具名：`<domain>_<verb>`，snake_case，动词用现在式（`kb_search`、`review_grade`、`mcp_list`）。
  - **core 保留域**（其他包不得占用）：`kb`、`memory`、`review`、`mcp`、`tool`。
  - **app 专用域**：`study`、`web`、`artifact`、`notion`、`live2d`、`panel`、`todo`、`forge`、`media`。
  - 新增域必须在功能地图登记，禁止"随手起名"。
- 事件：`<domain>.<过去式>`：`review.rated`、`tool.failed`、`run.finished`。
- 类型：core 用领域名词（`KnowledgeEntry`、`MemoryItem`、`StudyCard`、`ToolContext`）；app 用场景名（`StudyWorkspace`、`ArtifactPanel`）；壳用 `XxxPort`。
- **core 导出中的禁用词**：`fast`/`auto`/`deep`（档位）、`anki`/`notion`/`deepseek`/`cloudflare`（品牌或部署）、`panel`/`tab`/`card`（UI 结构）。

### 3.3 同一概念一名（现在就有冲突，必须先统一）

| 概念 | 唯一表述 | 现在的问题 |
|---|---|---|
| 知识条目 | Knowledge entry | 产物里也有 `kind:"kb"` 快照，是索引不是条目 |
| 记忆 | Memory item | 与"会话摘要"（`summarySection`）职责重叠，需明确：摘要属上下文，记忆属长期 |
| 卡片 | Study card | 工具前缀叫 `anki_*`，把外部品牌写进了内部语义 |
| 牌组 | Deck = 科目视图 | `deckId` 默认等于 `subjectId`，还没有独立牌组 |
| 课件 | Courseware | 属于学习节点，不要被当成知识库文档 |
| 产物 | Artifact | 会话内浏览对象，禁止被编排层当知识源使用 |

## 4. 准入约束：什么能进 core

**K1–K8 全部满足才可进 core**，任一不满足即留在 app：

| # | 门槛 | 判定方式 |
|---|---|---|
| K1 | 双宿主证据 | 至少两个宿主（Web+桌面，或 Lumia Chat + 另一个产品）有同样的语义需求；只有"以后也许"不算 |
| K2 | 无品牌、无部署 | 合同里不出现厂商名、代理路径、环境变量、CDN 概念 |
| K3 | 无 UI、无路由、无文案 | 不 import React/组件/CSS；不出现 panel/tab/card 这类结构词 |
| K4 | 副作用端口化 | 存储、网络、时间、随机、密钥都有端口；无 DOM 可单测 |
| K5 | 数据自持 | 自带 schema 版本 + 迁移 + 导出/导入；删掉该能力后 app 仍能启动 |
| K6 | 不重复既有概念 | 必须说明与 Knowledge entry / Memory / Study card / Artifact 的关系；**检索类接口必须返回 `sourceId + heading`，否则不得进 core**（现有 `kb_search` 只返回 title/content，会把坏接口固化） |
| K7 | 依赖与体积预算 | 不新增 >50 kB 的运行时依赖；core 不得依赖 pixi、BlockNote、Mantine |
| K8 | 失败可解释 | 每类失败有稳定错误码/降级路径，能被编排层转成用户可读解释 |

**三条一票否决**：只有一个产品会用；需要 Vite 的 `import.meta.glob` 才能工作；命名带品牌或档位。

**升降级机制**：app → core 需要 2 个宿主 + 1 个版本周期的验证；core → app 走 2 个版本的 deprecation，期间只修不扩。

**评审产出物**：每个候选能力写一张 `capability card` —— 名称、所属合同、数据契约、工具/事件、失败码、存储 key、宿主证据、体积估算、下线开关。没有卡不进 core。

## 5. 与功能地图 / 统一知识架构 / 自适应编排的关系

### 5.1 功能地图升级为 4 列

`层（core/app/shell） | 包名 | 用户入口 | 存储 key`，一功能一行。core 行**不允许**出现入口（没有 UI），app 行必须有入口与空态。地图是评审约束文档，新增功能先加行再加码。

### 5.2 统一知识架构

core 只出三样：`KnowledgeSource` 接口、`Chunk` 返回结构、`Scheduler`。app 注册五个 source：`kb`、`notion`、`courseware`、`memory`、`artifact`（只读）。编排层面对"知识"只有一种调用方式，而不是现在 `kb_search` / `notion_query` / `study_list` 三套。**注意顺序**：先把 `kb_search` 改成块级 + 来源，再让它进 core，否则统一接口的第一版就是错的。

### 5.3 自适应编排

- core 暴露 `decideTurnPolicy(input) → TurnPolicy {maxTurns, maxToolCalls, toolFilter, modelRole, reason}`；输入是用户文本、历史轮次、已用工具数、可用能力。
- app 只展示结果与原因（"深度：中 · 用了检索"），**不提供用户可见三档开关**。若需要可控性，给 app 层一个"强制深度/更快"的覆盖开关，但它是 app 概念，不写进 core 契约。
- 删除清单（随这次方向调整一起做，否则 core 抽出来就带病）：`BUDGET` 表、`ToolContext.mode`、`webPlugin` 的 `deep` 参数、`ChatPreferences` 三档、`ChatSearchDepth`/`ChatSearchSpeed` 的用户选择。

### 5.4 现有功能应降为 app 层的（明确清单）

| 现有能力 | 现在的位置 | 目标位置 | 理由 |
|---|---|---|---|
| fast/auto/deep 三档与预算表 | core 契约里 | 移除（改为 TurnPolicy） | UX 概念污染工具契约 |
| `study_*` 科目/知识点/课件/进度 | 插件 | app | 单产品教学法 |
| `anki_*` 卡片工具 | 插件 | app（core 侧改 `review_*`） | 品牌名 + 复习交互 |
| `artifact(s)` | 数据层 | app | 会话内浏览，不是知识真相源 |
| `notion_*` / backupSync | 插件 + 数据层 | app（连接器） | 厂商绑定 |
| `web_*` / `media_*` / searchAgent | 插件 + 数据层 | app（联网包） | 部署与供应商绑定 |
| `live2d_*` / TTS / lore | 插件 + 数据层 | app | 表现层 + 重依赖 |
| `panel_*` / `todo_*` / `forge_*` | 插件 | app | 界面导航 / 单产品 / 实验性 |
| persona / live2d / tts / siteDoc 提示词段 | `skills/*` | app（core 只留 section 协议与顺序） | 产品语气 |
| 旧 `[TAG:]` 兼容通道 | core | core 保留一个 shim，并标注删除版本 | 兼容债务，不应扩 |

core 侧留下的接口位：`KnowledgeSource`、`Scheduler`、`EventBus`、`TurnPolicy`、`ToolContext`（去掉 mode/openPanel）、`StoragePort`。

## 6. 风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| **假 core** | 不做端口化就抽包，会得到"依赖 Vite glob + 直接读写 localStorage + 有 React hook"的包，三端各改一份 | 先做 Storage/Secret/Transport 三端口 + 注册表注入，再建包 |
| **Vite 专有 API** | `plugins/index.ts:19` 的 `import.meta.glob` 在库消费方不成立（Electron 主进程、Android 原生构建） | core 收显式 `plugins: AgentPlugin[]`；自动发现做成 app 侧适配层 |
| **React 进数据层** | `learning/session.ts:11` 的 `useSyncExternalStore` 让"学习会话"无法跨端复用 | 拆成 headless store（纯订阅）+ app 的 hook 绑定 |
| **品牌迁移成本随时间上升** | `anki_*` 已进入工具名、测试、历史卡片 `source` 与 UI 文案；越晚改越贵 | 本轮方向调整一起改名，导出格式仍叫"Anki 兼容" |
| **去掉档位后失去可预期性** | 用户原本能选"快/深"，自适应后行为不可解释，容易被当成降级 | 必须给出 reason + 可见预算状态 + app 级覆盖开关 |
| **接口固化坏语义** | 若 `kb_search` 的整条 `includes` 被搬进 core，统一知识接口第一版就错 | 检索先块级化 + 来源 id，再进 core |
| **维护面 ×3** | 三端并行 + core 版本，功能速度下降 | 严格准入 + deprecation 政策 + 只对有第二宿主证据的能力投入 |
| **体积失控** | Live2D/pixi/BlockNote 一旦被 core 引用，桌面与移动包体暴涨 | K7 预算门槛；`avatarEvents` 这种零依赖总线是正例 |
| **数据迁移** | 89 个 localStorage key 无命名空间，落到桌面文件/移动存储后难迁移 | 现在定 key 前缀与 schema 版本规范，新增 key 必须登记 |

## 7. 建议的最短路径（顺序，不含实施）

1. 端口化三件套（Storage/Secret/Transport），**不新建包**。
2. 消档位：`TurnPolicy` + reason，三档选择从 UI 与核心契约中同时移除。
3. `kb_search` 块级 + `sourceId`，让 `KnowledgeSource` 有正确第一版。
4. 建立 capability card 模板 + core 命名白名单 + 功能地图 4 列。
5. 只把 `runtime + model + tools + events` 四块抽成 `@lumia/core`，用一个桌面壳跑通，再考虑 knowledge/learning。
