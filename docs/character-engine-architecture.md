# Lumia Character Engine Phase 1：现状审计 + Character Core

> 基线：`lumia-chat` main `94b03cc`（生产已上线）、`Lumia-core` main `b152a78`。
> 范围：只做代码级审计、统一数据模型与最小核心落地；**不改 UI、不改 Persona 行为、不改 Agent 工具、不改 Session Runtime**。
> 结论以真实代码与调用链为准，不含静态 UI 原型，也不把计划中的能力写成已实现。

---

## 0. 结论摘要

现状是一个**能跑、能上线、但角色身份被建模成「Live2D 模型名」**的单角色系统：
渲染链路（加载/切换/降级/显存回收）成熟，人格档案链路（自动搜索 → LLM 生成 → 提示词注入）可用，
但角色数据没有统一模型、没有 schema 版本、没有唯一 id，导致「一角色多模型」「无 Live2D 角色」
「角色级音色/关系」「按会话绑定角色」都无法表达。

本轮落地的是**数据层地基**，不是功能：

| 层 | 本轮结果 | 位置 |
| --- | --- | --- |
| 领域模型 + 校验 | 新增 Character schema v1（8 个分区）、id/路径/关系校验 | `Lumia-core/src/character/` |
| 宿主存储 + 迁移 | 旧 Live2D 数据幂等迁移、迁移记录、回滚 | `lumia-chat/src/lib/character/` |
| 运行时接入 | 启动时按需迁移一次（有旧数据才写） | `src/main.tsx` |
| UI / Persona / Agent 工具 / Session | **未改** | — |

---

## 1. 现状审计

### 1.1 Live2D 页面与组件结构

| 组件/模块 | 位置 | 职责 |
| --- | --- | --- |
| `Live2DStage` | `src/components/Live2DStage.tsx:115-704` | Agent 面板 Live2D tab：挂 canvas、换角色面板、角色资料面板、自定义导入、重试 |
| `Live2DBackground` | `src/components/Live2DBackground.tsx:19-111` | 手机沉浸模式的主视觉区，填满 AIChat 分配的展示区域（当前单一挂载点：`AIChat.tsx:4999`） |
| `Live2DLoading` | `src/components/Live2DLoading.tsx` | 首帧加载 / 切换中的轻量状态 |
| `live2dCore`（壳） | `src/lib/live2dCore.ts:1-153` | 懒加载入口：镜像状态、缓存 attach/动作指令，空会话不下载 PIXI |
| `live2dCoreImpl`（实现） | `src/lib/live2dCoreImpl.ts`（2982 行） | PIXI/Cubism 生命周期、口型、表情、动作、降级、显存回收 |
| 纯函数配置层 | `src/lib/live2d.ts:1-1312` | 模型列表/来源/URL 构造/情绪预设/指令解析 |
| 档案层 | `src/lib/live2dLore.ts:1-205` | 角色设定档案读写、提示词组装、搜索关键词 |
| 资源指标 | `src/lib/live2dVram.ts`、`live2dMetrics.ts` | 贴图显存估算/回收、加载耗时埋点 |

关键事实：Live2D **不是独立页面**，而是「对话页旁的 Agent 面板 tab」+「手机沉浸背景」两种呈现，
共享同一个 `live2dCore` 单例 canvas 状态。

### 1.2 角色列表、分类与资料来源

| 数据 | 位置 | 形态 |
| --- | --- | --- |
| 精选角色 | `live2d.ts:57-83` | 硬编码 25 条 `{ model: "001_casual", name, band }`，按乐队分组 |
| 兜底模型枚举 | `live2d.ts:139-142` | `001_casual`…`030_casual` 的字符串数组（与精选列表数量不一致） |
| 自定义模型 | `live2d.ts:86-131` | localStorage `kimo_live2d_custom_models` → `[{ model, name }]`，可存 bestdori 模型名或第三方 URL |
| 在线枚举 | `live2d.ts:1177-1191` | bestdori `_info.json` / `characters/all.2.json`，解析函数 `parseModelNames`/`parseCharacters`/`groupModels`（`live2d.ts:980-1054`） |
| 角色资料 | `live2dLore.ts:15-37` | `Live2dLore`：world/personality/tone/background/likes/relations/notes/searched/updatedAt |
| 资料生成 | `AIChat.tsx:1542-1670`、`3179-3245` | 首次启用时联网搜索 + LLM 生成 JSON，写入 `kimo_live2d_lore_<model>`，可选写知识库 |

分类实际只有两种：**内置（按 band 分组）** 与 **自定义（平铺）**；
「官方/自定义/导入/AI 辅助」这四类来源在现有数据里不可区分——
第三方 URL 与 bestdori 名字混在同一个 `custom_models` 数组，AI 只能生成资料、不能生成新角色。

### 1.3 模型加载、卸载、切换与资源管理

加载链路（`live2dCoreImpl.ts:812-1014`）：

