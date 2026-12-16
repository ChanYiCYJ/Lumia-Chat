# LumiaChat Agent 架构审计（Phase 1）

审计对象：`ChanYiCYJ/LumiaChat`（本地优先的 React 19 + Vite + Cloudflare Worker AI 应用）
方法：Ponytail `ponytail` / `ponytail-audit` 规则——先读真实代码与调用链，只报有具体触发场景的问题，给最小修复。
基线（实测）：构建通过；69 个测试文件 / 1041 用例全绿；lint 0 error。此前已完成：worker 死代码清理、代理守卫、存储写失败提示、面板懒加载、CI。

假设负载：单用户浏览器本地使用；数据量按「数千条消息 / 数千张卡」评估。多标签页与多设备同时写属于当前架构的真实边界。

---

## 1. 架构地图（现状）

| 层 | 位置 | 职责 |
|---|---|---|
| UI 容器 | `src/components/AIChat.tsx`（6533 行） | 会话、发送、流式、面板开关、主视图、Live2D 开关、持久化 |
| 面板/页面 | `AgentPanel.tsx`、`PluginsPage.tsx`、`StudyWorkspace.tsx`、`SettingsTab.tsx` | 知识库/产物/Live2D/设置；插件管理；学习库 |
| Agent 运行时 | `src/lib/agent/piRunner.ts` | `runAgentTurn`：pi-agent-core Agent、多轮工具循环、预算、abort、上下文裁剪 |
| 模型适配 | `src/lib/agent/piLlm.ts` | 流式函数、provider → pi model、tools 不支持检测 |
| 工具注册表 | `src/lib/agent/plugins/index.ts` | `import.meta.glob` 自动发现、priority、禁用开关、守卫、工具 UI、提示词 |
| 工具实现 | `plugins/*Plugin.ts`（12 个插件，39 个静态工具；其中 4 个是 `plugin_forge_*` 元工具，且不含 forge 运行时生成的 `u_*` 工具） | web/kb/artifacts/notion/todo/study/anki/live2d/mcp/forge/image |
| 上下文 | `src/lib/contextMode.ts` | `fitMessages`：字符预算裁剪，保留 system 与 tool 结果 |
| 知识库 | `src/lib/kb.ts`、`kbStore.ts`、`plugins/kbPlugin.ts` | 条目级 Markdown，localStorage 全量数组；关键词 `includes` |
| 学习 | `src/lib/study.ts`、`studyChat.ts`、`plugins/studyPlugin.ts` | 科目/知识点/课件/进度；对话卡引用 |
| 复习 | `src/lib/srs.ts`、`plugins/ankiPlugin.ts`、`StudyChatCard.tsx` | 卡片与 SM-2 变体调度；四档评分；对话内复习 |
| Live2D | `src/lib/live2dCore.ts`、`live2d.ts`、`Live2DStage.tsx`、`plugins/live2dPlugin.ts` | 模型/动作/情绪；Agent 指令通道 |
| 持久化 | localStorage（89 个 key） | 会话、卡片、科目、KB、产物、待办、设置 |
| 边缘 | `worker.js`（886 行） | `/api/deepseek/*`、图片搜索、TTS、Live2D 代理、静态资源 |

**关键结论：统一 Runtime 已经存在**（`runAgentTurn` + 插件注册表 + pi-agent-core 的工具循环）。不需要再建 Orchestrator / ToolRegistry / Executor 四套新服务；Ponytail 原则下应整理现有实现，而不是平移到新抽象层。

---

## 2. 真实调用链

### 2.1 对话（两条通道并存）
1. `AIChat` 组装 `systemPrompt`（`assembleSystem` + 插件 `promptLines`）。
2. 原生通道：`runAgentTurn` → `createAgentTools(ctx)` → pi-agent-core `Agent.prompt` → 多轮 `prepareRequest`（工具集变化时重建）→ `beforeToolCall`（预算/只读/联网/插件守卫）→ 工具执行 → 结果回填 → 最终正文（`piRunner.ts:136-384`）。
3. 回退通道：模型明确不支持 tools 时（`toolsUnsupported`），走旧 `[TAG:]` 通道（`piRunner.ts:87-88`、`piTools.ts:12`）。
4. 流式：`onToken` 更新消息；`AbortController` → `agent.abort()`（`piRunner.ts:271-282`）。
5. 持久化：消息写入 `SESSION_STORAGE(pageId)`，300ms 防抖；写失败横幅（`AIChat.tsx:2228-2267`）。

