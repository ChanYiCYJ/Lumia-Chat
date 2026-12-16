# LumiaChat 功能地图与颗粒度规范

> 版本：v1（基于当前仓库代码盘点）
> 范围：纯前端工作台的功能边界、归属、颗粒度与优化建议。
> 边界：本文只做设计约束，**不改业务代码、不碰生产、不提出重构实施**；文中列出的文件与行号用于核对现状。
> 关联文档：[agent-design.md](agent-design.md)（运行器契约）、[agent-architecture-audit.md](agent-architecture-audit.md)（审计与分期）。

---

## 0. 结论摘要

1. **功能骨架已经成型**：4 个全屏页（对话 / 知识库 / 学习库 / 设置）+ 右侧 Agent 面板（产物 / Live2D）+ 12 个内置插件（35 个业务工具 + 4 个插件工厂元工具）+ 1 条本地优先数据层。缺的不是功能数量，而是**同一概念的多种表达**。
2. **四类重复正在累积成本**：
   - 「档位」：`netMode` + `searchSpeed` + `searchDepth` 三层旧字段叠加，再派生出一个 `fast/auto/deep`（`AIChat.tsx:2190`），而同一组标签又被当成工具预算（`piRunner.ts:153`）与联网守卫（`plugins/index.ts:146`）。
   - 「知识」：条目、学习节点、复习卡、复习日志、长期记忆分属 5 个存储，互不引用。
   - 「Notion」：知识条目双写（`kbStore.ts`）、全量备份通道（`backupSync.ts`）、查询工具（`notionPlugin.ts`）三条独立路径。
   - 「复习」：`LearningCard`、`StudyChatCard` 内嵌 `ReviewSession`、学习库复习页三个 UI 并存。
3. **方向一（删用户可见三档）本质是拆概念，不是删控件**：要删的是「用户可选择的三档」，要保留的是「编排按任务自适应选择预算」。两者共用一套标签，直接删 UI 会让预算失去来源。
4. **方向二（统一知识架构）应先定写入契约，再并视图，最后迁存储**：当前最大风险是再为 Live2D / Anki / 学习区各造一份知识存储，把功能库切得更碎。

---

## 1. 功能地图

### 1.1 分层模型

```text
L0 外壳   顶栏 / 侧栏（会话列表 + 底部导航）/ 主区 / 右侧 Agent 面板 / 底部 powerline / 输入区
   │
L1 页面   chat（对话）  kb（知识库）  study（学习库）  settings（设置）        ← mainView 四值，唯一互斥
   │
L2 面板   AgentPanel：产物 / Live2D            kb 面板：页面树 / 编辑
          学习库：数据 / 复习                  设置：9 个 Section
   │
L3 视图   产物阅读·原网页 / 知识条目阅读·编辑 / 复习会话 / 学习卡 / Live2D 舞台 / 记忆注入
   │
L4 开关   持久化布尔（每个概念一个 key、一个入口）
   │
L5 动作   工具调用 / 按钮 / 斜杠命令（同一动作一个入口）
```

### 1.2 功能总表