1. `loadModel(name)` 幂等：同名 loading/ready 直接返回；不同名放行（修复过「加载中点选新角色无效」）。
2. `startLoad` 递增 `modelLoadId`，旧请求结果会被丢弃；30s 超时 → error 态。
3. bestdori：`fetchBuildData` → `buildLive2dSettings`（`live2d.ts:202-235`）；
   第三方：`fetchThirdPartyModelSafe` → Cubism2 `model.json` 或 Cubism3/4 `model3.json`（`live2d.ts:280-391`）。
4. 贴图 404 探测 + 透明 PNG 兜底；首张贴图作为静态立绘 poster（失败/上下文丢失时立即出图）。
5. 切换时旧模型放 `fadingModel` 交叉淡出，`destroy({ texture: false, baseTexture: false })`，
   贴图按 URL 从 `TextureCache` 精确回收（`live2dVram.ts:1-10`）。
6. 关闭 Live2D 开关时 `dispose()`：销毁 PIXI app、canvas、贴图，释放 WebGL 上下文（`live2dCoreImpl.ts:1802-1870`）。
7. 降级：WebGL 上下文丢失 → `degraded + poster`；低性能设备 `maxFPS=30`、关抗锯齿；页面隐藏暂停 ticker。

结论：**渲染/资源生命周期已实现且经过一轮专项优化**，本轮无需改动。

### 1.4 Agent 架构与工具注册

- 运行时：`runAgentTurn`（`piRunner.ts:240`）→ `@earendil-works/pi-agent-core` 单 run 多轮；
  预算/轮次 `resolveRunLimits`（`piRunner.ts:57-65`）、`fitMessages` 上下文裁剪（`piRunner.ts:351`）。
- 工具注册：`plugins/*Plugin.ts` 由 `import.meta.glob` 自动发现（`plugins/index.ts:18-22`），
  按 `priority` 排序聚合成工具、提示词、卡片 UI、守卫（`plugins/index.ts:124-185`）。
- 插件协议：`tools + promptLines + ui + guard + systemSection + tagPatterns`（`plugins/types.ts:63-101`）。
- 角色相关工具只有一个：`live2d_perform`（`plugins/live2dPlugin.ts:30-56`），只做动作/表情，
  **没有**角色 CRUD、切换、资料读写工具。
- `ToolContext`（`plugins/types.ts:21-55`）只传 `pageId`/`sessionId`/策略等，**没有 characterId**，
  工具层当前无法按角色工作。

### 1.5 Prompt 构建与消息上下文

- 组装器：`assembleSystem`（`skills/registry.ts:35-68`）；每段是 `{ id, text }`，
  上下文段可 clamp，指令段不 clamp；插件可追加 `systemSection`。
- 人格段：`personaSection`（`skills/personaSkill.ts:1-11`）直接取 `lorePrompt || systemPrompt`。
  `lorePrompt` 由 `buildLorePrompt`（`live2dLore.ts:165-183`）从档案生成；
  无档案时 AIChat 用「你是『角色名』…」的兜底段（`AIChat.tsx:2625-2633`）。
- Live2D 段仅在 `ctx.l2dEnabled` 时注入（`skills/registry.ts:56`），内容为表情标签 + 动作指令说明（`skills/live2dSkill.ts:4-45`）。
- `pureRole`（role 模式）会跳过记忆与人格笔记（`skills/memorySkill.ts:3-20`），避免提示词打架。
- 上下文：`buildChatContext`（`context/messages.ts`，窗口 + 确定性早期摘要）、`fitMessages`（`contextMode.ts`，保留 system 与 tool 配对）。
  主对话不再注入「其他会话的消息摘要」（会话必须彻底隔离）；跨会话只保留 `context/memory.ts` 里用户本人的长期记忆。
- 角色身份：请求时按会话绑定解析角色（`character/chatBinding.ts`），显式注入角色 id/名称/版本（`skills/personaSkill.ts`），
  界面 Live2D、会话绑定与提示词人格保持同源。
- 会话消息里不存角色 id：`Message` 只有 role/content/attachments/studyCards 等（`AIChat.tsx:289-330`）。

### 1.6 会话创建、切换、持久化与恢复

- 会话结构：`Session { id, title, messages, createdAt }`（`AIChat.tsx:325-330`），无 characterId。
- 存储：`kimo_chat_sessions_<pageId>`（`AIChat.tsx:1367-1369`）。
- 恢复：初始化时读 `sessions[0]`（`AIChat.tsx:1682-1706`），无「上次激活会话」指针。
- 持久化：流式期间 300ms 防抖，卸载时同步 flush（`AIChat.tsx:2661-2710`）。
- 新建/删除/重命名/拖拽排序都在 AIChat 内；会话与角色**完全解耦**：换角色是全局行为，
  历史会话不会带角色身份，也无法回答「这段对话用的是谁」。

### 1.7 角色相关数据结构与 localStorage 键