### 2.2 工具
- 注册：`plugins/*Plugin.ts` 自动发现，`priority` 排序（`plugins/index.ts:18-73`）。
- 声明：35 个工具，每轮**全量**下发；只有 `finalizing` 时清空（`piRunner.ts:229-242`）。
- 执行：pi-agent-core 顺序执行 `toolExecution: "sequential"`；失败 `throw` → `isError` 结果给模型（`piTools.ts:11`）。
- 权限：只读模式拦截 `WRITE_TOOLS`（`piRunner.ts:113-133, 253-259`）；联网/Fast/插件配置由 `guardTool` 统一拦（`plugins/index.ts:135-144`）。
- 观察：`onToolStart/onToolEnd` 提供工具卡；AIChat 把学习类工具结果映射成对话卡（`studyChat.ts:115-142`）。

### 2.3 学习 / 复习
- 出题：`study_practice` → AI 生成「问/答」→ `parseCards` → `addCards`（直接落库）→ 返回 `practice` 卡（`studyPlugin.ts:284-344`）。
- 补卡：`anki_add_cards` → 校验科目/知识点 → `addCards`（直接落库）→ 返回 `practice` 卡（`ankiPlugin.ts:100-131`）。
- 复习：`StudyChatCard.MiniReview` 显示正面 → 显示答案 → Again/Hard/Good/Easy → `gradeCard` 写回 `kimo_study_cards_v1` → 队列下一张（`StudyChatCard.tsx:78-129`）。
- 调度：ease 1.3–2.8 的 SM-2 变体；`again` 10 分钟，其余 `interval * ease`（`srs.ts:148-183`）。

### 2.4 知识库
`kb_save` → `saveKbEntrySmart`（本地 + 可选 Notion）→ `kb_search` 对整条 `name/content` 做 `includes`，命中后按 4000 字符 / 每条 800 截断，无来源 id（`plugins/kbPlugin.ts:28-90`）。

---

## 3. 问题清单（按影响排序）

### 必修（数据完整性 / 真实 bug / 安全）

**1. 复习没有 ReviewLog，四档评分不可追溯**
- 现象：`gradeCard` 只覆盖卡片字段，不记录本次评分；`srsStats` 只有 total/due/fresh/mature。
- 证据：`src/lib/srs.ts:185-205`（原地更新后 save，无日志）、`src/lib/srs.ts:207-221`。
- 影响：无法回答「为什么这个知识点总忘」，无法做 retention/薄弱点分析；用户要求的复习历史不存在。
- 最小修复：新增 `kimo_srs_reviews_v1`（追加写），`gradeCard` 写 `{cardId, grade, at, prevDue, nextDue, prevInterval, nextInterval, ease}`；提供 `reviewLogs(cardId?)` 与 retention 统计。保留旧卡片字段不变。

**2. 复习评分可被连点，重复调度**
- 现象：四档按钮无 pending 锁；`gradeCard` 同步读改写 localStorage，同一张卡连点两次会连续推进两次间隔。
- 证据：`src/components/StudyChatCard.tsx:78-82, 111-129`。
- 影响：一次真实的「Good」可能变成两次，间隔被拉长；复习计划不可信。
- 最小修复：`grade()` 加 `busy` 状态/`useRef` 锁；`gradeCard` 返回 `undefined`（卡已删）时提示而非静默前进。

**3. 制卡没有草稿/确认/编辑，直接落库**
- 现象：`anki_add_cards` 与 `study_practice` 直接 `addCards`；UI 只能整卡复习，不能编辑、单卡删除、撤销本次新增。
- 证据：`src/lib/agent/plugins/ankiPlugin.ts:118-130`、`src/lib/srs.ts:85-123`。
- 影响：AI 生成的低质量卡片立即进入复习队列；用户要求的「生成 → 草稿 → 校验 → 确认」缺失，也无法纠正。
- 最小修复：工具返回草稿（不写库），对话卡渲染可编辑草稿 + 「保存/丢弃」；保存调用 `addCards(subject, node, pairs, {source})`。草稿随消息存在当前会话，天然隔离。