| # | 功能域 | 入口（用户可见） | 归属模块 | 数据依赖 | 完成度 |
|---|--------|------------------|----------|----------|--------|
| 1 | 对话与多会话 | 侧栏会话列表、新建、重命名、置顶、会话搜索 | `components/AIChat.tsx` | `kimo_chat_sessions_<pageId>`、`kimo_chat_` 前缀 | 可用 |
| 2 | 发送 / 流式 / 中止 / 重试 | 输入区、消息操作 | `AIChat` + `lib/agent/piRunner.ts` | 同上 + usage | 可用 |
| 3 | Agent 运行与预算 | 无独立入口（隐式） | `piRunner.ts`、`contextMode.ts`、`agent/checkpoint.ts` | `kimo_agent_checkpoint_<sessionId>` | 可用，但预算来源是三档模式 |
| 4 | 工具与插件 | 设置 → 插件与集成；设置 → MCP 服务 | `lib/agent/plugins/*` | `kimo_plugin_disabled_v1`、`kimo_ai_forge_plugins_v1`、`kimo_ai_forge_kv_v1`、`kimo_mcp_*` | 可用（12 插件 / 39 工具） |
| 5 | AI 自写插件（forge） | 对话内 `plugin_forge_*`；设置 → 插件与集成 | `plugins/forge.ts`、`forgePlugin.ts` | 同上 | 可用（声明式 DSL，无 eval） |
| 6 | 产物 | 右侧面板「产物」；全屏页内嵌 | `components/ArtifactList/Detail`、`lib/artifacts.ts` | `kimo_ai_artifacts_<pageId>`；旧 `kimo_search_cache_v1` | 可用；`kb` 类产物是快照副本（双真相，见 §2.5） |
| 7 | 知识库 | 侧栏「知识库」→ 全屏页；AI 工具 `open_panel('kb')`；历史 `[KB:]` | `AgentPanel`（kb/edit tab）、`KbPageTree`、`KbBlockEditor`、`KbInsightPanel`、`lib/kb*.ts` | `kimo_kb_entries`、`kimo_kb_snapshots`、`kimo_kb_store_mode`、`kimo_kb_container` | 可用；检索仍是整条 `includes`，块级检索未做 |
| 8 | 知识范围选择 | 输入区偏好菜单「知识库条目」→ `KbPicker` | `components/KbPicker.tsx`、`AIChat.tsx:3501` | 附件在内存（随会话），全局读全库由隐藏 key `kimo_kb_ai_read_all` 控制 | 半成品：**没有任何 UI 能写 `kimo_kb_ai_read_all`**，默认全库注入 |
| 9 | 学习（科目 / 节点 / 课件） | 学习库页；对话学习卡；`study_*` 工具 | `StudyWorkspace`、`StudyChatCard`、`lib/study.ts`、`lib/studyChat.ts` | `kimo_study_v1` | 半成品：页面只做数据管理，不自建科目/课件，需回对话 |
| 10 | 复习（卡片 / FSRS / 日志） | 对话复习卡、学习库「复习」、`anki_*` 工具、`LearningCard` | `lib/srs.ts`、`ReviewSession`、`lib/learning/session.ts` | `kimo_study_cards_v1`、`kimo_srs_reviews_v1`、`kimo_study_cards_rev`、`kimo_learning_sessions_v2` | 可用；三套复习 UI 并存，`focused/live2d` 会话模式无入口 |
| 11 | 长期记忆 | 无（自动抽取 + 备份） | `lib/context/memory.ts`、`skills/memorySkill.ts` | `kimo_memory_items_v1` | 半成品：无查看/编辑/删除入口 |
| 12 | 跨会话摘要 | 无（自动注入） | `lib/crossSession.ts` | 会话存储派生 | 可用 |
| 13 | Notion 知识同步 | 设置 → Notion；知识库顶部同步胶囊 | `lib/kbStore.ts`、`NotionForm` | `kimo_notion_cfg`、`kimo_notion_db`、`kimo_kb_store_mode` | 半成品：与备份通道职责重叠 |
| 14 | Notion 全量备份 | 设置 → Notion（同步区） | `lib/backupSync.ts` | `kimo_backup_*`、`kimo_backup_pages` | 可用；藏在 Notion 卡里，用户不知道这是「数据备份」 |
| 15 | Notion 查询工具 | 对话内 `notion_query` | `plugins/notionPlugin.ts` | 同上 Token | 可用 |
| 16 | MCP | 设置 → MCP 服务 | `McpSettings`、`lib/mcp/*`、`plugins/mcpPlugin.ts` | `kimo_mcp_servers_v1`、`kimo_mcp_catalog_v1` | 半成品：stdio 需外部桥接；目录缓存需手动刷新 |
| 17 | Live2D | 右侧面板「Live2D」；输入区偏好菜单开关；移动端自动沉浸 | `Live2DStage`、`live2dCore.ts`、`live2d.ts`、`live2dLore.ts`、`avatarEvents.ts` | `kimo_live2d_*`、`kimo_ai_avatar_*` | 可用；角色档案会写入知识库（隐藏副作用） |
| 18 | 语音 TTS | 设置 → 音频 TTS；消息朗读 | `chatSettings.ts`、`ttsCache.ts`、`PowerlineFooter` 联动 | `kimo_ai_tts*` | 可用 |
| 19 | 待办 | 无页面；仅底部状态栏计数 + `todo_*` 工具 | `lib/todos.ts`、`plugins/todoPlugin.ts`、`PowerlineFooter.tsx:41` | `kimo_todos_v1` | 半成品：无管理视图，只能靠工具与状态栏计数 |
| 20 | 设置 | 侧栏「设置」→ 全屏页（由 AgentPanel 全屏容器承载 `settings` tab） | `SettingsTab.tsx`（9 个 Section） | 分散约 20 个 key | 可用；分区混杂（备份在 Notion 卡、插件在设置页） |
| 21 | 使用前须知 / 额度 / 管理员 | 首次进入阻断页；侧栏底额度 | `ConsentPage`、`AIChat.tsx:2580` | `kimo_chat_consent_<pageId>`、`kimo_chat_daily_<pageId>` | 历史包袱：consent 生效，额度/管理员依赖空 config 与站点后台，实际不生效 |
| 22 | 文章发布 | 无（`articleOpen` 永远 false） | `ArticleComposerModal` | `articleApi`（后端，仓库内无实现） | 历史包袱：死代码 |
| 23 | 插件全屏页 | 无 | `PluginsPage.tsx:295` | — | 历史包袱：仅 `PluginsPanel` 被引用，`PluginsPage` 无挂载 |
| 24 | 统一 Agent 活动卡 | 聊天区活动位 | `AgentActivityCard.tsx` | 内存 | 半成品：组件未被渲染，`AIChat` 只引用了它的类型 |