| key | 写入方 | 形态/默认 | 说明 |
| --- | --- | --- | --- |
| `kimo_live2d_on` | AIChat `1839-1908` | `"1"` / `"0"`，默认开 | 用户级 Live2D 开关 |
| `kimo_live2d_model` | `live2d.ts:1058-1063` | `""` / `"auto"` / 模型名 | 全局当前模型（角色身份的事实来源） |
| `kimo_live2d_custom_models` | `live2d.ts:92-131` | `[{model,name}]` | 自定义/第三方模型 |
| `kimo_live2d_auto_pick` | `live2d.ts:1083-1108` | `{model,ts}`，TTL 1h | AI 自动选角缓存 |
| `kimo_live2d_picker_cache_v1` | `live2d.ts:1146-1161` | `{ts,models,characters}`，TTL 24h | 在线枚举缓存 |
| `kimo_live2d_persona_mode` | `live2dLore.ts:80-85` | `prompt` / `role`，默认 role | 人格来源（全局） |
| `kimo_live2d_lore_<model>` | `live2dLore.ts:111-140` | `Live2dLore` JSON | 角色设定档案，**主键是模型名** |
| `kimo_live2d_lore_to_kb` | `live2dLore.ts:89-94` | `"1"` / `"0"` | 档案是否写入知识库 |
| `kimo_l2d_metrics` | `live2dMetrics.ts:139` | `"1"` | 调试埋点开关 |
| `kimo_ai_avatar_<pageId>` | `avatar.ts:14-57` | dataURL/http/站内路径 | 页面机器人头像，**不是角色头像** |
| `kimo_ai_persona_<pageId>` | `chatSettings.ts` | 文本 | auto-knowledge 人格笔记（用户侧），非角色资料 |
| 站点设置 `live2d_enable` / `live2d_model` | 后端 `SiteSettings` | 字符串 | 站点级默认开关与模型 |
| `kimo_ai_agent_tab_<pageId>` / `kimo_ai_agent_state_<pageId>` / `kimo_ai_agent_width` | `AgentPanel.tsx:109-128`、`AIChat.tsx:2115-2452` | JSON/数字 | 面板位置与宽度（角色 tab 的容器状态） |

问题：同一「角色」的元数据散落在 8 个 key、4 个模块（`live2d.ts` / `live2dLore.ts` / `AIChat` / `AgentPanel`），
没有统一读写入口，也没有任何 `schemaVersion`。

### 1.8 PC / 移动布局

- 断点：`isMobile = window.innerWidth < 1024`（`AIChat.tsx:1862-1869`）。
- PC：Agent 面板是右侧可拖拽宽度的列（`AIChat.tsx:6254-6266`，宽度 `kimo_ai_agent_width`）；
  面板头部只有「产物 / Live2D」两个页面级入口（`AgentPanel.tsx:1031-1097`）。
- 移动：Agent 面板从底部上滑的 sheet（`AIChat.tsx:6295-6300`）；
  `live2dImmersive = l2dEnabled && !agentOpen && isMobile`（`AIChat.tsx:1871`），
  角色填满主视觉区，消息流与输入区在下方（`Live2DBackground.tsx:58-70`）。
- 沉浸模式会跟随 `visualViewport` 收缩，处理软键盘（`AIChat.tsx:1874-1899`）。

### 1.9 「选择角色」「角色资料」两个 Tab 的实际交互

位置：`Live2DStage.tsx:311-660` 的底部悬浮胶囊 → 弹层（`panelTab: "char" | "lore"`，`Live2DStage.tsx:122-124`）。

**选择角色（char）**
- 「自动选角」按钮：写 `kimo_live2d_model = "auto"`，先随机加载一个，再 `requestAutoPick()` 让 AIChat 用 AI 选角（`Live2DStage.tsx:258-270`）。
- 按乐队手风琴分组，当前角色所在乐队自动展开（`Live2DStage.tsx:143-150`）。
- 自定义区：输入 bestdori 模型名或第三方 URL，写入 `kimo_live2d_custom_models` 并立即加载（`Live2DStage.tsx:186-209`）；可删除。
- 一键导入 shizuku 示例模型（`live2d.ts:240-241`）。

**角色资料（lore）**
- 读 `loadLore(core.modelName || resolveLive2dModel(...))`（`Live2DStage.tsx:42-44`），
  按世界观/性格/语气/背景故事/喜好/朋友关系/资料要点逐项展示（`Live2DStage.tsx:64-112`）。
- 无档案时只显示空态与「首次会自动生成」提示；**没有编辑入口**，资料只能由 AIChat 的自动流程生成。
- 订阅 `live2dCore` 状态变化强制重渲染，以便档案生成完成后刷新（`Live2DStage.tsx:35-41`）。

### 1.10 Anki / 知识库 / 学习库与角色系统的关联