**4. 破坏性工具没有二次确认**
- 现象：只读权限能拦写工具，但标准/自动模式下 `kb_delete`、`delete_artifact`、`todo_clear` 等直接执行；任何越权提示词或误判都能删数据。
- 证据：`src/lib/agent/piRunner.ts:113-133, 253-259`（只有只读拦截）；`plugins/index.ts:135-144`（无破坏性守卫）。
- 影响：不可恢复的本地数据删除；与用户要求的「涉及删除/覆盖/外部写入必须确认」相悖。
- 最小修复：破坏性工具参数增加 `confirm: boolean`，缺省 `fail("需要用户确认：说明将删除什么，得到同意后带 confirm:true 重试")`；在 `beforeToolCall` 对 `delete_*`/`*_clear` 做同名检查。代码确定性判断，不靠 system prompt。

**5. 多标签页/并发写丢更新**
- 现象：`loadCards → 修改 → saveCards`、`loadSubjects → save`、KB 全量写；两处同时写时后写覆盖先写。
- 证据：`src/lib/srs.ts:85-123, 185-205`；`src/lib/study.ts:32-63`；`src/lib/kb.ts:267-283`。
- 影响：多开标签页或快速连续操作会丢卡片/进度；没有检测与提示。
- 最小修复：写入前比对 `kimo_srs_rev` 等修订号，变化则重新读取并合并（按 id + `updatedAt`），失败重试一次；监听 `storage` 事件刷新页面状态。不使用事务（localStorage 没有），但保证不静默覆盖。

**6. 卡片无来源追踪**
- 现象：`StudyCard` 只有 `subjectId/nodeId`；不知道卡片来自哪条对话/哪篇文档。
- 证据：`src/lib/srs.ts:9-25`。
- 影响：无法满足「来源追踪」；删除/回溯/去重都只能按知识点粗粒度处理。
- 最小修复：追加可选 `source?: {type: "chat"|"kb"|"study"|"manual"; id?: string; sessionId?: string}`，旧卡缺省 `manual`。

### 应该修（能力缺口 / 维护性）

**7. 调度不是 FSRS，且没有可替换接口**
- 现状：ease-only SM-2 变体，没有 stability/difficulty/retrievability；字段无法表达遗忘曲线。
- 证据：`src/lib/srs.ts:148-183`。
- 影响：无法满足「Again/Hard/Good/Easy 正确更新难度/稳定性/遗忘状态」；未来换算法要改所有调用方。
- 最小修复：保留 `schedule(card, grade, now)` 签名，新增可选 `stability/difficulty/state/lastReview`；内部换成 FSRS-lite（3 个参数 + 目标 retention），旧卡无字段时按 ease 初始化；导出 `type Scheduler` 并允许 `setScheduler`（测试与未来替换用）。不要引入 `ts-fsrs` 依赖，除非决定用完整 FSRS。

**8. 去重范围过窄**
- 现象：只在同一 `nodeId` 内按题干小写精确去重；跨知识点、跨科目、语义重复都会写入。
- 证据：`src/lib/srs.ts:85-123`。
- 影响：重复制卡膨胀；用户明确要求「检查已有卡片重复」。
- 最小修复：`addCards` 增加全局候选比对（同科目 + 题干归一化，去空白/标点），命中则返回跳过原因；语义去重不做（需要 embedding，收益/成本不成立）。

**9. 没有 Deck，卡片只能挂科目/知识点**
- 证据：`src/lib/srs.ts:9-25`（无 deckId）；全仓无 Deck 概念。
- 影响：无法支持「当前对话临时卡组」「考试冲刺组」等用户要求的牌组能力；`subjectId` 既当科目又当牌组，职责混杂。
- 最小修复：`deckId` 可选，默认 `subjectId`；复习查询支持 `deckId`；不新增独立存储，牌组即 subject 的视图。