### 1.3 三条主链路

```text
① 对话 → 工具 → 产物/卡片
输入 → assembleSystem（skills/registry + 插件段）→ runAgentTurn
     → createAgentTools（按可用性过滤）→ beforeToolCall（预算 / guard / confirm）
     → 插件 execute → saveArtifact / details.card → AIChat 渲染消息卡或右侧产物

② 知识 → 制卡 → 复习
知识条目 / 课件 / 对话 → anki_add_cards（草稿，不写库）→ 用户保存
→ addCards（frontKey 去重）→ dueCards → ReviewSession → gradeCard（FSRS-5 简化 + 日志）

③ 知识 → Notion
saveKbEntrySmart（本机 always + 按 mode 写 Notion）→ 同步队列 → 快照可撤销
settings/memory/persona/sessions → backupSync（按分类防抖，密钥黑名单）
```

---

## 2. 颗粒度规范

### 2.1 六级定义

| 级别 | 判据 | 存储要求 | 正确示例 | 反例 |
|------|------|----------|----------|------|
| 模块 | 一个领域内的数据 + 纯函数 + 契约，**不出现 React** | 自有 key 前缀，单写入函数 | `lib/srs.ts`、`lib/kbStore.ts`、`lib/mcp/` | 在组件里直接算到期时间 |
| 页面 | 全屏、互斥、有独立 URL/状态（`mainView`） | 不新建存储，只编排模块 | 对话 / 知识库 / 学习库 / 设置 | 为 Anki、Live2D 再开第 5 个页面 |
| 面板 | 页面内的区域，有 tab 或折叠分区，**不跨页复用业务逻辑** | 不新建存储 | 右侧 Agent 面板（产物 / Live2D）、设置分区 | 把知识库同时做成「页面」和「面板 tab」两套壳 |
| 视图 | 同一数据的另一种呈现，**只读或写回宿主** | **禁止新建存储** | 产物阅读/原网页双视图、复习会话、学习卡 | 为「学习视图」单独存一份卡片 |
| 开关 | 持久化布尔/枚举，一个概念一个 key、一个入口 | 一个 key + 一个写函数 | Live2D 开关（`kimo_live2d_on`） | 搜索模式 3 个控件写 3 个 key 再派生 |
| 动作 | 一次性命令，幂等或显式确认 | 不新增状态 | `anki_add_cards`、`kb_delete(confirm)` | 同一动作既有工具又有 `[TAG:]` |

### 2.2 命名表（一概念一表达）