| 关联 | 位置 | 现状 |
| --- | --- | --- |
| 学习事件 → 角色表情 | `learning/live2dBridge.ts:1-39`、`avatarEvents.ts:8-33`、`AIChat.tsx:1913-1927` | 复习开始/评分/完成映射到 `thinking/sad/happy/neutral`；单向事件，**不读写角色数据** |
| 学习会话模式 | `learning/session.ts:15` | `LearningMode` 含 `"live2d"`，只是 UI 展示模式 |
| 角色资料 → 知识库 | `AIChat.tsx:3209-3218` | 生成档案后按 `kimo_live2d_lore_to_kb` 决定是否 `saveKbEntry("「名」角色设定档案", loreToText(...))` |
| 知识库 → 角色 | — | 无反向引用：知识库条目不知道属于哪个角色 |
| Anki 卡片 → 角色 | — | 卡片只有科目/知识点（`srs.ts`），无 characterId；换角色不影响复习 |
| `loadAllLore` | `live2dLore.ts:117-131` | 注释称「供知识库面板角色设定分区展示」，但**全仓无 UI 消费方**，属于计划中/死代码 |

### 1.11 审计结论分类

**已实现（可复用）**
1. Live2D 运行时与资源治理：懒加载、超时、贴图兜底、立绘降级、显存回收、dispose、低端降档。
2. 模型来源适配：bestdori 反代、第三方 Cubism2/Cubism3-4、同源 Worker 代理。
3. 情绪/动作体系：9 种情绪预设、动作候选、`[PARAM]/[MOTION]/[EMOTION]/[LOOK]` 解析、点击命中反应。
4. 人格档案生成链路：搜索 → LLM JSON → 档案 → 提示词；离线兜底段。
5. Prompt 分段机制（`SkillSection` + `assembleSystem`）与插件扩展点。
6. Agent 工具注册/守卫/卡片 UI；`live2d_perform` 指令通道。
7. 学习事件 → 表情桥；面板 tab/宽度持久化。

**问题（本轮不修，记录待后续 Phase）**

| # | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| C1 | 角色身份 = 模型名 | `kimo_live2d_model`、`kimo_live2d_lore_<model>`、`LIVE2D_CHARACTERS` | 一角色多模型/无模型角色无法表达；换装/改名即丢档案 |
| C2 | 无统一角色数据层 | 8 个 key 分散在 4 个模块 | 读写口径不一、无法整体导出/迁移 |
| C3 | 无 schema 版本 | 所有 key 无 `schemaVersion` | 结构升级只能靠字段探测，易静默丢数据 |
| C4 | 档案校验只有 `name` 非空 | `live2dLore.ts:98-109` | 半写入/损坏 JSON 直接进 UI |
| C5 | 无路径/来源安全校验 | `isThirdPartyModelInput` 只判 `http(s)` 或含 `/`（`live2d.ts:256-259`） | 第三方模型可导入非 JSON/带凭据 URL；无格式约束 |
| C6 | 角色是全局单例 | `AIChat.tsx:2603-2633` | 无法按会话/工作区使用不同角色；auto 选角缓存 1h 过期后跳变 |
| C7 | 资料生成耦合在 1600+ 行组件 | `AIChat.tsx:3179-3245` | 不可单测、不可复用、阻断聊天期间无法并发生成 |
| C8 | 名册/枚举双份且不一致 | 25 条 `LIVE2D_CHARACTERS` vs 30 条 `CURATED_LIVE2D_MODELS` | 数据源变更要改代码；未知模型回退名不一致 |
| C9 | 声音/关系/主题无角色级结构 | TTS 走 `chatSettings.ts` 全局；关系是 `relations` 自由文本 | 一角色一音色/关系网无法落地 |
| C10 | 工具层无角色上下文 | `ToolContext` 无 characterId | Agent 无法按角色执行/切换 |
| C11 | `loadAllLore` 无消费方 | `live2dLore.ts:117` 注释与 UI 不符 | 死代码，误导后续开发 |
| C12 | 前缀重叠 | `kimo_live2d_lore_*` 与 `kimo_live2d_lore_to_kb` | 枚举档案时会把偏好键当档案（迁移代码已显式排除） |

**需重构（按 Phase 排期）**
- Phase 2：角色数据层成为唯一读写入口；`Live2DStage` 资料 tab、AIChat 档案生成改读新 store；`personaMode` 下沉到角色。
- Phase 3：会话绑定角色（`Session.characterId`）、角色级音色、角色 CRUD/切换 Agent 工具。
- Phase 4：官方名册数据化（JSON/远程清单）、角色导入导出包、AI 辅助创建角色（不是只生成资料）。

**新增数据结构（本轮）**
- core：`Character`（8 分区）、`CharacterCollection`、`CharacterModelRef/Source`、校验问题结构。
- chat：`CharacterRecord`（镜像）、`CharacterStateRecord`、`CharacterMigrationRecord`、`LegacyCharacterSnapshot`。

