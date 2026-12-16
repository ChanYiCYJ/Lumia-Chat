# Agent 无档位自适应编排设计

> 版本：**v2（无档位自适应编排）** ｜ 状态：设计稿，未落地，不改业务代码
> **v1「三档重定义」已废弃**，原因：
> 1. 档位本质是把「资源决策」外包给用户，而用户既不知道本轮要查几个网页，也不愿意为一句寒暄做模式选择；
> 2. 三档 + 正交 `outputForm` 仍是二维选择，UI 与心智成本高，且 `deep` 的「文章生成」仍与资源绑死；
> 3. 真实信号（是否联网、是否检索知识、上下文多大）在**请求前和运行中**都可得，编排层比用户更有条件判断；
> 4. 取消档位后，预算从「用户承诺」变成「编排层承诺 + 全局安全上限」，反而更容易防止跑飞。
>
> 替代方案：**编排层按信号推断内部深度 D0–D3，用户不选档；预算分「硬上限」与「软分级」，可运行中升级/降级；收尾自适应并记录原因。**
> 相关既有文档：[agent-design.md](./agent-design.md)、[agent-architecture-audit.md](./agent-architecture-audit.md)。

---

## 0. 结论先行

1. **删除用户可见档位**（fast/auto/deep 单选），聊天输入区只保留「Live2D / 知识库选择」；**不设任何联网开关**。
2. 新增编排层 `src/lib/agent/orchestrator/`：`classify`（输入分类）→ `plan`（初始深度）→ `review`（每轮复核）→ `finalize`（收尾）。
3. 内部深度 **D0 直答 / D1 轻工具 / D2 取证 / D3 交付**，只在日志与状态栏以中性文案出现（「自动 · 已检索 2 次」），不提供选择。
4. 预算是**两层**：`RunLimits`（全局硬上限，防跑飞）+ `DepthBudget`（按深度分级软预算，可升级/降级）。
5. 升级条件收敛为 5 个信号：空结果、工具连续失败、模型自述不确定、上下文被裁、用户追问；一次运行最多升级 2 次，带冷却。
6. 收尾分 L1 收敛 / L2 总结 / L3 结构化兜底 / L4 硬停，`finalizeReason` 全量记录，用户只看到一句话提示。
7. `outputForm` **默认交给编排层判断**，保留「长文三态（自动/总是/从不）」与对话内显式动词覆盖，不在主界面加选项。
8. 插件不再读档位字符串（4 处硬编码），改读 `ToolPolicy` 能力位；`piRunner` 删除 `BUDGET` 与 `WRITE_TOOLS` 常量。
9. 落地节奏：**先 shadow（只判定不改变行为）→ 再接管预算 → 最后删 UI**，避免一次性改动风险。
10. 全程可观测：每次运行输出 `DecisionTrace`（判定依据、深度迁移、收尾原因、轮次、工具次数、token）。

---

## 1. 现状与「档位假设」的残留