| 概念 | 唯一术语 | 禁用/需收敛的说法 | 理由 |
|------|----------|-------------------|------|
| 知识的最小单元 | **知识条目** | 页面 / 笔记 / 知识条 / 文档 / entry / note | 现在树叫「页面」、产物叫「知识条」、旧存储叫「笔记」 |
| 一篇知识在对话里的引用 | **产物（artifact）** | View / 文章 / 网页 / 卡片 | 「View」是已合并的旧页面名，仅可作为历史值兼容 |
| 记忆的最小单元 | **记忆卡（卡片）** | 练习卡 / 问答 / Anki 卡 / 复习卡 | 卡来自条目，术语必须指向同一对象 |
| 卡的分组 | **科目**（`subjectId`，未来 `deckId` 默认等于它） | 牌组 / 课程 / 专题（作为独立概念时） | 目前没有独立 Deck 存储，不要造第二个词 |
| 知识集合 | **知识库** | 学习库 / 资料库 / 记忆库（作为存储时） | 学习库是知识库的学习视图，不是第二个库 |
| 角色设定 | **角色档案（知识条目的一类）** | 人格档案 / lore / 世界观（作为独立模块） | 已写入知识库（`kimo_live2d_lore_to_kb`） |
| 执行深度 | **执行策略（内部概念，用户不可选）** | Fast / Auto / Deep / 模式 / 档位 | 方向一删除用户可见三档 |
| 联网 | **联网（开/关）** | 搜索模式 / 深度搜索 / 浏览 Agent | 用户只需要表达「要不要联网」 |
| 复习调度 | **调度（scheduler）** | 算法 / FSRS / 间隔（作为用户可选项） | 用户不选算法，只评分 |

### 2.3 归属规则

1. **数据只有一个归属模块**，其他位置只能是视图或适配器；视图不得持有第二份可写副本。
2. **页面不嵌套页面，面板不复制页面能力**：知识库只有一套实现，页面与面板共用同一个容器组件。
3. **开关必须有唯一 key 与唯一入口**；若同一 key 有两处 UI，视为缺陷（例：搜索模式）。
4. **动作的唯一入口优先给工具**；UI 按钮只能调用同一底层函数，不允许「按钮一套、工具一套」。
5. **适配器不带 UI 语义**：Notion / MCP / TTS 只暴露「连接/能力」，不新增独立页面或独立数据表。
6. **新增持久化 key 必须登记到备份分类**（`backupSync.ts:41` 的 4 类），或明确标注「不备份、可丢弃」。
7. **同名不同义必须改标签**：同一个词出现在两个模块且含义不同，先统一术语再写代码。

### 2.4 单一入口规则

- 一个**操作**一个入口：`保存到知识库` 只有 `kb_save` / `saveKbEntrySmart` 一条写路径；历史 `[KB-SAVE:]` 只保留为兼容兜底，不得新增。
- 一个**状态**一个真相源：卡片数据只在 `srs.ts`；会话只在 `kimo_chat_sessions_*`；条目只在 `kimo_kb_entries`。
- 一个**开关**一个控件：不允许「设置页 + 输入区菜单」双写同一 key 而不共享状态（现在 `ChatPreferences` 与 `SettingsTab` 通过 `searchMode` 做了同步，但底层是 3 个 key）。
- 一个**模式**一个用户可见表达；内部可有多参数策略，但不得把参数暴露成并列单选项。

### 2.5 当前违反规则的典型位置