**兼容风险（本轮已处理/待观察）**
- 旧 key 一律保留，迁移只写新 key；回滚删除新 key 即可。
- core 私有、chat 公开 CI：暂以类型镜像落地，存在字段漂移风险（见 §3.5）。
- 启动时迁移会在 localStorage 增加约「角色数 × 1KB」；写失败静默，不影响旧功能。
- 多标签页同时首次启动可能重复写同一结果（幂等，不会丢数据）。

---

## 2. Character 数据模型设计

### 2.1 分层

```
Character
├─ schemaVersion: 1
├─ identity        characterId / name / aliases / source / version / createdAt / updatedAt
├─ profile         tagline / description / series / gender / age / birthday / height / tags / avatarUrl
├─ persona         systemPrompt / world / personality / tone / background / likes / firstPerson / catchphrases / rules
├─ knowledge       entries[] / linkedEntryIds[] / allowWebLookup / verified
├─ appearance      models[] / defaultModelId / themeColor / backgroundUrl / scale / anchor
├─ voice           enabled / ttsSource / ttsVoice / ttsTemplate / volume / speed / emotionMotions
├─ relationships   items[]（targetCharacterId + type + label + mutual）/ note
└─ metadata        revision / origin(provider,url,license) / aiAssisted / migratedFrom / legacyModelNames
```

设计要点：

1. **身份与模型解耦**：`identity` 是稳定身份，`appearance.models` 是可变外观。
   一角色多模型 = 多个 `CharacterModelRef`；无 Live2D 角色 = `models: []`。
2. **来源与版本显式化**：
   - `identity.source`：`official | custom | imported | ai-assisted`；
   - `identity.version`：角色定义版本（作者维护），不是 schema 版本；
   - `metadata.revision`：每次写入 +1，便于乐观并发与导出对比；
   - `metadata.origin.provider`：`lumia | bestdori | third-party | local | user`，`origin.url` 可追溯。
3. **关系不伪造**：旧数据的自由文本关系进 `relationships.note`；
   结构化 `items` 只允许指向真实存在的 `characterId`（校验时未知目标降级为警告）。
4. **知识只存引用**：`knowledge.entries` 存角色私有小条目（迁移旧 `notes`），
   大块资料仍由知识库持有，用 `linkedEntryIds` 关联，避免两份真相。
5. **声音随角色**：`voice.emotionMotions` 是「情绪 → 模型动作名」映射，
   不同模型动作集不同，因此不能留在全局设置里。

### 2.2 character_id 与唯一性

- 规则：`^[a-z0-9][a-z0-9._-]{0,63}$`（小写开头，最长 64）。
- 理由：可直接做 localStorage key 片段/URL 片段，避免大小写不敏感文件系统冲突。
- 生成策略（迁移/新建）：
  - 官方：`official-<3 位编号>`（如 `official-001`）；
  - 自定义 bestdori：`custom-<3 位编号>`（如 `custom-026`）；
  - 第三方式导入：`imported-<文件名 slug>-<FNV-1a 7 位>`（同 URL 稳定）；
  - 裸名字/AI 草稿：`custom-<slug>` / `ai-<slug>`，冲突时追加 `-2`。
- 集合级校验：`characterId` 重复 → `duplicate-id`，该条不进入结果集；
  角色内 `modelId` 重复或同一模型来源重复挂载 → `duplicate-id` / `invalid-model`。

### 2.3 多来源、多模型、无模型、AI 辅助

| 需求 | 模型表达 | 校验行为 |
| --- | --- | --- |
| 官方角色 | `source: "official"` + `origin.provider: "lumia"` | 允许无模型（纯文本官方角色） |
| 自定义角色 | `source: "custom"` + `origin.provider: "user"` | 允许无模型 |
| 导入角色 | `source: "imported"` + `origin: { provider: "third-party", url }` | 模型 URL 必须安全、以 `.json` 结尾 |
| AI 辅助创建 | `source: "ai-assisted"` + `metadata.aiAssisted { model, generatedAt, fields }` | 与普通角色同一套校验；草稿确认由后续 Phase 的 UI 负责 |
| 无 Live2D 角色 | `appearance.models: []` | 合法；`resolveDefaultModel()` 返回 `null` |
| 一角色多模型 | `models[]` + `defaultModelId` | 默认模型必须在列表内；多个 `default:true` 只告警 |

### 2.4 Schema 校验与模型路径资源校验

core 实现（`Lumia-core/src/character/validate.ts`）：

| 函数 | 作用 |
| --- | --- |
| `validateCharacter(raw)` | 校验 + 规范化单角色；`ok:false` 返回带 JSON 路径的问题列表，不抛异常 |
| `validateCharacterCollection(raw)` | 校验集合；id 重复失败、关系未知目标告警、只保留合法成员 |
| `isValidCharacterId` | 小写 slug 规则 |
| `isSafeModelUrl` | 仅 http(s)、带主机、无凭据、无空白、路径 `.json` |
| `isSafeLocalModelPath` | 同源绝对路径、无 `//`/`..`/反斜杠、`.json` 结尾 |
| `isSafeAssetPath` / `isSafeAssetUrl` | 头像/背景等静态资源的路径安全（不限扩展名） |
| `inferModelFormat` | bestdori → cubism2；`model3.json` → cubism3 |
| `modelSourceKey` | 同一角色内模型去重键 |
| `resolveDefaultModel` | `defaultModelId` > `default:true` > 首个 > `null` |
| `createCharacter` | 补默认值（版本/时间/来源 provider/空模型） |