**10. 复习只有对话内组件，没有独立复习页**
- 证据：`src/components/StudyWorkspace.tsx:121-149`（只有统计 + 去对话复习）；`StudyChatCard.tsx:61-131`。
- 影响：用户要求的 Anki Review 页面（今日到期、队列、暂停/恢复）不存在；刷新后只能回对话。
- 最小修复：复用 `MiniReview` 的逻辑抽成 `ReviewSession` 组件，在 AgentPanel 增加「复习」tab（桌面侧栏 + 移动全屏），数据仍来自 `dueCards`，不新建状态层。

**11. 知识库检索是整条字符串匹配，无分块/来源**
- 证据：`src/lib/agent/plugins/kbPlugin.ts:44-60`（`includes`）、`L56-60`（只返回 title/content）。
- 影响：长文档命中率低；Agent 无法引用到具体段落。
- 最小修复：按 Markdown 标题切块（内存中切，不改存储），返回 `{entryId, heading, snippet}`；打分用标题命中 + 词频；不做 embeddings（本地优先 + 成本，明确标注 `shortcut:`）。

**12. 35 个工具每轮全量下发，fast 模式仍带联网工具 schema**
- 证据：`plugins/index.ts:121-124`；`piRunner.ts:229-242`；拦截发生在执行期 `guardTool`。
- 影响：每次请求多付 schema token，模型被不存在的可用性误导，增加无效调用。
- 最小修复：`createAgentTools(ctx)` 里按可用性过滤（`plugin.web && (!ctx.webEnabled || ctx.mode==="fast")` → 不下发）；保留执行期守卫兜底。

**13. 破坏性工具名清单有过期项**
- 证据：`piRunner.ts:122-124` 列了 `anki_add/anki_grade/anki_reset`，实际注册的是 `anki_add_cards/anki_due`。
- 影响：未来把 `anki_*` 真正加回来时权限判断会漏；当前是死配置。
- 最小修复：删掉 3 个名字，补 `plugin_forge_*` 已存在项；加一条单测断言「WRITE_TOOLS 中每个名字都存在于注册表」。

**14. Agent tab 状态双份持久化**
- 证据：`AIChat.tsx:1530-1591`（`AGENT_STATE_KEY` 含 tab）与 `AgentPanel.tsx:108-129`（`kimo_ai_agent_tab_*`）。
- 影响：刷新/切换页面时两处恢复优先级不同，可能回到旧 tab 或闪烁。
- 最小修复：保留 `AgentPanel` 的 key 作为唯一来源，`AGENT_STATE_KEY` 只存 `open/url/edit`；初始化时不再读 tab。

**15. Live2D 没有业务事件总线**
- 证据：`plugins/live2dPlugin.ts:18-53`（只有指令解析）；`live2dCore.setEmotion` 由点击/指令触发。
- 影响：思考中/调用工具/生成中/复习/答对/答错/任务失败无法驱动角色，用户要求的“真实业务事件”缺失。
- 最小修复：新增 25 行 `live2dBus.ts`（`emit/subscribe`）；在 AIChat 的发送开始、tool_start、token、tool_end、error、abort，以及 MiniReview 的四档评分处 emit；`Live2DStage` 订阅后映射到现有 `setEmotion`。不改模型协议。

**16. 全量 localStorage + 线性扫描**
- 证据：`srs.ts:27-54` 全量读写；`StudyWorkspace.tsx:121-149` 每个科目调用 `dueCards` 再全表过滤。
- 影响：卡片上千后设置页/学习页卡顿；写入体积线性增长。
- 最小修复：`srsStats` 一次遍历返回按科目 map；学习页复用；暂不迁移 IndexedDB（先解决配额提示，迁移需独立评估）。

### 顺手（低成本）

**17. `MiniReview` 的 `useState(cards)` 是快照**：外部新增卡片后旧卡片组件不刷新（`StudyChatCard.tsx:63`）。切回会话时重挂载即可，无需额外状态。
**18. `gradeCard` 找不到卡时静默推进**（`StudyChatCard.tsx:79`）：补一句提示。
**19. 旧 `[TAG:]` 通道保留但无标记**：只在 `toolsUnsupported` 时回退，属于兼容路径；在 `piTools.ts:12` 注释已说明，建议 README 标注“新增能力只走工具通道”。

---

## 4. Anki 生命周期：现状 vs 目标