| # | 位置 | 违反 | 建议方向 |
|---|------|------|----------|
| V1 | `AIChat.tsx:2190`、`SettingsTab.tsx:466`、`ChatPreferences.tsx:6`、`PowerlineFooter.tsx:37,60` | 三档模式：3 个存储字段 + 3 个 UI 面（设置单选 / 输入区单选 / 状态栏文字）+ 1 个派生值 + 1 个预算枚举 | 保留内部 `ExecutionPolicy`，删除用户可见档位（见 §5.1） |
| V2 | `AIChat.tsx:3503` | `kimo_kb_ai_read_all` 只读不写，知识「全库注入」是隐藏默认 | 并入统一「知识范围」选择器，或在设置中显式暴露 |
| V3 | `AIChat.tsx:3501-3516` 与 `plugins/kbPlugin.ts` | 同一份知识有两条取用路径：每轮全量注入 + `kb_search` 检索 | 只保留检索注入（按相关性），全量注入降级为调试能力 |
| V4 | `AgentPanel.tsx:112` + `AIChat.tsx:1695` | 知识库/设置既是全屏页，又保留面板 tab；`AGENT_STATE_KEY` 与 `kimo_ai_agent_tab_*` 双持久化 | 面板只保留产物 / Live2D，tab 只由一处持久化 |
| V5 | `kbStore.ts:41` + `backupSync.ts:25` + `notionPlugin.ts:13` | 三个「Notion」概念（知识存储 / 备份 / 查询），用户侧只有一个 Token | 统一为一个连接，区分「用途」而非三个入口 |
| V6 | `LearningCard.tsx`、`StudyChatCard.tsx:367`、`StudyWorkspace.tsx:366` | 复习有 3 个 UI，触发条件不同（会话态 / 工具卡 / 页面） | 收敛为 1 个 `ReviewSession` + 1 个对话承载位 |
| V7 | `learning/session.ts:15` | `LearningMode = compact/focused/live2d` 是状态，但 `setLearningMode` 无调用方 | 删除模式字段或补唯一入口，不做「三套学习系统」 |
| V8 | `study.ts:34` + `srs.ts` + `memory.ts:31` | 知识、卡、记忆互不引用；卡片只挂 `subjectId/nodeId` | 卡片引用知识条目 id；记忆作为条目类型（见 §5.2） |
| V9 | `artifacts.ts:19`（`kb` 类） | 产物保存知识库内容的副本，与 `kimo_kb_entries` 双真相 | 产物只存条目 id + 快照摘要 |
| V10 | `open_panel` 描述（`panelPlugin.ts:17`） | 仍宣称「edit=编辑器」并可开 `kb`，实际 `kb` 走全屏页、`edit` 是 kb 的子状态 | 工具参数改为 `{view: 'artifacts'|'kb'|'live2d'}`，删除 `edit` |
| V11 | `AIChat.tsx:3927-3952` + `tagBridge.ts` | 工具通道与 `[TAG:]` 通道并存（历史兼容） | 只保留兼容，不新增 TAG；README/设计文档标注封版 |
| V12 | `chatSettings.ts:405` | `saveAgentNativeTools` 无调用方，注释说「用户可在设置里关闭」但无入口 | 删除函数或补开关，二选一 |
| V13 | `ArticleComposerModal`（`AIChat.tsx:1729`，永远 false） | 死功能占包体与概念 | 删除 |
| V14 | `PluginsPage.tsx:295`、`AgentActivityCard.tsx:115` | 未被挂载/渲染的组件 | 删除或接入，不允许长期游离 |
| V15 | `setup: pageId` 固定 1，但大量 key 带 `_<pageId>` | 多页概念残留（博客时代），实际单页 | 新 key 不再带 pageId；旧 key 保持 |

---

## 3. 约束规则

### 3.1 新增功能准入清单（全部满足才进入排期）

- [ ] **归属**：明确属于「模块 / 页面 / 面板 / 视图 / 开关 / 动作」中的哪一级，且不新增第 5 个全屏页。
- [ ] **数据**：写清读谁、写谁、是否新增 key；新增 key 必须登记备份分类或声明可丢弃。
- [ ] **知识层影响**：是知识**生产者**还是**消费者**。生产者必须经统一写入函数；消费者必须走检索接口，不得直读 `localStorage`。
- [ ] **编排层影响**：是否改变工具可用性、预算、收尾策略；若是，只改内部策略，不新增用户可选档位。
- [ ] **状态与空态**：首屏空态、加载、失败、中断恢复（checkpoint）四态都有文案与出口。
- [ ] **失败路径**：外部依赖（Notion / MCP / 联网 / TTS）失败后可降级且可解释；不得静默改数据。
- [ ] **术语**：使用 §2.2 的唯一术语；出现新词必须先更新命名表。
- [ ] **验收标准**：给出可观察的 2-3 条验收条件（含一条「不该发生什么」）。
- [ ] **取舍依据**：用户任务价值、与知识层复用度、维护成本、包体积，至少写 3 项。

### 3.2 明确不做

| 不做 | 理由 |
|------|------|
| 用户可见的执行档位（Fast/Auto/Deep 或新造「深度」按钮） | 方向一；用户无法判断档位差异，档位还绑定了预算与守卫 |
| 为 Anki / 学习 / Live2D 各开独立页面或独立库 | 直接违背方向二；知识层会被切成 4 份 |
| 独立 Deck 管理 UI | 牌组=科目的视图，独立管理会引入第二套分组真相 |
| Note/Card 双表拆分 | 当前无「一条目多卡」的真实需求，迁移成本与 UI 复杂度翻倍 |
| 向量/embedding 检索、IndexedDB 大迁移 | 本地优先与包体积约束；先用块级关键词检索 |
| 第三条 Notion 同步路径 | 已有两条（知识 / 备份），第三条只会加深冲突 |
| 记忆独立页面 | 记忆=知识条目的一类，页面化会与知识库争入口 |
| Live2D 专属知识库 / 专属存储 | 角色档案已是知识条目；再做一套等于切碎 |
| 站点运营层扩展（注册、额度、管理员、多租户） | 与「纯前端本地优先工作台」定位冲突，现为历史包袱 |