资源校验的边界：**只做路径与形态校验，不发网络请求**。
「资源是否真的存在」由宿主探测（现有 `canLoadImage` 贴图探测、buildData 拉取失败重试），
避免 core 引入网络依赖。

### 2.5 现有数据 → 新模型映射

| 旧字段/键 | 新位置 | 说明 |
| --- | --- | --- |
| `kimo_live2d_model` | `state.activeCharacterId/activeModelId` | `auto` → `state.mode = "auto"` |
| `kimo_live2d_lore_<model>.name` | `identity.name` | 官方名册优先 |
| `.world/.personality/.tone/.background/.likes` | `persona.*` | 逐字段 |
| `.relations` | `relationships.note` | 自由文本，不拆结构化目标 |
| `.notes` | `knowledge.entries[0]`（`legacy-notes`） | 保留原文 |
| `.searched` | `knowledge.verified` | 仅 true 时写入 |
| `.updatedAt` | `identity.createdAt/updatedAt` | epoch ms → ISO |
| `kimo_live2d_custom_models` | `appearance.models[]` | bestdori/URL 分别映射来源 |
| `kimo_live2d_persona_mode` | `state.personaMode` | 全局偏好，不复制到每个角色 |
| `kimo_live2d_lore_to_kb` | `state.loreToKb` | 同上 |
| `kimo_ai_avatar_<pageId>` | 不迁移 | 属于页面机器人头像，不是角色资产 |
| `kimo_ai_persona_<pageId>` | 不迁移 | 用户侧人格笔记 |

---

## 3. Character Core 落地

### 3.1 core 代码结构

```
Lumia-core/src/character/
├─ types.ts      Character schema v1（8 分区 + 模型来源 + 集合）
├─ validate.ts   校验/规范化、id/路径/关系规则、createCharacter
└─ index.ts      入口（根入口与 "./character" 子路径同时导出）
```

- 新增 `package.json` 导出 `"./character"`；
- `src/index.ts` 追加 `export * from "./character/index.js"`；
- `scripts/verify-package.mjs` 的消费者探针增加 `validateCharacter` / `validateCharacterCollection` 与 schemaVersion 断言；
- `README.md` 增加「角色域合同」与目录说明；
- 约束扫描（零 React / 零 DOM / 零 localStorage / 零 Node API / 无模块级可变状态）通过。

### 3.2 宿主存储（lumia-chat）

```
lumia-chat/src/lib/character/
├─ types.ts     schema v1 宿主镜像（注释说明与 core 对齐、待替换为 import type）
├─ migrate.ts   旧数据 → Character 的纯函数（可注入 roster 与时钟）
├─ store.ts     localStorage 读写、幂等迁移、备份、回滚
└─ index.ts    统一入口
```

新增 key：

| key | 内容 | 写入时机 |
| --- | --- | --- |
| `kimo_characters_v1` | `{ schemaVersion: 1, characters: Character[], updatedAt }` | 迁移成功 |
| `kimo_character_state_v1` | `{ schemaVersion, activeCharacterId, activeModelId, mode, personaMode, loreToKb, updatedAt }` | 迁移成功 |
| `kimo_character_migration_v1` | 迁移记录（时间/数量/读取到的旧 key） | 迁移成功 |
| `kimo_character_migration_backup_v1` | 旧 key 原始值的快照（配额不足时静默跳过） | 迁移成功 |

读路径全部容错：损坏 JSON / 版本不符 / 非数组 → `null`，不抛异常；
写路径返回 boolean，失败静默（与现有 `chatSettings` 的存储错误提示互不影响）。

启动接入：`src/main.tsx` 的 `bootstrap()` 调用 `ensureCharacterStore()`（`main.tsx:38-45`）。
只有「存在旧数据且尚未迁移」才写入，新用户/从未启用 Live2D 的用户不会产生任何新 key。

### 3.3 迁移方案

纯函数 `migrateLegacyCharacters(snapshot, roster, now)`：

1. **读取快照**（`readLegacySnapshot`）：枚举 `kimo_live2d_lore_*`（排除 `kimo_live2d_lore_to_kb`）、
   自定义模型、当前模型、人格模式、loreToKb；损坏条目丢弃。
2. **建官方角色**：名册每条 `NNN_casual` → `official-NNN`，挂 `bestdori` 模型。
3. **并入自定义模型**：bestdori 编号命中官方角色 → 合并为同角色第二模型；否则 `custom-NNN`；
   URL → `imported-<slug>-<hash>`；裸名字 → `custom-<slug>`（无模型来源，不伪造 `models`）。