| 步骤 | 现状 | 缺口 |
|---|---|---|
| 知识来源 | 学习节点课件、对话工具调用 | 无 KB 文档 / 指定消息 / 手动录入入口 |
| AI 提取知识点 | `study_practice` / `anki_add_cards` 生成问答 | 无“值得记忆”筛选、无卡型选择 |
| 生成草稿 | 无；直接 `addCards` | 缺草稿、编辑、确认、丢弃 |
| 内容校验 | 非空 + 长度 + 同节点题干去重 | 无答案缺失/问答不匹配/跨节点重复检查 |
| 保存 / 加牌组 | 写入 `kimo_study_cards_v1`，挂 node | 无 deck、无 source、无导入导出 |
| 等待复习 | `dueCards` 全表筛选 | 无独立队列页、无暂停/恢复 |
| 回答 / 记录 | `gradeCard` 更新卡片 | **无 ReviewLog**，连点可重复调度 |
| 更新计划 | ease × interval（SM-2 变体） | 非 FSRS；无 stability/difficulty/retrievability |
| 下次到期 | 本地时间戳 | 无时区/跨设备一致性说明（本地优先可接受） |

**数据模型建议（最小、向后兼容）**

```
StudyCard（扩展，全部可选）
  id, subjectId, nodeId, front, back, due, interval, ease, reps, lapses,
  createdAt, updatedAt,
  deckId?: string            // 默认 = subjectId
  source?: { type: "chat"|"kb"|"study"|"manual"; id?: string; sessionId?: string }
  stability?: number         // FSRS-lite
  difficulty?: number
  state?: "new"|"learning"|"review"|"relearning"
  lastReview?: number

ReviewLog（新增 key: kimo_srs_reviews_v1，追加写）
  id, cardId, at, grade,
  prevDue, nextDue, prevInterval, nextInterval,
  prevEase, nextEase, elapsedMs?
```

- 不做 Note/Card 分离的“大迁移”：当前一张卡就是最小记忆单元；强行拆 Note 需要双表 + 历史迁移，收益不成立。若未来要“一知识点多卡”，`nodeId` 已经是 Note 的近似物，`deckId` 补上即可。**这是与用户建议的差异，理由：YAGNI + 不破坏历史数据。**
- 迁移：读时 `normalizeCard` 补默认值（不改写旧数据）；首次评分时才写新字段。回滚：旧代码忽略新字段与 ReviewLog key，不影响使用。
- 调度器接口：`type Scheduler = (card, grade, now) => ScheduleResult`；`gradeCard` 通过模块变量调用，默认 `fsrsLite`。旧卡无 `stability` 时用 ease/interval 反推初始值。

---

## 5. 目标架构（只加必要的东西）

保留 `piRunner` 作为唯一 Orchestrator，职责映射：

| 用户建议的职责 | 现有实现 | 处理 |
|---|---|---|
| Orchestrator | `runAgentTurn`（`piRunner.ts`） | 保留 |
| Context Manager | `contextMode.fitMessages` + `assembleSystem` | 保留 |
| Tool Registry | `plugins/index.ts` | 保留，修过滤与权限 |
| Tool Executor | pi-agent-core + `beforeToolCall` | 保留 |
| Memory Manager | 会话消息 / artifacts | 不新增；长期记忆尚无真实需求 |
| Knowledge Retriever | `kbPlugin` | 加块级检索与来源 id |
| Task Manager | 消息内 pending 卡 + 轮次预算 | 保留；不引入任务表 |
| Response Composer | 模型最终正文 | 保留 |

新增模块仅 3 个，均有明确触发问题：
1. `src/lib/live2dBus.ts`（25 行）：业务事件 → Live2D。
2. `src/lib/srs.ts` 内扩展 `ReviewLog` + `Scheduler`（不新建目录）。
3. `src/components/ReviewSession.tsx`（从 `MiniReview` 抽出，供对话卡与独立复习页复用）。

不新增：Redux/Zustand、Agent 服务类、IndexedDB 迁移、embedding 依赖、FSRS 第三方库、MCP 改造。

---

## 6. 分期实施（最小批次，每批可独立验证）