### 3.3 知识层契约（方向二的地基）

- **唯一写入**：`saveKnowledge(input)`（现为 `saveKbEntrySmart` 语义）——参数含 `type`（page / subject / lesson / card-deck / persona / memory）、`title`、`content`、`source`、`relations`。
- **唯一读取**：`searchKnowledge(query, {scope, limit})` 返回 `{entryId, heading, snippet, score}`；对话上下文只接受该结构，不再拼接整库正文。
- **关系**：`[[双链]]` 与 `source` 必须是条目 id，不是标题字符串。
- **派生**：卡片是条目的派生数据（`card.entryId`），删除条目时级联处理卡片（现在只按 `nodeId` 级联）。
- **适配器**：Notion / 未来后端只实现 `read/write/list` 三件事，不得定义业务字段。

### 3.4 编排层契约（方向一的地基）

- 用户只表达**意图**（要不要联网、要不要长文），不表达**预算**。
- 预算由编排根据：任务类型（闲聊 / 单工具 / 多步 / 深研）、上下文长度、上一次失败、用户是否催促，选择 `BUDGET` 档。
- 预算枚举可保留（内部），但**不得回传给 UI 展示为「模式」**；`PowerlineFooter` 展示「执行策略」而非三档名。
- `guardTool` 不再依赖 `mode === "fast"`，改为依赖「本轮是否允许联网工具声明」。

---

## 4. 优化清单（按价值 / 成本排序）

> 价值 = 用户任务价值 + 与知识层复用度 + 维护成本下降；成本 = 改动面 + 迁移风险。P0 建议先做（低风险、止漏），P1 与方向合并实施，P2 视排期。

### P0（低风险、先止漏）

| 项 | 动作 | 价值 | 成本 | 风险 |
|----|------|------|------|------|
| O1 | 删除死代码：`ArticleComposerModal`、`PluginsPage` 全屏导出、未渲染的 `AgentActivityCard` 组件、`saveAgentNativeTools` | 减包体、减认知负担 | 低 | 低（无引用） |
| O2 | 隐藏开关显性化或删除：`kimo_kb_ai_read_all`、`kimo_ai_agent_native_tools` | 消除「默认全库注入」的 token 与隐私意外 | 低 | 中（改变上下文行为，需灰度） |
| O3 | 统一「知识库」入口：面板 tab 只留产物 / Live2D，`open_panel` 参数去掉 `edit` | 一概念一入口 | 低 | 低 |
| O4 | Agent tab 单一持久化（保留 `kimo_ai_agent_tab_*`） | 消除刷新错 tab | 低 | 低 |
| O5 | 复习 UI 收敛：对话只保留一个承载位 | 减三套实现 | 中 | 中（需覆盖学习卡场景） |
| O6 | 备份入口从「Notion 卡」提升为设置页独立分区「数据与备份」 | 用户能找到数据出口 | 低 | 低 |

### P1（与方向合并实施）

| 项 | 动作 | 价值 | 成本 | 风险 |
|----|------|------|------|------|
| O7 | 删除用户可见三档（见 §5.1） | 方向一；消除 3 key / 3 个 UI 面 / 2 套语义 | 中 | 中（预算来源要重接） |
| O8 | 知识写入/检索契约落地（§3.3），KB 块级检索 + 来源 id | 方向二地基；提高命中率与可引用性 | 中高 | 中（数据结构不变，纯函数可测） |
| O9 | 学习库降级为知识库「学习视图」（§5.2） | 消除第二套知识入口 | 中 | 中（导航与状态迁移） |
| O10 | 复习三入口并一 + 卡片引用条目 id | 打通知识→记忆链路 | 中高 | 中（旧卡兼容） |
| O11 | 记忆并入知识层（`type: memory`）并获得查看/编辑视图 | 让「AI 记住了什么」可审计 | 中 | 中（备份分类要同步） |

### P2（清理历史包袱）

| 项 | 动作 | 价值 | 成本 | 风险 |
|----|------|------|------|------|
| O12 | `[TAG:]` 通道封版（只兼容，不新增），README 标注 | 防止新能力走旧通道 | 低 | 低 |
| O13 | 站点运营层（consent / 额度 / adminOnly / 文章）标注为可选外部集成或移除 | 与定位一致 | 中 | 中（涉及首次进入流程） |
| O14 | `pageId` 语义收紧（新 key 不再带 pageId） | 防 key 膨胀 | 低 | 低 |
| O15 | 待办升级为「知识视图」或明确只做工具（不新增页面） | 二选一，避免半成品 | 中 | 低 |