4. **归并档案**：按模型编号归并；同角色多份档案取第一份人格，模型全部保留。
5. **解析默认模型与状态**：选中的模型 → `defaultModelId` + `state.active*`；`auto` → `state.mode = "auto"`。
6. **写入**：`kimo_characters_v1` / `kimo_character_state_v1` / 迁移记录 / 备份快照。

幂等与顺序：
- 有迁移记录 → `skipped(already-migrated)`；有角色集合但无记录 → `skipped(store-exists)`；
- `force: true` 可重跑，结果相同（id 由编号/URL 哈希决定，不依赖时间）；
- 多标签页同时首次启动：两边生成相同结果，后写覆盖前写，不丢数据。

### 3.4 回滚思路

- **不删不改旧 key**：迁移全程只读旧 key，任何时刻旧版逻辑仍能读到原数据。
- 一键回滚：`rollbackCharacterMigration()` 删除 4 个新 key（含备份），旧数据原样保留。
- 手工回滚：删除 `kimo_characters_v1` / `kimo_character_state_v1` / `kimo_character_migration_v1` 即可。
- 迁移记录 + 备份快照可用于对齐排查（`kimo_character_migration_backup_v1`）。
- 风险：Phase 1 没有任何 UI 读新 store，因此「双写不一致」不存在；
  Phase 2 起必须规定写序（先写新 store 成功再更新旧 key，或进入只读旧 key 的过渡期）。

### 3.5 core 与 chat 的接入路径

现状约束：**Lumia-core 是私有仓库，lumia-chat 是公开仓库且 CI 只跑 `npm ci`**，
因此 chat 不能直接 `import "@lumia/core/character"`（公开 CI 装不到私有包）。

本轮选择：chat 侧 `src/lib/character/types.ts` 保留逐字段镜像，**只镜像类型，不复制校验逻辑**；
完整 schema/路径校验以 core 为准。三种收敛路径与成本：

| 方案 | 做法 | 成本 | 风险 |
| --- | --- | --- | --- |
| A. core 转公开（或公开只读镜像仓） | chat 加 `@lumia/core` 依赖，删除镜像类型 | 低 | 需产品/法务确认 core 公开范围 |
| B. 私有 registry / GitHub Packages | CI 注入 token 安装 | 中 | CI 密钥管理、本地开发需登录 |
| C. 构建期同步（vendor + 校验哈希） | 脚本从 core 复制 character 目录，CI 校验一致 | 中 | 上游改动需重跑同步，易忘 |

在 A/B 落地前，镜像类型的漂移由两侧单测字段断言兜底（本轮已覆盖 id/路径/多模型/无模型等关键字段）。

---

## 4. 测试与验收

### 4.1 覆盖矩阵

| 要求 | core 用例 | chat 用例 |
| --- | --- | --- |
| schema 校验 | `validateCharacter`：必填/版本/来源/时间/知识/关系/外观/声音 | 损坏集合返回 null、畸形成员丢弃 |
| ID 唯一 | `isValidCharacterId`、集合 `duplicate-id` | 读取时按 characterId 去重 |
| 路径校验 | URL（协议/凭据/空白/`.json`）、本地路径（`//`/`..`/反斜杠）、资源路径 | 迁移产出的 model source 形态（bestdori 正则/URL 哈希） |
| 多模型 / 无模型 | 一角色多模型、默认模型解析、空模型合法 | bestdori 编号并入官方角色、裸名字 → 无模型角色 |
| 旧数据迁移兼容 | —（core 不读旧数据） | 快照读取、字段映射、幂等、force、无源、写失败、回滚、旧 key 不变 |
| 来源/版本 | `createCharacter` 默认 provider、revision、aiAssisted | 迁移后 official/custom/imported 来源与 `metadata.origin` |

数量：core 新增 25 个用例（`src/__tests__/character/validate.test.ts`）；
chat 新增 26 个用例（`characterMigrate.test.ts` 11 + `characterStore.test.ts` 15）。

### 4.2 门禁

| 仓库 | 命令 | 结果（本轮实测） |
| --- | --- | --- |
| Lumia-core | `npm run check`（lint → typecheck → constraints → test → build → verify:package） | 通过：10 文件 / 141 用例；`verify:package` 可 import 根入口、`./runtime`、`./character` |
| lumia-chat | `npm run lint` | 通过：243 文件，0 error（既有 warning 不含新增无用 spread） |
| lumia-chat | `npm run build` | 通过：`tsc -b && vite build`，产物正常分包 |
| lumia-chat | `npm test` | 通过：74 文件 / 1105 用例（新增 26 个角色用例全绿） |

> 基线对照：本轮改动前 chat 为 72 文件 / 1079 用例；新增 2 个测试文件、26 个用例，无既有用例修改。

---

## 5. 兼容性、复用与风险