**Phase 2A — Agent 执行层卫生（低风险）**
- 工具按可用性过滤（联网/Fast 不下发）。
- 破坏性工具 `confirm:true` 校验 + 单测。
- 清理 `WRITE_TOOLS` 过期项 + “注册表覆盖”单测。
- 预期改动：`plugins/index.ts`、`piRunner.ts`、3 个插件、1 个测试文件。

**Phase 3A — Anki 数据地基**
- `StudyCard` 可选字段 + `ReviewLog` 追加 + `gradeCard` 写日志。
- FSRS-lite `schedule` + `Scheduler` 接口 + 旧卡初始化。
- 原子写（修订号 + 合并）与单测（连点评分、日志、迁移、跨标签页覆盖）。
- 预期改动：`srs.ts`、`ankiPlugin.ts`、`StudyChatCard.tsx`（busy 锁）、2 个测试文件。

**Phase 3B — 制卡与复习体验**
- 草稿确认/编辑/丢弃；单卡编辑/删除；全局去重提示。
- 抽出 `ReviewSession`，AgentPanel 增加复习 tab（今日到期/队列/暂停）。
- 导入导出（JSON，保持 `kimo_study_cards_v1` 兼容）。
- 上下文隔离：草稿随消息，不写全局；确认后进入牌组。

**Phase 4 — 功能协作**
- Live2D 事件总线接入（思考/工具/生成/复习/对错/失败）。
- KB 块级检索 + 来源 id；Learning/Anki 共用卡片统计的单次遍历。
- 对话卡片绑定 source；跨会话引用只读。

**Phase 5 — 页面逻辑**
- Agent tab 单一持久化来源；切换页面不重挂双实例。
- 删除/编辑后的列表刷新；错误提示；移动端/桌面端一致。

**Phase 6 — 验证**
- `npm run check`（lint + build + test）、新增用例覆盖上述分支。
- 复跑审计，确认无重复实现/功能回退。

---

## 7. 验收标准对照

| 验收项 | 现状 | 计划 |
|---|---|---|
| 按复杂度选执行路径 | 有 fast/auto/deep 预算；普通聊天仍走工具循环 | 工具按用可用性过滤；纯聊天可跳过工具（后续可选） |
| 工具统一注册/调用 | 已具备（35 工具） | 修过滤、权限、死配置 |
| 多步骤任务执行/恢复 | pi 循环 + 预算收尾；无跨轮任务表 | 保持；不新增任务系统 |
| KB 按需检索 | `kb_search` 关键词 | 块级 + 来源 id |
| KB/Learning/Anki 职责 | 基本清晰，卡片挂 node | 补 deck/source，避免混表 |
| Anki 全流程 | 缺草稿/确认/编辑/日志 | Phase 3A/3B |
| 四档更新计划 | 有，但连点可重复 | busy 锁 + 日志 + FSRS-lite |
| 对话上下文隔离 | pending 过滤已做；草稿不存在 | 草稿随消息，确认后入牌组 |
| Live2D 响应业务事件 | 仅指令/点击 | `live2dBus` 接入 6 类事件 |
| PC/移动功能 | 面板双挂载、tab 双写 | Phase 5 收敛 |
| 历史数据保留 | 全部 localStorage | 只加可选字段与只读日志，不改旧 key 结构 |
| 核心逻辑测试 | 1041 用例，缺上述分支 | 每批带测试 |

---

## 8. 未检查 / 风险

- MCP 的远端执行细节未逐行验证（`mcp_servers/mcp_refresh` 只看了注册与守卫）。
- Notion 双向同步的冲突处理未验证；本次改动不触碰。
- 未在真实手机浏览器与 Live2D 模型上跑性能；懒加载后的面板切换只做了构建验证。
- FSRS-lite 是自实现的小模型，不是完整 FSRS；若需要与 Anki 生态一致的排程，应改用 `ts-fsrs`（会增加依赖与迁移成本）。
- 不拆 Note/Card 是与用户建议的主动偏离：理由是当前无“一知识点多卡”的真实需求，拆分会让历史数据迁移和 UI 复杂度翻倍。若你要求必须拆，请在 Phase 3A 前确认。

---

## 9. 实施状态（滚动更新）