**合并候选（同类项）**

- 产物 `kb` 类 + 知识库条目 → 产物只存指针。
- `kimo_search_cache_v1` / `viewTopic` / `viewIntro` → 统一到产物 + 知识条目摘要。
- `kimo_kb_notes` / `kimo_agent_prompts` → 已完成迁移，删除读旧 key 的兼容分支。
- `kimo_learning_session_v1` → 已完成迁移，删除兼容分支。
- 记忆 / 角色档案 / 学习笔记 → 同一条目模型的三种 `type`。

---

## 5. 结合既定方向的功能地图调整

### 5.1 删除用户可见三档

**现状拆解**

```text
kimo_ai_net_mode (auto|search)  ┐
kimo_ai_search_speed (fast|standard) ├─→ searchMode: fast|auto|deep ─→ ① UI 单选（设置/输入区）
kimo_ai_search_depth (auto|deep)    ┘                                  ② ToolContext.mode
                                                                       ③ BUDGET 预算表
                                                                       ④ guardTool「Fast 不允许联网」
                                                                       ⑤ 搜索来源数/正文长度
                                                                       ⑥ [SEARCH:]/[VIEW:] 的分支开关
```

**问题**：同一组标签承担了「用户意图（要不要联网）」「工具可用性」「预算」「提示词文案」四种职责；旧字段还叠加了 2 层历史（`view`、`fast` 的兼容映射见 `chatSettings.ts:71-81`）。

**目标形态**

| 维度 | 改前 | 改后 |
|------|------|------|
| 用户可见控件 | 设置页单选 + 输入区单选 + 状态栏三档名 | 1 个（仅「联网」开/关，若确认保留）；档位名不再出现 |
| 持久化 key | 3 个 | 1 个（`联网开/关`）或 0 个（完全自动） |
| 预算来源 | 用户选择的档位 | 编排内部 `ExecutionPolicy`（任务类型 + 上下文 + 失败重试） |
| 工具可用性 | `mode === fast` 过滤 | 由「本轮联网策略」决定，与档位解耦 |
| 产物生成 | 仅 Deep 可生成文章 | `generate_article` 工具按需调用（已是现状），不再与模式绑定 |
| 展示 | 状态栏显示「Fast/Auto/Deep」 | 显示「执行策略：直接回答 / 检索 / 多步 / 深研」 |

**必须保留**：`BUDGET` 的数值表、收尾注入、工具过滤机制——只是不再由用户档位驱动。

**与本文其他章节的关系**：删档位后，`open_panel`/`guard`/`webPlugin` 中所有 `mode === "deep"` 的加量分支，改为「任务判定结果」输入，避免把「深研」偷偷做回一个隐藏档位。

### 5.2 知识库 / 学习区 / Anki / Notion 收成统一知识架构

**目标分层**

```text
Knowledge Layer
├─ Entry（知识条目）        page | subject | lesson | persona | memory | note
├─ Relation（双链/来源）    [[entryId]] + source(entryId, sessionId)
├─ Memory（记忆卡）          派生自 Entry，引用 entryId；调度仍由 srs.ts 负责
└─ Adapter                   Notion（存储后端）/ 备份（同步通道）/ MCP（外部工具）
```

**现有功能 → 新角色**

| 现有 | 新角色 | 说明 |
|------|--------|------|
| 知识库（页面树 / 编辑 / 双链 / 标签 / 搜索 / 快照） | **主存储 + 主页面** | 唯一的知识写入与浏览入口 |
| 学习库页（科目 / 节点 / 课件 / 卡片管理 / 复习） | **知识库的「学习」视图** | 科目=条目集合，节点=条目；保留其数据管理能力，不再作为独立页面 |
| `StudyWorkspace` 的「复习」tab、`StudyChatCard` 复习卡、`LearningCard` | **复习视图（一个组件）** | 同一 `ReviewSession`，对话里只保留一个承载位 |
| Anki（`srs.ts` + `ankiPlugin`） | **记忆子系统 / 适配器** | 只对知识条目做派生与调度，不做独立内容库 |
| Notion | **存储适配器 + 备份适配器** | 一个连接、两种用途；不再有第三个入口 |
| 长期记忆（`memory.ts`） | **条目类型 `memory`** | 获得查看/编辑视图；备份分类沿用 |
| Live2D 角色档案（`live2dLore.ts`） | **条目类型 `persona`** | 已有 `lore_to_kb`，把写入改成统一接口 |
| 产物 `kb` 类 | **指针** | 存 `entryId` + 摘要，不存第二份正文 |
| `KbPicker` + 全库注入 | **统一的「知识范围」选择器** | 会话级附加 + 全局检索策略，一个控件 |
| MCP / TTS / 插件 | **能力适配器** | 不进入知识层，不新增知识写入 |