### 5.1 已实现 / 可复用

- 渲染与资源治理整链路可直接复用，Character 只替换「角色是什么」的数据层。
- `assembleSystem` 的分段机制可容纳未来 `character` 段，无需改 Agent 运行时。
- 情绪/动作常量与解析器可平移到角色级 `voice.emotionMotions`（Phase 3）。
- 学习事件 → 表情桥保持不变：角色引擎不接管学习数据。

### 5.2 兼容性结论

1. 旧 localStorage 数据 **零修改、零删除**；迁移只新增 key。
2. 旧版功能（Live2D 开关、换角色、档案生成、提示词注入）在 Phase 1 完全按原逻辑运行——
   因为没有任何 UI/业务代码读取新 store。
3. 新 store 读取失败（损坏/配额/隐私模式）一律降级，不会阻塞启动或聊天。
4. 回滚成本 = 删除 4 个新 key，无需恢复旧数据。
5. 已知不一致：core 类型与宿主镜像类型需人工保持同步（§3.5）。

### 5.3 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 类型镜像漂移 | 宿主写入 core 不认识的结构 | 两侧单测字段断言；优先推进方案 A/B |
| 启动迁移增加存储 | 角色多 + 大档案时占用 quota | 角色数据每条 <1KB；备份写失败静默；不影响旧 key |
| 迁移后两套数据并存 | Phase 2 双写期可能不一致 | 明确定义写序；Phase 2 前新 store 只读 |
| URL 变更导致新角色 | 同一角色导入不同 URL 会分裂 | `metadata.legacyModelNames` + 后续「合并角色」能力 |
| 多标签页并发 | 重复写同一结果 | 幂等生成；marker 最后写入 |
| 自动迁移时机 | 用户首次打开即写新 key | 仅存在旧数据才写；可在 Phase 2 改为设置页显式触发 |
| 包体积 | core 新增纯类型/校验，体积可忽略；chat 启动多一次同步读 | 迁移只读几个 key；无新增运行时依赖 |

### 5.4 本轮明确不做

- 不改 Live2D 渲染、不改 UI（选择角色/资料 tab 仍读旧 key）。
- 不改 Prompt 装配与 Persona 行为（`buildLorePrompt` 仍是人格来源）。
- 不改 Agent 工具与 `ToolContext`（无 characterId）。
- 不改 Session 结构与持久化（会话仍不绑定角色）。
- 不迁移 `kimo_ai_avatar_*` / `kimo_ai_persona_*`（属于用户/页面，不是角色）。

---

## 6. 数据流变化（PR 正文用）

**迁移前**

```
Live2DStage / AIChat
  → kimo_live2d_model（模型名）
  → kimo_live2d_lore_<model>（档案，主键=模型名）
  → live2dCore.loadModel(modelName)
  → assembleSystem(persona=lorePrompt|systemPrompt)
```

**迁移后（Phase 1：旁路写入，不改变主链路）**

```
启动 bootstrap
  → readLegacySnapshot()（只读旧 key）
  → migrateLegacyCharacters(snapshot, roster)
      → Character[]（identity/persona/knowledge/appearance/...）
      → CharacterState（active/mode/personaMode/loreToKb）
  → 写 kimo_characters_v1 / kimo_character_state_v1 / 迁移记录 / 备份
  → 旧主链路继续运行（未读取新 store）
```

**Phase 2 目标**

```
CharacterStore（唯一读写入口）
  → Live2DStage 资料 tab / AIChat 档案生成 / Persona 段
  → live2dCore.loadModel(resolveDefaultModel(character))
  → Session 绑定 characterId
```

---

## 7. 后续 Phase 拆分（建议）

| Phase | 内容 | 验收 |
| --- | --- | --- |
| 2 | Character store 成为唯一入口；`Live2DStage` 资料 tab 与 AIChat 档案生成改读新模型；`personaMode` 下沉角色；旧 key 进入只读兼容期 | 换角色后资料/人格稳定；旧数据不丢；回归 Live2D 专项 |
| 3 | 会话绑定角色；角色级 TTS/音色；角色 CRUD 与切换 Agent 工具（`character_*`） | 同一会话角色一致；工具可切换且可回滚 |
| 4 | 官方名册数据化；角色导入导出包（含模型引用）；AI 辅助创建角色；知识库反向关联角色 | 导入包可校验/可回滚；AI 草稿需确认 |

---

## 8. 附录：本轮文件索引

**Lumia-core**
- `src/character/types.ts`、`src/character/validate.ts`、`src/character/index.ts`
- `src/__tests__/character/validate.test.ts`
- `src/index.ts`、`package.json`、`scripts/verify-package.mjs`、`README.md`

**lumia-chat**
- `src/lib/character/{types,migrate,store,index}.ts`
- `src/lib/__tests__/characterMigrate.test.ts`、`characterStore.test.ts`
- `src/main.tsx`（启动接入）
- `docs/character-engine-architecture.md`（本文）