| 事实 | 位置 |
| --- | --- |
| 三档只有两个数：`fast 5/8`、`auto 10/20`、`deep 16/36` | [piRunner.ts#L28-L32](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L28-L32) |
| 档位从 `toolContext.mode` 取，缺省 `auto` | [piRunner.ts#L153-L155](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L153-L155) |
| 收尾只有布尔 `finalizing`，三档同一句提示词 | [piRunner.ts#L156-L157](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L156-L157)、[L205-L220](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L205-L220) |
| 上下文三档共用 60k 字符 | [piRunner.ts#L145](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L145)、[L198-L200](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L198-L200) |
| 写工具靠 `WRITE_TOOLS` 硬编码集合 | [piRunner.ts#L113-L130](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L113-L130) |
| 档位派生自两个设置：`netMode` + `searchSpeed` | [AIChat.tsx#L2190-L2191](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2190-L2191)、[chatSettings.ts#L70-L112](file:///workspace/LumiaChat-qfsvm8gx/src/lib/chatSettings.ts#L70-L112) |
| `netMode==="search"` 同时决定浏览面板与「deep」语义 | [AIChat.tsx#L2169](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2169) |
| 联网工具按档位不下发 | [plugins/index.ts#L123-L129](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L123-L129) |
| 插件内 4 处硬编码档位字符串 | [plugins/index.ts#L146](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L146)、[shared.ts#L52](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/shared.ts#L52)、[webPlugin.ts#L180-L181](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/webPlugin.ts#L180-L181)、[forgePlugin.ts#L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/forgePlugin.ts#L33) |
| 已有的「本地判定器」可复用：`isInfoQuery`、`isSiteDocQuery`、`isNotionQuery`、`isPersonalKnowledgeQuery`、`isKnowledgeFusionQuery`、`detectKbSaveIntent`、`selectRelevantMemory` | [AIChat.tsx#L3427-L3435](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3427-L3435)、[siteDoc.ts#L50](file:///workspace/LumiaChat-qfsvm8gx/src/lib/siteDoc.ts#L50)、[L94](file:///workspace/LumiaChat-qfsvm8gx/src/lib/siteDoc.ts#L94)、[notion.ts#L329](file:///workspace/LumiaChat-qfsvm8gx/src/lib/notion.ts#L329)、[L346](file:///workspace/LumiaChat-qfsvm8gx/src/lib/notion.ts#L346)、[kb.ts#L137](file:///workspace/LumiaChat-qfsvm8gx/src/lib/kb.ts#L137)、[memory.ts#L177-L200](file:///workspace/LumiaChat-qfsvm8gx/src/lib/context/memory.ts#L177-L200) |
| 已有轻量模型路由（`fast` 角色）可做异步分类/关键词提炼 | [modelRouter.ts#L45-L88](file:///workspace/LumiaChat-qfsvm8gx/src/lib/modelRouter.ts#L45-L88)、[AIChat.tsx#L3465-L3469](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3465-L3469) |
| 已有运行 checkpoint（工具名 + 成败 + 耗时）可承载决策摘要 | [checkpoint.ts#L11-L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/checkpoint.ts#L11-L33)、[AIChat.tsx#L3704-L3711](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3704-L3711) |
| 已有字符→token 估算 `estimateTokens`，但未参与预算 | [contextMode.ts#L21-L30](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L21-L30) |

**结论**：代码里已有一半的「判定零件」（意图正则、相关度打分、模型角色路由），缺的是**统一的判定出口**与**分级预算**；档位只是把这些零件的结果硬编码成 3 个用户选项。

---

## 2. 设计原则

1. **用户只表达意图，不表达资源**：输入框里不应出现「花多少钱」的选择。
2. **判定必须可解释**：每条决策都带 `signals`（命中了哪些信号）与 `reason`，可回放。
3. **先保守后加深**：默认从 D0/D1 起步，只有拿到「信息不足」证据才升级，避免默认烧钱。
4. **硬上限与软预算分离**：软预算可升可降，硬上限永不被任何规则突破。
5. **判定不阻塞首字**：输入分类纯本地同步完成（≤50ms），可选的模型 refine 异步进行，结果只影响后续轮次。
6. **降级不等于回退已发生的事**：只影响「后续还允不允许加深/继续调工具」。
7. **联网是策略，不是开关**：不提供任何手动「联网：允许/禁止」；是否联网由 `TurnPolicy` 依据输入信号与运行中信号决定，并在 `DecisionTrace.web` 记录 `needed + reason + signals`（见 §4.5）。

---

## 3. 编排层架构

```
AIChat.send(userText, ctx)
   │
   ├─ Orchestrator.classify(inputSignals)        ← 纯本地正则/打分（复用现有判定器）
   │      → TaskProfile { intent, webNeed, needsKb, needsCards, size }
   ├─ Orchestrator.plan(profile, limits)         ← 初始 Depth + TurnPolicy + 上下文/知识预算
   │      → RunPlan { depth: D0..D3, outputForm, turnPolicy, contextPolicy, knowledgePolicy }
   │         turnPolicy = { web: WebDecision, tools, permission }
   │         WebDecision = { needed: boolean; reason: WebReason; signals: string[] }
   │
   └─ runAgentTurn(plan, hooks)
          ├─ transformContext ── trim(messages, contextPolicy.maxRequestChars)
          ├─ prepareRequest   ── toolsFor(plan.turnPolicy, depth)
          ├─ beforeToolCall   ── perTurnCalls 上限 / permission / guard
          ├─ message_end      ── usage 累计（piRunner.ts:291-313 现状）
          ├─ finishTurn       ── 计数 + Orchestrator.review(state) → 升级/收敛/收尾
          ├─ prepareNextTurn  ── 注入收尾或升级提示（替代现状 205-220）
          └─ 结束 → RunReport + DecisionTrace
```

与 pi 钩子的映射（保留现状钩子，不新增钩子）：

| 钩子 | 现状用途 | 新用途 |
| --- | --- | --- |
| `transformContext` | [piRunner.ts#L198-L200](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L198-L200) 固定 60k | 读 `contextPolicy`，预算驱动裁剪 |
| `prepareRequest` | [L226-L239](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L226-L239) 收尾清空工具 | 每轮按 `depth` 生成工具集 |
| `prepareNextTurn` | [L205-L220](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L205-L220) 注入收尾 | 升级提示 / 收尾阶梯 |
| `beforeToolCall` | [L240-L260](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L240-L260) 计数 + 守卫 | 单轮上限 + 重复调用拦截 + 权限 |
| `finishTurn` | [L261-L265](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L261-L265) 轮次计数 | 计数 + `review()` |
| `subscribe` | [L281-L333](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L281-L333) 流式/工具/usage | 采集运行中信号（工具结果、usage） |

---

## 4. 判定信号

### 4.1 输入侧（请求前，同步、低成本）

| 信号 | 来源 | 用途 | 初值/阈值 |
| --- | --- | --- | --- |
| 消息长度 | `userText.length` | 短消息倾向 D0 | `<15` 且无问句 → D0 |
| 检索意图 | 复用 `isInfoQuery` 正则（[AIChat.tsx#L3427-L3435](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3427-L3435)） | 作为 `webNeed` 输入信号（是否值得联网） | 命中 → `web.needed` 候选 + D1 起步 |
| URL | `urlMatch`（[L3414-L3424](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3414-L3424)） | 抓页后直接回答，免检索 | 命中 → D1 + 预抓取 |
| 站点操作 | `isSiteDocQuery`（[siteDoc.ts#L50](file:///workspace/LumiaChat-qfsvm8gx/src/lib/siteDoc.ts#L50)） | 注入站内文档，不联网 | 命中 → D1 |
| Notion / 个人知识 | `isNotionQuery` / `isPersonalKnowledgeQuery`（[notion.ts#L329](file:///workspace/LumiaChat-qfsvm8gx/src/lib/notion.ts#L329)、[L346](file:///workspace/LumiaChat-qfsvm8gx/src/lib/notion.ts#L346)） | 打开 notion 知识源 | 命中 → D2（需多源） |
| 知识融合 | `isKnowledgeFusionQuery`（[siteDoc.ts#L94](file:///workspace/LumiaChat-qfsvm8gx/src/lib/siteDoc.ts#L94)） | 多源合并 | 命中 → D2 |
| 保存知识 | `detectKbSaveIntent`（[kb.ts#L137](file:///workspace/LumiaChat-qfsvm8gx/src/lib/kb.ts#L137)） | 强制暴露 kb_save | 命中 → D1 |
| 学习/复习/出题 | 新增 `studyIntent`（现有仅工具名判定 [studyChat.ts#L55](file:///workspace/LumiaChat-qfsvm8gx/src/lib/studyChat.ts#L55)） | 暴露学习/Anki 工具，输出 `cards` | 「复习/背诵/出题/课件」命中 |
| 长文/文章意图 | 新增 `articleIntent`（「写一篇/生成文章/整理成文档/报告/攻略/评测」） | 输出 `document` | 命中 → D3 |
| 附件 / 选中知识条目 | `kbAttachments`（[AIChat.tsx#L3507-L3512](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3507-L3512)） | 提升 `knowledgeChars`，避免再检索 | 有附件 → D1、知识预算 ×1.5 |
| 上一轮选项 / 追问 | `selectedChoice` / pendingChoice（[L3296-L3305](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3296-L3305)） | 「继续/再查/还有吗」→ 升级一级 | 连续同主题第 2 轮 |
| 代码块 / 长粘贴 | 正则 ``` 或 `length>200` | 降低检索权重 | 命中 → 不允许 D3 |

### 4.2 运行中（每轮评估）

| 信号 | 来源 | 用途 | 阈值 |
| --- | --- | --- | --- |
| 工具失败 | `onToolEnd.isError`（[piRunner.ts#L321-L329](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L321-L329)） | 连续失败 → 升级换手段 | 同类连续 2 次 |
| 空结果 | 工具返回 0 条（web_search / kb_search） | 升级或换源 | 1 次即升级（D0/D1→D2） |
| 重复调用 | `(toolName, argsHash)` 相同 | 阻止空转 | 第 3 次 block |
| 模型自述不确定 | 正文正则（不确定/无法确认/没找到/缺少/无法核实） | 升级；已 D2 则 L3 兜底 | 命中 1 次 |
| 上下文压力 | `trim.dropped > 0`（[contextMode.ts#L86-L93](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L86-L93)） | 同深度内扩上下文一次 | 连续 2 轮命中 |
| token 速率 | `usage` 累计（[piRunner.ts#L291-L313](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L291-L313)） | 冻结升级/提前收尾 | 超过软预算 1.5 倍 |
| 无工具轮 | `turnCallCount === 0` 且正文非空 | 收敛信号 | 连续 2 轮 |
| 无新信息 | 工具结果新增 <200 字符且无新工具名 | 强制收尾 | 连续 2 轮 |
| 工具通道不可用 | `toolsUnsupported`（[piRunner.ts#L165](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L165)、[L372-L374](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L372-L374)） | 直接收敛为纯文本 | 立即 |
| 输出截断 | `rawStopReason === "length"`（[piLlm.ts#L578-L585](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piLlm.ts#L578-L585)） | 长文形态下分段续写 | 1 次 |

### 4.3 输出形态

| 信号 | 判为 |
| --- | --- |
| 「复习/出题/课件/背诵」 | `cards`（学习卡片） |
| 「写一篇/生成文章/报告/攻略/评测」或 `articleIntent` 且任务量足够 | `document`（产物） |
| 寒暄、短问答、代码片段解释 | `chat` |
| 其余 | `answer`（带来源的对话回答） |
| 模型主动调用 `write_artifact` | 升级为 `document`（以行为为准，覆盖前置判定） |

### 4.4 负信号（抑制加深）

- 用户明确说「简短/一句话/别搜索」；消息极短（<8 字）且非问句。
- 本地可答：站内文档命中、附件已含答案、命中记忆条目（`selectRelevantMemory` 分数 ≥ 2）。
- 不联网更划算：`TurnPolicy.web.needed = false`（本地可答 / 附件已足够 / 用户要求别搜，见 §4.5）或 MCP 未配置。
- 已在该主题上失败过：同一会话内同名工具连续失败记录（checkpoint 可读，[checkpoint.ts#L43-L55](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/checkpoint.ts#L43-L55)）。

### 4.5 联网决策（WebDecision，无手动开关）

联网与否是 `TurnPolicy.web` 的**策略输出**，不是用户选项；每条运行都记录「为什么联网 / 为什么不联网」。

```ts
// TurnPolicy（每轮可由 review 改写）
interface TurnPolicy {
  web: WebDecision;        // 联网决策（本表）
  tools: ToolCapability[]; // 本轮允许暴露的能力（kb/mcp/study/artifacts…）
  permission: "read" | "write" | "auto";
}
```

| 决策 | 触发信号 | `reason` |
| --- | --- | --- |
| `needed = true` | 检索意图 + 时效/事实类词汇；URL 抓取失败或正文过短；知识/Notion 未命中；上一轮检索空结果；模型自述不确定 | `infoNeed` / `urlFallback` / `emptyResult` / `uncertain` |
| `needed = false` | 站点文档命中；附件/选中知识已含答案；记忆条目高分命中；寒暄或代码解释；用户明确说「别搜/不用查」；D3 且资料已足够 | `siteDoc` / `localAnswerable` / `noNeed` / `userOptOut` / `enoughMaterial` |
| `needed = false`（不可用） | 搜索 Key / 代理未配置；上一轮同名检索连续失败 | `unavailable` / `toolUnavailable` |
| 冻结 | 成本速率超软预算 1.5 倍 | `budgetFrozen` |

- `WebReason` 枚举：`infoNeed` / `urlFallback` / `emptyResult` / `uncertain` / `siteDoc` / `localAnswerable` / `noNeed` / `userOptOut` / `enoughMaterial` / `unavailable` / `toolUnavailable` / `budgetFrozen`。
- 每轮 `review` 可改写 `turnPolicy.web`（例如首轮不联网、空结果后转为联网），改写链记入 `DecisionTrace.web.transitions`。
- 「用户说别搜索」按**意图信号**（`userOptOut`）处理，不是开关；用户无法在设置里预先禁用联网。
- 不提供任何联网 UI 开关；`DecisionTrace.web` 是唯一解释入口（状态栏只在真正发生检索时显示「检索 N 次」）。

---

## 5. 内部深度 D0–D3 与判定

### 5.1 深度定义（不暴露给用户）

| 深度 | 名称（内部） | 典型输入 | 行为 |
| --- | --- | --- | --- |
| D0 | 直答 | 寒暄、常识、改写、解释代码 | 无工具（或仅 Live2D），一次往返 |
| D1 | 轻工具 | 单次检索、保存笔记、待办、查时间 | 工具 ≤8 次；是否联网由 `TurnPolicy.web` 决定（通常 ≤1 次） |
| D2 | 取证 | 对比、调研、跨知识库/Notion/网页 | 多步检索 + 知识召回，允许 2 次升级 |
| D3 | 交付 | 「写一份报告/攻略/文章」 | D2 + 产物落盘 + 分段续写 |

### 5.2 打分（纯本地，可单测）

```ts
// 设计稿：src/lib/agent/orchestrator/classify.ts
export function scoreDepth(s: InputSignals): { depth: Depth; scores: Record<Depth, number>; signals: string[] } {
  const score = { D0: 0, D1: 0, D2: 0, D3: 0 };
  const hit: string[] = [];
  if (s.len < 15 && !s.isQuestion) { score.D0 += 3; hit.push("short"); }
  if (s.infoQuery) { score.D1 += 2; score.D2 += 1; hit.push("infoQuery"); }
  if (s.hasUrl) { score.D1 += 3; hit.push("url"); }
  if (s.siteDoc) { score.D1 += 2; hit.push("siteDoc"); }
  if (s.kbIntent || s.attachments > 0) { score.D1 += 2; score.D2 += 1; hit.push("kb"); }
  if (s.notion || s.fusion) { score.D2 += 3; hit.push("multiSource"); }
  if (s.studyIntent) { score.D1 += 2; score.D3 += 1; hit.push("study"); }
  if (s.articleIntent) { score.D3 += 4; hit.push("article"); }
  if (s.followUp) { score.D1 += 1; score.D2 += 1; hit.push("followUp"); }
  if (s.negative.length) hit.push(...s.negative.map((n) => `-${n}`));
  const depth = (Object.entries(score).sort((a, b) => b[1] - a[1])[0][0]) as Depth;
  return { depth, scores: score, signals: hit };
}
```

起步保守：默认取「最高分且 D2 与 D3 差值 ≤1 时取低者」；`negative` 命中时封顶 D1。

### 5.3 与旧三档的对照（仅用于回归与迁移，不再作为 API）

| 旧档位 | 新编排下的等价表现 |
| --- | --- |
| `fast` | D0 或 D1（旧档位不带联网 → 新策略多数判 `web.needed=false`）+ `outputForm=chat` |
| `auto` | D1/D2 + `outputForm=answer` |
| `deep` | D3 + `outputForm=document` |

---

## 6. 预算：硬上限 + 分级软预算

### 6.1 硬上限（任何规则都不可突破）

| 项 | 值 | 说明 |
| --- | --- | --- |
| `maxTurns` | 24 | 模型往返总上限 |
| `maxToolCalls` | 64 | 单次运行工具总次数 |
| `maxCallsPerTurn` | 6 | 防单轮爆发 |
| `maxRequestChars` | 96k | 单次请求 transcript 字符上限（≈48k tokens；模型窗口 128k，[piLlm.ts#L76](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piLlm.ts#L76)） |
| `maxRunTokens` | 2.4M | 累计 in+out 硬上限 |
| `maxUpgrades` | 2 | 单次运行深度升级次数 |
| `wallClockMs` | 300_000 | 前端可中止的兜底时长 |
| `maxSameCall` | 2 | 同名同参调用上限 |

### 6.2 分级软预算（`DepthBudget`）

| 深度 | turns | toolCalls | callsPerTurn | requestChars | knowledgeChars | softRunTokens |
| --- | --- | --- | --- | --- | --- | --- |
| D0 | 2 | 0 | 0 | 24k | 3k | 40k |
| D1 | 5 | 8 | 2 | 40k | 6k | 150k |
| D2 | 12 | 28 | 4 | 72k | 14k | 600k |
| D3 | 20 | 48 | 5 | 96k | 20k | 1.2M |

> 软预算可被「升级」抬高到目标深度的值，但永远小于 §6.1 的硬上限；D3 的 requestChars 已达硬上限。
> token 累计口径 ≈ 每轮请求上下文 token × 轮数，所以 D3 的 1.2M 对应「20 轮 × ~40k tokens + 余量」。初值需用真实 `usage` 采样校准（见 §14）。

### 6.3 升级规则

| 触发 | 条件 | 动作 | 冷却 |
| --- | --- | --- | --- |
| 空结果 | 检索类工具返回 0 条 | D0/D1 → D2（换源：kb ↔ web） | 同原因 1 次 |
| 工具失败 | 同类工具连续 2 次 `isError` 且原因非「未配置/权限」 | 升级一级 | 1 次 |
| 模型不确定 | 正文命中不确定正则且深度 <D2 | 升级一级 | 1 次 |
| 上下文被裁 | 连续 2 轮 `trim.dropped > 0` | 同深度内 `requestChars += 24k`（最多一次） | — |
| 用户追问 | 同主题第 2 轮且上轮结论不完整 | 升级一级 | 1 次 |
| 产物需求 | 模型调用 `write_artifact` 或 `articleIntent` | D2 → D3 | — |

约束：
- 一次运行最多升级 2 次；升级后**至少再跑 1 轮**才允许再次升级（抑制抖动）。
- 若升级原因是「工具不可用（未配置/无权限）」，**不升级**，直接进入 L2 收尾并如实告知。
- 升级只抬高预算，不改变已消耗的轮次/次数。

### 6.4 降级与收敛

| 触发 | 条件 | 动作 |
| --- | --- | --- |
| 已给出答案 | 连续 2 轮 `turnCallCount === 0` 且正文非空 | `converge`：冻结升级，允许结束 |
| 无新信息 | 连续 2 轮工具结果新增 <200 字符且无新工具名 | 强制 L2 收尾（`noNewInfo`） |
| 成本失控 | 累计 tokens > 软预算 ×1.5 | 冻结升级 + 提前 L2 |
| 通道不可用 | `toolsUnsupported` 或全部工具被 guard 拒 | 收敛为纯文本回答（现有回退语义 [piRunner.ts#L372-L374](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L372-L374)） |
| 无需联网 | `turnPolicy.web.needed = false` 且无本地工具需求 | 收敛到 D0（纯文本回答） |

### 6.5 每轮决策

```ts
// 设计稿：finishTurn 内调用，返回下一轮计划
export function review(state: RunState): Review {
  if (state.turns >= LIMITS.maxTurns || state.tokens >= LIMITS.maxRunTokens)
    return { kind: "finalize", ladder: "L4", reason: "hardLimit" };
  if (state.noNewInfoStreak >= 2)
    return { kind: "finalize", ladder: "L2", reason: "noNewInfo" };
  const up = state.upgradeCandidate; // 由 §6.3 信号算出
  if (up && state.upgrades < LIMITS.maxUpgrades && !state.frozen)
    return { kind: "upgrade", to: nextDepth(state.depth), reason: up };
  if (state.turnsNoTool >= 2 && state.hasAnswer)
    return { kind: "converge", reason: "answered" };
  return { kind: "continue" };
}
```

---

## 7. 收尾：自适应阶梯 + 原因 + 用户提示

### 7.1 阶梯

| 级 | 动作 | 触发 | 工具集 |
| --- | --- | --- | --- |
| L0 | 正常完成 | 模型自然结束 | 按深度 |
| L1 | 收敛 | 连续无工具轮 / 成本速率过高 | 撤掉 web、MCP 写，保留 kb 只读 |
| L2 | 总结 | 预算将尽 / 无新信息 | `[]`（D3 保留 `write_artifact` 一次） |
| L3 | 结构化兜底 | L2 后仍空正文或模型仍调工具 | 注入「结论 / 依据 / 缺口」格式要求 |
| L4 | 硬停 | 硬上限 / 用户中止 | `[]` |

### 7.2 收尾原因（`finalizeReason`）

`completed` / `budgetTurns` / `budgetCalls` / `budgetTokens` / `noNewInfo` / `toolUnavailable` / `repeatCall` / `toolsUnsupported` / `contextPressure` / `userAbort` / `hardLimit` / `error`

同时记录 `ladder`（L1–L4）与触发轮次、工具次数，用于回放（§9）。

### 7.3 用户可见提示（简短，不打断）

原则：**只在「非自然完成」时出现**，一句话、≤20 字，位置在状态栏右侧或回复末尾小字；不出现「预算/档位」等术语。

| 原因 | 文案 |
| --- | --- |
| `budgetCalls` / `budgetTurns` | `已尽量查完，先给你结论` |
| `budgetTokens` | `内容较多，先答到这里` |
| `noNewInfo` | `没有找到更多新信息` |
| `toolUnavailable` | `这个功能当前不可用，先按已有信息回答` |
| `repeatCall` | `同一个查询重复了，已停止` |
| `toolsUnsupported` | `当前模型不支持工具，已改为直接回答` |
| `contextPressure` | 不提示（开发者日志记录） |
| `userAbort` | `已停止` |
| `completed` | 不提示 |

状态栏示例（替换现 [PowerlineFooter.tsx#L55-L60](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L55-L60) 的档位文案）：`自动 · 检索 2 次 · 5/8 工具 · 已收尾`。

---

## 8. 输出形态：保留极简选项还是交给 AI

| 方案 | 做法 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A 全自动 | AI 通过工具决定是否落产物 | 零 UI 负担；行为以模型调用为准 | 误触发长文（贵、慢）；该写不写时用户困惑 | 作为默认行为 |
| B 显式三选 | 输入区保留「对话 / 长文 / 卡片」 | 可控 | 又回到「用户选档」，与本次方向冲突 | ❌ |
| C 混合（推荐） | 默认 A；`articleIntent` 命中则预置 `document`；设置页保留三态「长文：自动 / 总是 / 从不」；对话内显式动词可覆盖；面板「生成文章」按钮仍是硬入口 | 兼顾可控与省心；迁移旧 `deep` 只需把三态设为「总是」 | 多一个设置项 | ✅ 采纳 |

判定顺序（以最后一个命中为准）：显式动词 > 设置三态 > `articleIntent` 打分 > 模型是否调用 `write_artifact`。

`cards` 例外：学习卡片本身是工具产物（`anki_add_cards` 等，见 [ankiPlugin.ts#L44-L53](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/ankiPlugin.ts#L44-L53)），不需要独立开关，保留「工具可用即能出卡」。

---

## 9. 可观测性

### 9.1 报告结构

```ts
// 设计稿：扩展 RunAgentResult，不破坏现有字段
export interface DecisionTrace {
  classify: { intent: Intent; depth: Depth; scores: Record<string, number>; signals: string[] };
  depth: { initial: Depth; final: Depth; transitions: { turn: number; from: Depth; to: Depth; reason: string }[] };
  output: { form: "chat" | "answer" | "document" | "cards"; reason: string };
  web: {
    needed: boolean;
    reason: WebReason;
    signals: string[];
    transitions: { turn: number; needed: boolean; reason: WebReason }[];
  };
  budget: {
    turns: number; turnLimit: number; toolCalls: number; callLimit: number;
    softRunTokens: number; tokensUsed: number; upgrades: number; frozen: boolean;
  };
  finalize?: { ladder: "L1" | "L2" | "L3" | "L4"; reason: FinalizeReason; atTurn: number; atCalls: number };
  trim?: { dropped: number; beforeChars: number; afterChars: number; stage: 1 | 2 };
}

export interface RunReport {
  usage: TokenUsage;              // 沿用现有结构（piRunner.ts:34-41）
  trace: DecisionTrace;
}
```

### 9.2 展示与落盘

| 位置 | 内容 |
| --- | --- |
| 状态栏（[PowerlineFooter.tsx#L30-L97](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L30-L97)） | `自动 · 检索 N 次 · 轮次 x/y · 工具 a/b · 缓存 %`；收尾时追加原因短语 |
| 轮次日志（[turns.ts#L9-L20](file:///workspace/LumiaChat-qfsvm8gx/src/lib/context/turns.ts#L9-L20)） | `contextTrace` 写入 `depth/upgrades/finalizeReason/dropped/webDecision`（只存标签与计数） |
| checkpoint（[checkpoint.ts#L11-L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/checkpoint.ts#L11-L33)） | 现有步骤记录保持不变，新增 run 级 `depth` 摘要 |
| DEV 控制台 | `console.debug("[decide]", trace)`，与现有 `[context]` 并列（[AIChat.tsx#L3309-L3318](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3309-L3318)） |

隐私：`signals` 只存信号名（`"url"`、`"emptyResult"`），不存用户原文；`goal` 现有 checkpoint 已落库，维持现状。

---

## 10. 删除与替换清单

| 文件:行 | 现状 | 处理 |
| --- | --- | --- |
| [piRunner.ts#L28-L32](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L28-L32) | `BUDGET` 三档常量 | 删除，改 `orchestrator/limits.ts` 的 `DepthBudget` + `RunLimits` |
| [piRunner.ts#L153-L155](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L153-L155) | `BUDGET[mode]` 解析 | 改为 `plan.depth` → `budgetFor(depth)` |
| [piRunner.ts#L145](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L145) | 默认 `contextMaxChars = 60_000` | 改由 `contextPolicy.maxRequestChars` 传入 |
| [piRunner.ts#L156-L157](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L156-L157) | `finalizing` 布尔 | 改 `finalize: { ladder, reason }` |
| [piRunner.ts#L205-L220](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L205-L220) | 三档同句收尾 | 按梯度生成提示词（§7） |
| [piRunner.ts#L226-L239](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L226-L239) | 收尾即 `tools=[]` | 按 `depth` + `finalize` 计算工具集（D3 保留 `write_artifact`） |
| [piRunner.ts#L113-L130](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L113-L130) | `WRITE_TOOLS` 硬编码 | 移到插件 `capabilities.sideEffect`，`permission` 统一判定 |
| [plugins/index.ts#L123-L129](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L123-L129) | `webOff = !webEnabled \|\| mode==="fast"` | `toolsFor(turnPolicy)`：只读 `turnPolicy.web.needed`，删档位字符串 |
| [types.ts#L25](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/types.ts#L25) | `webEnabled: boolean`（现由档位派生） | 删除，改 `turnPolicy.web`（`needed + reason`）；P1 Shadow 的 `webAllowed` 采样字段在 P2 一并替换 |
| [plugins/index.ts#L140-L149](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L140-L149) | `guardTool` 判 `mode==="fast"` | 判 `turnPolicy.web.needed` |
| [shared.ts#L52](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/shared.ts#L52) | `ctx.mode === "fast"` 拒绝 | `requireWeb(ctx)` 读能力位 |
| [webPlugin.ts#L180-L181](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/webPlugin.ts#L180-L181) | 按 `mode==="deep"` 决定来源数 | 读 `ctx.turnPolicy.web.depth`（或调用参数 `deep`） |
| [forgePlugin.ts#L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/forgePlugin.ts#L33) | Fast 禁用自建插件 | 读 `turnPolicy.tools`（是否含 forge） |
| [types.ts#L24](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/types.ts#L24) | `mode: "fast" \| "auto" \| "deep"` | 删除；新增 `turnPolicy` / `permission`（`permission` 已声明未使用，[L27](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/types.ts#L27)） |
| [AIChat.tsx#L2190-L2210](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2190-L2210) | `searchMode` 派生 + `changeSearchMode` | 删除；改 `useOrchestrator()` 返回 plan |
| [AIChat.tsx#L2169](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2169) | `browseAgentOn = netMode==="search"` | 保留为「面板自动展开」偏好，不再决定预算/工具 |
| [AIChat.tsx#L3460](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3460) | 预搜索仅 `searchMode==="auto"` | `plan.depth >= D1 && plan.webPrefetch` |
| [AIChat.tsx#L3587-L3610](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3587-L3610) | `webTools/autoMode/fastMode/browseMode` 布尔 | 传 `plan`（含 `outputForm`），registry 内部派生 |
| [AIChat.tsx#L3635](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3635) | `toolContext.mode` | `toolContext.turnPolicy` + `permission` |
| [AIChat.tsx#L3796-L3802](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3796-L3802) | 旧通道按 `searchMode` 传布尔 | 传 plan 派生值，语义一版内不变 |
| [AIChat.tsx#L3999](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3999)、[L4234](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4234)、[L4266-L4272](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4266-L4272)、[L4387-L4390](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4387-L4390) | `searchMode === "deep"` 文章门禁 | 改 `plan.outputForm === "document"` |
| [AIChat.tsx#L4395](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4395) | `auto + isInfoQuery` 的 [SEARCH:] 升级 | 改 `plan.depth <= D1 && isInfoQuery` |
| [AIChat.tsx#L4017-L4019](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4017-L4019) | 来源数按 speed/depth | 读 `plan.webSources/webCharsPerSource` |
| [AIChat.tsx#L5429](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L5429)、[L5507](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L5507) | 传 `mode` 给 UI | 删除；状态栏改收 trace |
| [PowerlineFooter.tsx#L12-L22](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L12-L22)、[L30-L40](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L30-L40) | `MODE_LABEL/MODE_DOT` + `mode` prop | 换「自动」+ 预算/收尾标签 |
| [ChatPreferences.tsx#L4-L10](file:///workspace/LumiaChat-qfsvm8gx/src/components/ChatPreferences.tsx#L4-L10) | 三档单选 | 删除；保留知识库 / Live2D |
| [SettingsTab.tsx#L309-L314](file:///workspace/LumiaChat-qfsvm8gx/src/components/SettingsTab.tsx#L309-L314)、[L455-L475](file:///workspace/LumiaChat-qfsvm8gx/src/components/SettingsTab.tsx#L455-L475) | 三档选择卡片 | 仅保留「长文：自动/总是/从不」；**不提供联网开关**（联网由 `TurnPolicy` 决策，理由见 trace） |
| [chatSettings.ts#L70-L112](file:///workspace/LumiaChat-qfsvm8gx/src/lib/chatSettings.ts#L70-L112) | `netMode / searchSpeed / searchDepth` | `netMode` 仅面板用；speed/depth 改为面板生成参数（[AgentPanel.tsx#L843-L849](file:///workspace/LumiaChat-qfsvm8gx/src/components/AgentPanel.tsx#L843-L849) 现有用法保留）；新增 `kimo_ai_output_form`（三态） |
| 测试 8 处 | `mode: "auto"` / `mode: "fast"` 字面量 | 删除字段：`agentRunner.test.ts`（[L71](file:///workspace/LumiaChat-qfsvm8gx/src/lib/__tests__/agentRunner.test.ts#L71) 等）、`agentTools.test.ts#L108`、`agentPlugins.test.ts#L116-L117`、`forge.test.ts#L221`、`mcp.test.ts#L136`、`todos-context.test.ts#L17`、`anki.test.ts#L10`、`study.test.ts#L23` |

**保留不改**：`searchAgent.ts` 的 `"auto" | "deep"`（[L615](file:///workspace/LumiaChat-qfsvm8gx/src/lib/searchAgent.ts#L615)、[L669](file:///workspace/LumiaChat-qfsvm8gx/src/lib/searchAgent.ts#L669)）属于浏览面板的**文章生成参数**，不是聊天档位；`modelRouter` 的 `fast/verifier` 是模型角色，与深度解耦。

---

## 11. 兼容与迁移

| 项 | 策略 |
| --- | --- |
| 存储 | 不新增档位键；`searchSpeed/searchDepth` 保留（面板用）；新增 `kimo_ai_output_form`（`auto\|always\|never`，默认 `auto`）；`kimo_ai_orchestrator_v1` 总开关（`"1"` 默认，`"0"` 回退旧派生逻辑，保留一个版本） |
| 旧 `deep` 用户 | 首次进入提示一次「长文已设为自动」，并将 `output_form` 设为 `always`（等价旧行为），用户可改 |
| 插件兼容 | `ToolContext.mode` 保留一个版本为只读常量 `"standard"`（编译兼容），文档标注 deprecate；`forge` 自建插件不因类型删除而失败 |
| 旧 [TAG:] 通道 | 保留一版；`webTools` 等布尔由 plan 派生，语义不变 |
| 行为对照 | 用旧三档各取 10 条历史提问做回归：D0/D1 应 ≤ old fast 成本、D2 ≤ auto、D3 ≈ deep；偏差超 30% 的样本人工复核 |
| 测试 | 删除 `mode` 字面量；新增 `orchestrator.classify.test.ts`、`orchestrator.review.test.ts`、`limits.test.ts`、`outputForm.test.ts` |

---

## 12. 文档同步

| 文档 | 改动 |
| --- | --- |
| [agent-design.md#L17-L40](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L17-L40) | 时序图改为「classify → plan → 每轮 review → finalize」，去掉「档位」概念 |
| [agent-design.md#L43-L68](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L43-L68) | 钩子表补 `review/finalize`；`BUDGET` 表替换为 `RunLimits` + `DepthBudget` |
| [agent-design.md#L124-L128](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L124-L128) | 用量章节补 `DecisionTrace` 与 `finalizeReason` |
| [agent-architecture-audit.md#L213](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-architecture-audit.md#L213)、[L264-L266](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-architecture-audit.md#L264-L266) | 「有 fast/auto/deep 预算」→「无档位自适应 + 双层预算」 |
| 本文件 | 落地后回填实测阈值与判定准确率 |

---

## 13. 备选方案与取舍

| 方案 | 做法 | 优点 | 代价 | 结论 |
| --- | --- | --- | --- | --- |
| A 纯模型分类 | 首轮让模型输出「需要多深」 | 语义理解最强 | 多一次往返（延迟 + 成本）；弱模型分类不稳；难以解释 | 作为 D2/D3 的**异步 refine**，不作为唯一依据 |
| B 本地规则 + 运行中信号（推荐） | 正则/打分定初始深度，运行中升级降级 | 无额外延迟、可单测、可解释 | 规则上限有限；需持续校准 | ✅ 采纳 |
| C 保留一个「深度」滑块 | 用户可微调 1–3 | 有兜底控制感 | 与本次方向冲突，用户仍需理解资源 | ❌ |
| D 双模型评审 | 用 `verifier` 角色判断是否够深 | 质量高 | 成本翻倍、链路复杂 | 仅作为可选增强（P5+） |

---

## 14. 分阶段实施计划与验收

| 阶段 | 范围 | 不做 |
| --- | --- | --- |
| **P0 契约冻结** | 本文档定稿；`InputSignals/TaskProfile/RunPlan/DecisionTrace/FinalizeReason` 类型；信号词典与阈值表 | 不写实现 |
| **P1 Shadow 模式** | `orchestrator` 只做判定与记录，`runAgentTurn` 行为不变（仍读旧 `BUDGET`）；AIChat 并行计算 plan 但不使用 | 不改预算、不改工具集 |
| **P2 接管预算** | 删除 `BUDGET`；`DepthBudget/RunLimits` 生效；`callsPerTurn`、重复调用拦截；收尾阶梯 L1–L4 与 `finalizeReason` | 不删 UI |
| **P3 接管工具与输出** | 插件改读 `ToolPolicy`；`outputForm` 判定；D3 保留 `write_artifact`；`[TAG:]` 通道布尔改由 plan 派生 | 不删旧设置键 |
| **P4 删除档位 UI** | 删 `searchMode` 派生/调用点、三档单选、`PowerlineFooter` 档位文案；设置页只保留长文三态（**不加联网开关**）；迁移提示 | 不动知识侧 |
| **P5 知识编排接入** | `KnowledgeProvider/Policy` 接口与开关（默认关）、trace 字段 | 不实现检索算法 |
| **P6 清理** | 删除 `ToolContext.mode`、旧键、`WRITE_TOOLS` 残留；文档回填实测值 | 不加新档位 |

**验收标准**

- **P1（Shadow）**：50 条真实提问下，`DecisionTrace` 全量产出；`fetch` 调用次数与改造前逐条一致；`npm run lint` / `npm test` / `npm run build` 全绿，用例数 ≥867。
- **P2（预算）**：
  - 构造同名同参连续调用：第 3 次被 block，`finalizeReason="repeatCall"`，总调用 ≤ `maxToolCalls`。
  - 伪造 usage 超软预算：下一轮 L2 收尾，状态栏出现 `已尽量查完，先给你结论`。
  - 硬上限压测（自动循环 mock）：`turns ≤ 24`、`toolCalls ≤ 64`、`tokens ≤ 2.4M`，无死循环。
  - 单轮工具数 >6：被 block，原因含「单轮上限」。
- **P3（工具/输出）**：
  - D0 输入（"你好"）：`toolCalls=0`、`turns=1`、网络请求 1 次。
  - D3 输入（"写一份 2026 年 X 对比评测"）：产出 `document`，且 `write_artifact` 在收尾轮仍可用一次。
  - 插件测试中不再出现 `mode` 字段（`rg '"fast"|"deep"' src/lib/agent/plugins` 为空）。
- **P4（UI）**：输入区与设置页无档位单选；`rg 'searchMode' src/components/AIChat.tsx` 为空；旧 `deep` 用户进入后长文生成行为与改造前一致（人工对照 3 例）。
- **判定质量**：人工标注 100 条（寒暄/单点事实/多源调研/长文交付各 25），D0–D1 vs D2–D3 二分类 F1 ≥ 0.8；升级触发后「用户认为确实需要更深」的比例 ≥70%。
- **性能**：`classify` 纯本地 ≤50ms，不阻塞首字；异步 refine 不影响首字时间（P95 与改造前差值 ≤100ms）。

---

## 15. 风险与边界

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 判定过浅（该查不查） | 正则漏掉隐晦的信息需求 | 空结果/不确定信号触发升级；用户可显式说「搜一下」；shadow 期对照准确率 |
| 判定过深（乱花钱） | 长问句被误判 D2 | D2/D3 需 ≥2 个正向信号；负信号封顶 D1；成本速率冻结 |
| 升级抖动 | 反复升级/收敛 | 升级冷却 + 最多 2 次 + 升级后至少 1 轮观察 |
| 成本不可预测 | 用户失去「选档」的心理预期；也没有联网开关可关 | 硬上限 + 状态栏实时预算 + 收尾提示；不联网时 `DecisionTrace.web.reason` 记录依据（如 `localAnswerable` / `userOptOut` / `budgetFrozen`） |
| 可解释性 | 用户问「为什么又搜了一次」 | 状态栏显示检索次数；DEV 有 `[decide]` trace；收尾一句话说明 |
| 插件生态 | 第三方插件依赖 `ctx.mode` | 兼容一版只读常量 + 发布插件协议变更说明（`turnPolicy`） |
| 弱模型/无 tools | 分类与工具双失败 | 复用现有回退（[piRunner.ts#L372-L374](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L372-L374)），`toolsUnsupported` 直接收敛纯文本 |
| 隐私 | 决策日志可能含用户原文 | `signals` 只存标签；`goal` 沿用现有 checkpoint 策略 |

---

## 16. 待确认（P1 按推荐默认处理，待接管行为时再定）

> 以下 4 项在 P1 Shadow 阶段按「推荐默认」执行，**均不改变现有行为**，等 P2/P3 真正接管时再最终确认。

| # | 问题 | P1 暂定默认 | 说明 |
| --- | --- | --- | --- |
| 1 | 是否允许 `fast` 角色模型异步 refine 分类 | **不做**：P1 只用纯本地规则（同步、≤50ms） | refine 会多一次小请求；等 shadow 数据显示本地规则召回不足再评估 |
| 2 | 旧 `deep` 用户的长文默认值 | **迁移时设为「长文：总是」**（等价旧行为） | 属于 P4 的动作；P1 不迁移、不改行为 |
| 3 | D3 收尾轮是否保留 `write_artifact` | **接受该例外**：仅 D3、仅 1 次、只允许落盘已确认结论 | P1 只写进建议（`finalize` 记录），P2 生效 |

> 原「是否提供联网：禁止总开关」一项**已删除**：用户拍板不设任何手动联网开关，联网完全并入 `TurnPolicy.web`，由信号决策并记录理由（§4.5、§9.1）。

---

## 17. P1 Shadow 实施记录

| 项 | 内容 |
| --- | --- |
| 代码 | `src/lib/agent/orchestrator/`：`types.ts`（类型）、`classify.ts`（信号提取 + D0–D3 打分 + 置信度）、`review.ts`（升级/冷却/收敛/收尾建议）、`shadow.ts`（汇总 + trace 拍平）、`index.ts` |
| 接入点 | [AIChat.tsx](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx) `send()`：发请求前 `planShadow`，`onToolEnd` 采集连续失败/空结果，`runAgentTurn` 后汇总 `res.turns/toolCalls/usage`，`completeTurn` 写入 `contextTrace`；DEV 下 `console.debug("[shadow]", trace)` |
| 不变项 | 预算（`BUDGET`）、工具集、收尾策略、用户可见文案、状态栏均未改动 |
| 记录字段 | `shadowDepth` / `shadowFinalDepth` / `shadowConfidence` / `shadowSignals` / `shadowScores` / `shadowOutput` / `shadowReview` / `shadowFinalize` / `shadowTurns` / `shadowToolCalls` / `shadowTokens`（只存标签与计数，不含用户原文） |
| 单测 | `orchestratorClassify.test.ts`（信号与负信号封顶）、`orchestratorReview.test.ts`（升级冷却/上限/收尾/收敛）、`orchestratorShadow.test.ts`（trace 与空结果判定） |
| 已知限制 | ① P1 只做「整次运行一次汇总复核」，逐轮复核与 `noNewInfo` 累计留在 P2；② P1 的 `webAllowed` 采样字段依赖旧档位（`searchMode !== "fast"`），**P2 替换为 `turnPolicy.web`**，届时不存在任何用户可见联网开关；③ 上下文裁剪信号（`trim.dropped`）尚未从 runner 回传 |