**Phase 2A（commit `83daeba`）**
- `createAgentTools` 按联网/Fast 可用性过滤工具；`guardTool` 仍在执行期兜底。
- 删除类工具（`kb_delete` / `delete_artifact` / `todo_remove` / `todo_clear` / `plugin_forge_delete`）必须带 `confirm:true`。
- 清理 `WRITE_TOOLS` 过期项，并加“清单名字必须存在于注册表”测试。

**Phase 3A**
- 数据模型：`StudyCard` 新增可选 `deckId / source / stability / difficulty / state / lastReview`；旧卡读取时由 `normalizeCard` 补默认值，**不重写旧数据**。
- 复习日志：新增只追加 key `kimo_srs_reviews_v1`，`gradeCard` 每次评分写一条（前后 due/interval/ease/stability 与评分、状态）；`reviewLogs(cardId?)` 可查。
- 调度：FSRS-5 简化实现（默认 W、目标保留率 0.9），无 fuzz / 无多步 learning steps / Again 固定 10 分钟；通过 `Scheduler` 接口与 `setScheduler` 可替换，旧卡用 `interval` 近似初始 stability。
- 并发：`mutateCards` 写前比对 `kimo_study_cards_rev`，冲突则重读重算（最多 3 次）；冲突仍存时 `gradeCard` 返回 `undefined`，卡片 UI 明确提示而不是静默推进。
- UI：`MiniReview` 用 ref 防连点；评分失败显示错误文案。
- 来源追踪：`anki_add_cards` / `study_practice` 写入 `source = {type:"chat", sessionId}`。
- 测试：795 用例（新增旧卡迁移、日志、并发重试、调度器替换）；构建/lint 通过。

**Phase 3B（commit `18f50d5` / `ca5755e` / `1fc7e70` / `2fcbde7` / `ab2eb86`）**
- 制卡改为草稿：`anki_add_cards` 不写库，返回 `kind:"draft"`；对话卡可改题面/答案、单张移除、保存或丢弃；保存时才写 `source.sessionId`。草稿随消息存放，天然按会话隔离，刷新后按库内题干判断“已保存”。
- 题干归一化 `frontKey`（忽略空白/标点/大小写）统一用于去重、草稿比对与 `anki_add_cards` 预检；`addCards` 去重范围从同知识点扩到同科目。
- 卡片管理：`updateCard`（保留复习进度、重复题面拒改）、`removeCard`、`exportCards`、`parseCardsImport`；学习库知识点内可逐张改/删，科目级导出 JSON，知识点内导入（兼容 `[{front,back}]` 与 `[{question,answer}]`）。
- 复习页：抽出 `ReviewSession`（对话卡片与独立页共用），学习库新增「数据 / 复习」切换，按牌组列出今日到期；队列是进入时快照，评分即时落库，退出重进从剩余到期卡继续。
- Live2D：新增 `avatarEvents` 轻量总线，复习开始/四档评分/完成广播事件；AIChat 订阅映射为思考/开心/失落/平静；工具调用开始进入思考态，请求失败先给失落反馈。
- Agent 能力：新增 `anki_stats`（总数/到期/新卡/长期卡、近 7 天四档分布与留存率、最容易忘的卡片），支撑「哪里薄弱、为什么总忘」类问题。
- 测试：69 个文件 / 1041 用例全绿；lint 0 error（53 warning 与基线一致）；构建通过。

**尚未实施**
- KB 块级检索与来源定位（当前仍是整条 `includes`）。
- `srsStats` 单次遍历 + 学习页复用（卡片上千后的渲染开销）。
- Agent tab 单一持久化（AIChat 与 AgentPanel 双写；两处同步写入，暂未观察到实际错乱）。
- Deck 目前是「科目」的视图（`deckId` 默认等于 `subjectId`），未做独立牌组管理 UI。
- Note/Card 未拆分（见上方偏离说明）。

**迁移与回滚**
- 迁移：只在读时补默认值，首次评分/修改时才写新字段；`kimo_study_cards_v1` 结构不变，旧版本可直接读取。
- 回滚：旧代码忽略新增字段与 `kimo_srs_reviews_v1`，卡片仍按 `interval/ease` 工作；不会出现“打开即报错”的版本锁定。