**应降为视图或适配器的明确清单**

- 降为**视图**（不新建存储、不再占页面入口）：学习库页 → 知识库的「学习」视图；学习库「复习」tab / 对话复习卡 / `LearningCard` → 一个复习视图；产物 `kb` 类 → 条目指针视图；待办（若保留）→ 知识库的「任务」视图或纯工具。
- 降为**适配器**（只实现读写，不带业务 UI）：Notion（存储 + 备份）、Anki/`srs.ts`（记忆调度）、MCP（外部工具）、TTS（语音）、目标后端 `API_BACKEND`。
- **保留为独立能力但不扩页面**：Live2D（舞台 + 事件总线，角色档案入知识层）、插件/forge（设置内的能力清单）。

**落地顺序（每步可回滚）**

1. **契约层**：先把 `saveKnowledge` / `searchKnowledge` 定义出来，现有 `kb_save` / `kb_search` 改为内部调用；行为不变，可单测。
2. **视图层**：学习库改为知识库的学习视图（导航合并），复习 UI 收敛；存储不动，回滚只改路由。
3. **存储层**：卡片加 `entryId`、记忆改为条目类型；读时兼容旧字段，写时双写一段时间。

**调整后的功能地图**

```text
页面：对话 · 知识库（页面树 / 学习 / 复习 / 角色档案）· 设置
面板：右侧只保留 产物 · Live2D
开关：联网 · Live2D · 知识范围 · 插件启用
适配器：Notion（存储/备份）· MCP · TTS
```

---

## 6. 待确认项

| # | 问题 | 选项 | 影响 |
|---|------|------|------|
| Q1 | 删三档后，是否保留一个用户可见的「联网」开关？ | A 保留（1 开关，语义=是否允许联网）／B 完全自动 | 影响设置页、输入区菜单、提示词与 `webEnabled` |
| Q2 | 是否接受「学习库」并入知识库成为视图（导航从 3 项变 2 项）？ | A 合并／B 保留独立页但共享数据 | 影响 `mainView` 枚举与用户习惯 |
| Q3 | 长期记忆是否确认升为知识条目（可见、可编辑、可删除）？ | A 是／B 保持自动隐式 | 影响备份分类与隐私说明 |
| Q4 | 卡片是否必须引用条目 id（会引入一次迁移）？ | A 是（一条目多卡）／B 继续挂科目+知识点 | 影响 `srs.ts` 结构与 `anki_*` 参数 |
| Q5 | 产物 `kb` 类是否改为指针（不再存正文副本）？ | A 是／B 保持快照 | 影响历史产物阅读与删除语义 |
| Q6 | Notion 是否确认「一个连接、两种用途」而不是拆成两个功能？ | A 是／B 保留现状 | 影响设置页信息架构 |
| Q7 | 角色档案写入知识库是否需要在对话中显式提示（当前是隐藏副作用）？ | A 提示／B 静默 | 影响信任与 Live2D 体验 |
| Q8 | 站点运营层（consent / 额度 / 管理员 / 文章）是保留为可选能力，还是从工作台剥离？ | A 保留但隔离／B 移除 | 影响首屏流程与包体 |

---

## 附：本文盘点口径

- 插件数：`src/lib/agent/plugins/*Plugin.ts` 共 12 个（另有 `forge.ts` 引擎、`shared.ts`、`types.ts`、`index.ts` 非插件）。
- 工具数：业务工具 35 个 + `plugin_forge_*` 元工具 4 个 = 39 个（MCP 动态工具不计）。
- 存储：源码中出现的 `kimo_*` key 字面量约 90+ 个（含按 `pageId` / `sessionId` 派生），审计文档口径为 89 个。
- 完成度判定：**可用**=有完整入口与失败路径；**半成品**=有数据无完整入口或缺少关键状态；**历史包袱**=无入口/不可达/与当前定位冲突。
