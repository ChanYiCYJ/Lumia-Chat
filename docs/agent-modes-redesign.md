# Agent 模式（档位）重新设计

> 状态：**设计稿，未落地**。本文只描述目标、接口与迁移，不包含业务代码改动。
> 基线：`@earendil-works/pi-agent-core` 1.5.2、当前 `src/lib/agent/piRunner.ts`、`src/lib/skills`、`src/lib/contextMode.ts`。
> 相关既有文档：[agent-design.md](./agent-design.md)、[agent-architecture-audit.md](./agent-architecture-audit.md)。

---

## 0. 结论先行

1. **档位只表达「资源与风险契约」，不再表达「功能」**。功能（知识库 / 学习 / Anki / Notion / MCP / Live2D）由插件与工具策略组合，档位只决定「愿意为这次回答付出多少轮次、工具、上下文、成本，以及允许什么副作用」。
2. 推荐 **三档重定义**：`quick`（速答）/ `standard`（标准）/ `research`（研究）。
3. **「是否生成完整文章/产物」从档位里剥离**，变成正交的 `outputForm`（`chat` / `answer` / `document` / `cards`）；否则 `deep` 会继续同时背「联网深度」和「长文交付」两件事（现状 [AIChat.tsx#L3999](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3999)、[L4234](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4234)）。
4. 预算从「轮次 + 工具次数」两个数，升级为 **五维**：轮次、工具次数、单轮工具数、单次请求上下文字符、运行累计 token；收尾判定引入 `finalizeReason`，可观测。
5. 上下文裁剪从「三档共用一个 60k」改成 **按档位下发 `maxChars`**，并与预算联动（预算驱动裁剪），但仍是纯函数。
6. 知识检索只定义 **编排接口 + 开关**（`KnowledgeProvider` / `KnowledgePolicy` / `planKnowledge`），默认关闭，不改知识库侧实现。

---

## 1. 事实基线（本次设计的输入）

| 事实 | 位置 |
| --- | --- |
| 三档只有两个数：`fast 5/8`、`auto 10/20`、`deep 16/36` | [piRunner.ts#L28-L32](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L28-L32) |
| 档位从 `toolContext.mode` 取，缺省 `auto` | [piRunner.ts#L153](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L153) |
| 轮次 +1 在 `finishTurn`；工具 +1 在 `beforeToolCall`（被 block 也计数） | [piRunner.ts#L241-L242](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L241-L242)、[L261-L265](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L261-L265) |
| 收尾 = 轮次/工具接近上限时注入一条 system 消息 + 下一轮 `tools=[]`；三档同一套文案 | [piRunner.ts#L205-L220](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L205-L220)、[L226-L239](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L226-L239) |
| 上下文裁剪三档共用 `contextMaxChars = 60_000` 字符 | [piRunner.ts#L145](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L145)、[L198-L200](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L198-L200)、[contextMode.ts#L59-L94](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L59-L94) |
| 已有字符→token 粗估函数 `estimateTokens` 但只被测试/工具使用，未参与预算 | [contextMode.ts#L21-L30](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L21-L30) |
| 联网开关按档位：`webOff = !webEnabled \|\| mode === "fast"`，工具直接不下发 | [plugins/index.ts#L123-L129](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L123-L129) |
| 插件里**硬编码档位字符串**：`ctx.mode === "fast" / "deep"` 共 4 处 | [plugins/index.ts#L146](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L146)、[shared.ts#L52](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/shared.ts#L52)、[webPlugin.ts#L180-L181](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/webPlugin.ts#L180-L181)、[forgePlugin.ts#L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/forgePlugin.ts#L33) |
| `ToolContext.permission` 已声明但**生产未传值**（只读守卫目前不会被触发） | [types.ts#L27](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/types.ts#L27)、[piRunner.ts#L250-L256](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L250-L256) |
| 档位在 UI 只体现为状态栏文案 | [PowerlineFooter.tsx#L12-L22](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L12-L22)、[L55-L60](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L55-L60) |
| 知识注入是「发消息时临时拼」：kb / memory / notion / view / 附件各拼各的，各自 clamp（kb 默认总 6000 字符 / 每条 600，web 6000，notion 4000，view 4000，summary 1500） | [AIChat.tsx#L3501-L3531](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3501-L3531)、[L3544-L3563](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3544-L3563)、[L3355-L3367](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3355-L3367)、[kb.ts#L491-L509](file:///workspace/LumiaChat-qfsvm8gx/src/lib/kb.ts#L491-L509) |
| 提示词按开关拼段：`webTools/autoMode/fastMode/browseMode` 等布尔 | [AIChat.tsx#L3587-L3610](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3587-L3610)、[registry.ts#L35-L68](file:///workspace/LumiaChat-qfsvm8gx/src/lib/skills/registry.ts#L35-L68) |
| 联网来源数/篇幅按「搜索速度 + 搜索深度」而非档位 | [AIChat.tsx#L4017-L4019](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4017-L4019)、[AgentPanel.tsx#L843-L849](file:///workspace/LumiaChat-qfsvm8gx/src/components/AgentPanel.tsx#L843-L849) |
| 档位由两个设置派生：`netMode` + `searchSpeed` | [AIChat.tsx#L2190-L2191](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2190-L2191)、[chatSettings.ts#L70-L112](file:///workspace/LumiaChat-qfsvm8gx/src/lib/chatSettings.ts#L70-L112) |

**问题归纳**（由上面事实直接推出）：

- 计量口径单一：只看轮/次，长上下文、贵模型、大知识注入都不计入成本。
- 收尾无原因、无分级：三档同一句提示词，`finalizing` 之后所有工具一起消失（包括「落盘产物」这种应该允许的最后一步）。
- 档位语义混淆：`deep` = 联网深 + 生成文章；`auto` = 联网浅 + 禁止文章。于是「深研但不要文章」「要文章但不需要联网」都无法表达。
- 功能维度不可组合：知识库/学习/Anki/Notion/MCP 是否可用，与档位无关，全部常开（或靠插件自己的 guard）。
- 上下文与预算互不相干：预算用尽时上下文照样按 60k 发，钱花在无效 transcript 上。
- 档位字符串渗进插件（4 处），任何档位调整都要改插件。

---

## 2. 模式要解决的维度

| 维度 | 现状承载方式 | 目标承载方式 |
| --- | --- | --- |
| 任务复杂度 | 仅 turns/calls | turns + calls + callsPerTurn |
| 工具需求 | 只看「是否联网」 | 工具能力矩阵（web / kb 读写 / mcp / study / artifacts） |
| 知识检索 | 每次发送无条件拼接 + 显式附件 | `KnowledgePolicy`（自动召回开关、条数、字符、延迟预算） |
| 上下文长度 | 三档共用 60k 字符 | 每档 `maxRequestChars` + 预算驱动裁剪 |
| 成本与延迟 | 不计 | 累计 token 软/硬预算 + 联网来源数与篇幅 + MCP 工具暴露上限 |
| 输出形态 | 藏在档位里（deep=文章） | 正交 `outputForm`（chat / answer / document / cards） |

**为什么是这几档**：上面 6 个维度里，前 5 个可以收敛成一个「愿意花多少资源」的连续刻度，用 3 档足够区分「不值得多花钱 / 正常对话 / 需要多步取证」；第 6 个维度（输出形态）与资源正交——同一篇长文可能来自研究型取证，也可能来自用户直接粘贴的资料，硬编码进档位会导致组合爆炸（3 档 × 4 形态 = 12 种语义，实际只需要 3 + 4）。

---

## 3. 模式划分与命名

### 3.1 推荐方案（方案 A）

| 档位 id | 中文名 | 一句话定位 | 典型场景 |
| --- | --- | --- | --- |
| `quick` | 速答 | 不联网、轻工具、最短上下文，先给答案 | 寒暄、常识、基于记忆/已选知识的问答、改写一段文字 |
| `standard` | 标准 | 默认档：需要时才联网；知识/学习/MCP 只读可用 | 日常技术问答、查一下最新版本、整理笔记、今天复习什么 |
| `research` | 研究 | 多步取证 + 全量工具 + 大上下文，产出「带证据的结论」 | 对比评测、方案调研、跨知识库+Notion+网页综合 |

命名理由：
- 用「资源语气」而非「功能语气」（不叫「知识模式 / 学习模式 / 写作模式」），因为功能可叠加，档位只能表达代价与风险。
- `quick / standard / research` 与现有 `fast / auto / deep` 一一可映射，用户心智迁移成本最低（`fast→quick`、`auto→standard`、`deep→research`）。
- 保留「三档」：四档以上在移动端单选控件与设置页都难以解释，且当前代码里没有第四种真实资源档需求（`deep` 的额外能力其实是输出形态）。

### 3.2 正交策略（不属于档位）

| 策略 | 取值 | 默认（按档位） | 说明 |
| --- | --- | --- | --- |
| `outputForm` | `chat` / `answer` / `document` / `cards` | quick→chat；standard/research→answer | `document` 复刻现 `deep` 的「生成完整文章并落产物」；`cards` 对应学习/复习卡片 |
| `permission` | `read` / `write` / `auto` | quick/standard→write；research→auto | 复用已存在的 `ToolContext.permission`（当前生产未传值，实施时补上） |
| `knowledgePolicy` | 见 §6 | quick→off；standard→onDemand；research→auto | 只定义接口，默认关闭实现 |

### 3.3 备选方案与取舍

| 方案 | 内容 | 优点 | 代价 / 风险 | 结论 |
| --- | --- | --- | --- | --- |
| A（推荐） | 3 档资源 + 正交 `outputForm` | 维度正交、无组合爆炸、迁移可保持行为等价 | 需要一次「deep 拆成 research + document」的 UI/存储迁移 | ✅ 采纳 |
| B | 4 档：`quick / standard / research / deliver` | 档位即形态，用户不用理解两个开关 | 与 A 能力重叠；`research+document` 与 `deliver` 语义打架；设置页解释成本高 | 暂不采纳，作为 P4 可选 |
| C | 只换数值，保留 `fast/auto/deep` 语义 | 改动最小，一周可完成 | `deep` 继续绑定文章生成；知识/上下文/成本仍无档位差异；问题 3 年后复现 | ❌ 不采纳 |
| D | 按功能命名（本地/联网/写作/学习） | 直观 | 功能组合立刻破功（同时要 Notion + 联网 + 复习），且档位无法表达预算 | ❌ 不采纳 |

---

## 4. 每个模式的完整行为

### 4.1 `ModeProfile`（替代 `BUDGET` 的唯一事实源）

建议新增 `src/lib/agent/modes.ts`，对外只暴露 profile 与归一化函数；`piRunner` 不再认识具体数字。

```ts
// src/lib/agent/modes.ts（设计稿，非实现）
export type ModeId = "quick" | "standard" | "research";

export interface ModeProfile {
  id: ModeId;
  label: string;                       // 速答 / 标准 / 研究
  budget: {
    turns: number;                     // 模型往返上限
    toolCalls: number;                 // 本次运行工具调用上限
    callsPerTurn: number;              // 单轮工具调用上限（新增）
    softRunTokens: number;             // 累计 in+out 软预算（收尾触发）
    hardRunTokens: number;             // 累计 in+out 硬预算（直接结束）
  };
  context: {
    maxRequestChars: number;           // 单次请求 transcript 字符预算（取代共享 60k）
    knowledgeChars: number;            // system 里知识/记忆/网页等上下文段总字符上限
    minRecentMessages: number;         // 裁剪时至少保留的最近消息数
  };
  tools: ToolPolicy;                   // 见 §4.3
  permission: "read" | "write" | "auto";
  knowledge: KnowledgePolicy;          // 见 §6
  finalize: FinalizePolicy;            // 见 §4.4
}
```

### 4.2 数值（P2 目标初值）

> P1 阶段先保持旧数值（quick 5/8、standard 10/20、research 16/36）做等价重构，下表是 P2 的目标值。

| 项 | quick | standard | research | 依据 |
| --- | --- | --- | --- | --- |
| `turns` | 4 | 10 | 20 | quick/standard 沿现状（5/10）略微收紧与持平；research 相对 16 扩容，对应「搜索→读页→再搜→写产物」链路（[piRunner.ts#L24-L27](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L24-L27) 的注释即此痛点） |
| `toolCalls` | 8 | 20 | 48 | 同上；research 放宽到 48 给「多源交叉验证」 |
| `callsPerTurn` | 2 | 3 | 5 | 防单轮爆发（现状 36 次可集中在一轮） |
| `softRunTokens` | 40k | 250k | 1.2M | 累计口径 ≈ 平均请求 token × 轮数：quick 4×~10k、standard 10×~24k、research 20×~40k，取 1.2~1.5 倍余量 |
| `hardRunTokens` | 80k | 500k | 2.4M | soft × 2 |
| `maxRequestChars` | 24k | 60k | 96k | standard 保持现状 60k；quick 收紧到 24k（≈12k tokens）；research 放到 96k（≈48k tokens，模型窗口 128k，见 [piLlm.ts#L76](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piLlm.ts#L76)） |
| `knowledgeChars` | 3k | 10k | 20k | 现状各段上限相加已超过 10k（kb 6k + web 6k + notion 4k + view 4k + summary 1.5k），片段级：kb 每条 600（[kb.ts#L491-L509](file:///workspace/LumiaChat-qfsvm8gx/src/lib/kb.ts#L491-L509)） |
| `minRecentMessages` | 2 | 2 | 3 | 与现 `fitMessages` 的「至少保留 2 条」一致（[contextMode.ts#L81-L82](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L81-L82)） |

> 这些数字是**设计初值**，P2 阶段用真实 `usage` 采样校准（见 §9 验收）。

### 4.3 工具集与权限矩阵

| 能力 | quick | standard | research | 现状对应 |
| --- | --- | --- | --- | --- |
| 联网工具（web_search / fetch_page / generate_article） | 不暴露 | 暴露，但提示词要求「无可靠数据才联网」 | 暴露，主动取证 | 现状 `mode==="fast"` 不暴露（[plugins/index.ts#L125](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L125)） |
| 联网来源数 / 每源字符 | — | 4 / 1800 | 8 / 3000 | 现状按 speed/depth：3~7 / 1400~2600（[AIChat.tsx#L4017-L4019](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4017-L4019)） |
| 知识库读（kb_search / kb_read） | 仅显式附件/选中条目；工具可暴露但 budget 极小 | 可用 | 可用 + 自动召回 | 现状常开（[kbPlugin.ts#L21-L25](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/kbPlugin.ts#L21-L25)） |
| 知识库写（kb_save / kb_delete） | 受 `permission` 控制（默认 write，保持现状） | 同 | 同 | 现状 `permission` 未传 → 写入始终允许（[piRunner.ts#L250](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L250)） |
| MCP | 不暴露 | 只读工具（`readOnlyHint` 或白名单） | 全量，但 `maxTools` 限流 | 现状全量动态挂载（[mcpPlugin.ts#L57-L80](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/mcpPlugin.ts#L57-L80)） |
| 学习 / 复习 / Anki | 不暴露 | 暴露 | 暴露 | 现状常开 |
| 产物（write_artifact / delete_artifact） | 不暴露（`outputForm=chat`） | 暴露 | 暴露 | 现状常开 |
| Live2D | 暴露（低延迟、本地） | 暴露 | 暴露 | 现状常开 |

工具 schema 也要省 token：`tools.maxExposed`（quick 6 / standard 16 / research 32）+ 按需裁剪（MCP 工具名/描述命中关键词才暴露）。

**接口方向**：把 `web: boolean` 升级为能力元数据，插件不再读档位字符串。

```ts
// plugins/types.ts（设计稿）
export interface ToolCapabilities {
  web?: boolean;                 // 兼容旧字段
  sideEffect?: "none" | "write"; // 取代 WRITE_TOOLS 硬编码集合
  cost?: "low" | "normal" | "high";
  latencyMs?: number;            // 用于收尾阶段挑选「还值得调一次」的工具
}
```

`piRunner` 不再维护 `WRITE_TOOLS` 常量（现状 [piRunner.ts#L113-L130](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L113-L130)），改由插件声明 + `permission` 统一判定。

### 4.4 收尾与降级

收尾从「一个布尔 `finalizing`」升级为**阶梯**，并记录原因：

```ts
// 设计稿
export interface FinalizePolicy {
  turnsBefore: number;      // 剩余轮次 <= 该值 → 收尾（quick 1 / standard 2 / research 4）
  callsBefore: number;      // 剩余工具次数 <= 该值 → 收尾（quick 2 / standard 4 / research 8）
  finalizeTools: string[];  // 收尾轮仍允许的工具（quick/standard 为空）
  ladder: ("readOnly" | "summarize" | "structured")[]; // 允许走的降级级数
}
```

```ts
// 设计稿：判定在 prepareNextTurn（轮次之间），但原因会写进报告
export type FinalizeReason =
  | "none" | "nearTurns" | "nearCalls" | "softTokens"
  | "perTurnCalls" | "hardTokens" | "hardTurns" | "aborted";
```

阶梯（三档的差异只在「允许走到第几级」）：

| 级 | 动作 | quick | standard | research |
| --- | --- | --- | --- | --- |
| L0 | 正常循环 | ✔ | ✔ | ✔ |
| L1 | **只读降级**：禁用写/MCP 写、禁联网（若已用满预算），保留 1 次检索 | — | ✔ | ✔ |
| L2 | **强制总结**：注入收尾提示词，`tools` 只保留 `finalizeTools` | ✔ | ✔ | ✔ |
| L3 | **结构化兜底**：要求按「结论 / 证据 / 未决问题」输出，仍空则用固定话术 | ✔ | ✔ | ✔ |
| L4 | **硬结束**：`turnLimit` 或 `hardRunTokens` 达成，直接结束并回传 `finalizeReason` | ✔ | ✔ | ✔ |

`finalizeTools` 设计（解决「收尾轮连落盘都不让」的问题）：
- quick：`[]`
- standard：`[]`
- research：`["write_artifact"]`（只允许把已有结论落成产物，不允许再检索）

收尾提示词按档位不同（不再是三档同一句）：

- quick：`【收尾·速答】预算已尽（${turns}/${toolCalls}）。直接用已有信息给结论；缺信息就一句话说明缺什么，并建议升级到「标准」。`
- standard：`【收尾·标准】工具预算即将用尽（已用 …）。基于已获得的信息给出完整回答，不再调用工具；信息不足请明确说明。`
- research：`【收尾·研究】已用 ${turns} 轮 / ${toolCalls} 次工具。请停止取证，按「结论 → 证据（来源）→ 未决问题」输出最终结论；已确认的事实必须标注来源，未验证的推断要标为推断。`

### 4.5 上下文与知识注入

| 项 | quick | standard | research |
| --- | --- | --- | --- |
| transcript 预算 | 24k 字符 | 60k 字符 | 96k 字符 |
| 超过预算时 | 更早地丢早期对话，保留最近 2 条 + 全部 tool 结果 | 同现状 | 同现状，但 `minRecentMessages=3` |
| 知识段总预算 | 3k | 10k | 20k |
| 自动召回 | 关闭 | 按需（本轮命中才注入） | 主动召回（多 provider 合并） |
| 网页正文注入 | 不注入（不联网） | 命中主题时 ≤4000 | ≤8000 |
| Notion | 不主动查 | 显式 Notion 意图才查 | 意图 + 相关实体自动查 |
| 记忆 | 仅跨会话摘要 | 相关性 top-k | 相关性 top-k + 结构化偏好 |

**预算驱动裁剪**（新增联动，仍保持纯函数）：

1. 请求前先按 `maxRequestChars` 做基础裁剪（现 `fitMessages` 语义）；
2. 若 `estimateTokens(system + messages) > context.maxRequestTokens`（由字符预算换算）→ 触发**二级裁剪**：先压 `knowledgeChars` 段（按段优先级：web < notion < view < kb < memory），再压 transcript；
3. 二级裁剪结果写进 `trimTrace`，随报告回传（不改消息内容以外的状态）。

### 4.6 提示词分层

| 层 | 内容 | 按档位差异 |
| --- | --- | --- |
| L0 身份 | persona / lore / systemPrompt / role | 无差异 |
| L1 模式契约 | 现 `modeSection` 改为参数化：`你当前处于「${label}」档，预算 …；该档允许 …` | 三档不同文案 |
| L2 工具说明 | 插件 `promptLines`，只拼**已暴露**工具 | 按工具集裁剪 |
| L3 知识/上下文 | knowledge / memory / notion / web / view，各段 clamp 到 `knowledgeChars` 子预算 | 三档不同 |
| L4 输出契约 | `outputForm`：chat=不落产物；answer=结论+来源；document=产物+摘要；cards=卡片草稿 | 由 outputForm 决定 |
| L5 质量要求 | 现 `answerQualitySection`；research 追加「必须标注来源与推断」 | 强度不同 |
| L6 渠道 | Live2D / TTS / Browse | 无差异（quick 不注入 Browse） |

`assembleSystem(ctx)` 签名保持向后兼容：`SkillContext` 新增 `mode?: ModeId`、`profile?: ModeProfile`、`outputForm?`，旧的 `fastMode/autoMode/browseMode` 保留一版作为别名，P3 后删除。

### 4.7 可观测性

`RunAgentResult` 扩展（旧字段全部保留）：

```ts
// 设计稿
export interface RunReport {
  mode: ModeId;
  budget: {
    turnLimit: number; turnUsed: number;
    callLimit: number; callUsed: number;
    softRunTokens: number; hardRunTokens: number; tokensUsed: number;
  };
  finalize?: { reason: FinalizeReason; atTurn: number; atCalls: number };
  trim?: { beforeChars: number; afterChars: number; dropped: number; stage: 1 | 2 };
  knowledge?: { providers: string[]; hits: number; chars: number; degraded?: "timeout" | "off" };
}
```

展示与落盘：
- 状态栏（[PowerlineFooter.tsx#L30-L97](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L30-L97)）：`速答 · 2/4 轮 · 5/8 工具 · 收尾:token`；token 与缓存比例保持现状。
- 轮次日志 `TurnRecord.contextTrace`（[turns.ts#L9-L20](file:///workspace/LumiaChat-qfsvm8gx/src/lib/context/turns.ts#L9-L20)）追加 `mode / finalizeReason / dropped`，刷新或重试后仍能解释「为什么这次短」。
- 调试：`import.meta.env.DEV` 下 `console.debug("[budget]", report)`，与现有 `[context]` 日志并列（[AIChat.tsx#L3309-L3318](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3309-L3318)）。

---

## 5. 预算与收尾算法（伪代码）

```ts
// 设计稿：piRunner 内部，轮次之间判定；硬上限另在 finishTurn 检查
function decideBudget(p: ModeProfile, s: BudgetState): BudgetDecision {
  if (s.aborted) return { kind: "abort", reason: "aborted" };
  const turnsLeft = p.budget.turns - s.turns;
  const callsLeft = p.budget.toolCalls - s.toolCalls;
  if (s.tokens >= p.budget.hardRunTokens || turnsLeft <= 0)
    return { kind: "end", reason: "hardTokens" };
  if (turnsLeft <= p.finalize.turnsBefore || callsLeft <= p.finalize.callsBefore)
    return { kind: "finalize", reason: turnsLeft <= p.finalize.turnsBefore ? "nearTurns" : "nearCalls" };
  if (s.tokens >= p.budget.softRunTokens)
    return { kind: "finalize", reason: "softTokens" };
  return { kind: "continue", reason: "none" };
}
```

要点：
- **token 只能在轮后得知**（`message_end` 的 `usage`，[piRunner.ts#L291-L313](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L291-L313)），所以 soft 判定在轮间；单轮超长靠「请求前字符预算」拦住。
- `perTurnCalls` 在 `beforeToolCall` 内用 `turnCallCount` 判定（`finishTurn` 归零）；被 block 也计入总 `toolCalls`（保持现状语义，便于解释）。
- 一次运行只收尾一次（保留现有 `finalizing` 幂等语义），但 `finalizeReason` 记录**首次触发**原因。

---

## 6. 知识架构联动接口（只设计，不实现）

### 6.1 为什么需要接口

现状知识注入是「发送时各拼各的」：`kbKnowledge`（[AIChat.tsx#L3501-L3519](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3501-L3519)）、`memoryForPrompt`（[L3355-L3367](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3355-L3367)）、`viewArticle`（[L3522-L3531](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3522-L3531)）、`notion`（[L3544-L3563](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3544-L3563)），各自 `clamp`、各自决定是否查，档位无法统一控制「这轮愿意花多少字符/多少延迟在知识上」。

### 6.2 接口草案

```ts
// src/lib/knowledge/types.ts（设计稿；本轮不新增实现）
export type KnowledgeSource = "kb" | "memory" | "notion" | "view" | "web" | "mcp";

export interface KnowledgePolicy {
  mode: "off" | "onDemand" | "auto";
  sources: KnowledgeSource[];        // 允许参与的 provider
  maxItems: number;                  // 返回条数上限
  maxChars: number;                  // 合并后字符上限（与 profile.context.knowledgeChars 对齐）
  minScore?: number;                 // 相关度下限（provider 自定尺度）
  latencyBudgetMs: number;           // 超时即降级
  onTimeout: "skip" | "partial";     // 超时后丢弃还是返回已到部分
}

export interface KnowledgeRequest {
  query: string;
  intent: "chat" | "lookup" | "study" | "review" | "write";
  policy: KnowledgePolicy;
  signal: AbortSignal;
}

export interface KnowledgeHit {
  source: KnowledgeSource;
  id: string;
  title: string;
  snippet: string;
  score?: number;
  updatedAt?: number;
}

export interface KnowledgeProvider {
  id: string;
  sources: KnowledgeSource[];
  isAvailable(ctx: { notionConfigured: boolean; kbEnabled: boolean; mcpEnabled: boolean }): boolean;
  retrieve(req: KnowledgeRequest): Promise<KnowledgeHit[]>;
}

export interface KnowledgeBundle {
  hits: KnowledgeHit[];
  chars: number;
  trace: { providers: string[]; hits: number; dropped: number; degraded?: "timeout" | "off" };
}

export function planKnowledge(req: KnowledgeRequest, providers: KnowledgeProvider[]): Promise<KnowledgeBundle>;
```

### 6.3 接入点（三处，全部是「留口」）

| 接入点 | 位置 | 作用 |
| --- | --- | --- |
| A. 装配前召回 | `AIChat.send()` 在调用 `assembleSystem` 之前（[AIChat.tsx#L3587-L3610](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3587-L3610) 之前） | 产出 `KnowledgeBundle`，映射到现有 `SkillContext.knowledge/memory/notion` 等字段；`assembleSystem` 签名不用改 |
| B. 轮内按需检索 | `ToolContext` 新增 `knowledge?: KnowledgeOrchestrator`（[types.ts#L20-L52](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/types.ts#L20-L52)） | `kb_search`/未来的 MCP 检索工具复用同一编排器，避免两套排序逻辑 |
| C. 报告回传 | `RunReport.knowledge` + `TurnRecord.contextTrace` | 让「模型为什么不知道」可排查 |

### 6.4 开关与默认值

| 开关 | 键 | 默认 | 行为 |
| --- | --- | --- | --- |
| 编排总开关 | `kimo_kb_orchestrator_v2` | `"0"`（关闭） | 关闭时完全走现状路径，零行为变化 |
| 档位默认策略 | `ModeProfile.knowledge` | quick=off / standard=onDemand / research=auto | 仅在总开关开启时生效 |
| 延迟预算 | `KnowledgePolicy.latencyBudgetMs` | 300 / 1200 / 2500 ms | 超时按 `onTimeout` 降级并记录 |
| 会话级覆盖 | `session.knowledgePolicy` | 跟随档位 | 允许单会话关闭自动召回 |

**不实现的部分**（明确写清）：检索打分算法、embedding/检索服务、知识库侧数据结构、Notion 同步策略、MCP 工具筛选算法。本轮只落接口、开关、trace 字段与默认关闭的 stub provider。

---

## 7. 兼容与迁移

### 7.1 档位映射

| 旧值 | 新档位 | `outputForm` | 行为差异 |
| --- | --- | --- | --- |
| `fast` | `quick` | `chat` | turns 5→4、calls 8 不变；上下文 60k→24k（更省，但更早忘事） |
| `auto` | `standard` | `answer` | 数值不变（10/20）；新增单轮 3 次上限；知识注入封顶 10k |
| `deep` | `research` | `document` | turns 16→20、calls 36→48；文章生成改由 `outputForm===document` 触发（保持现有「deep 才生成文章」体验） |

存储迁移：
- 新键 `kimo_ai_mode_v2`（`quick|standard|research`）+ `kimo_ai_output_form_v1`。
- 读路径 `normalizeMode(raw)`：`fast→quick`、`auto→standard`、`deep→research`、未知→`standard`；`outputForm` 缺省时按档位默认值补齐。
- 旧键 `kimo_ai_search_speed` / `kimo_ai_search_depth` / `netMode` 保留一版只读兼容（[chatSettings.ts#L70-L112](file:///workspace/LumiaChat-qfsvm8gx/src/lib/chatSettings.ts#L70-L112)），P4 再清理；`netMode==="search"` 迁移为 `research + document`。

### 7.2 调用点改造清单

| 文件:行 | 现状 | 改成 |
| --- | --- | --- |
| [AIChat.tsx#L2190-L2210](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L2190-L2210) | 由 `netMode/searchSpeed` 派生 `searchMode` | 直接持有 `mode: ModeId` + `outputForm`；`changeMode` 写新键 |
| [AIChat.tsx#L3602-L3605](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3602-L3605) | `webTools/autoMode/fastMode` 三个布尔 | 传 `mode/profile/outputForm`，由 registry 内部派生 |
| [AIChat.tsx#L3635](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3635) | `toolContext.mode: searchMode` | `mode: modeId`，并补 `permission` |
| [AIChat.tsx#L3796-L3802](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3796-L3802) | 旧通道按 `searchMode` 传布尔 | 传 profile 派生值（旧通道一版内不改语义） |
| [AIChat.tsx#L3999](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L3999)、[L4234](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4234)、[L4266-L4272](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4266-L4272) | `searchMode !== "deep"` 硬门禁 | `outputForm !== "document"` |
| [AIChat.tsx#L4017-L4019](file:///workspace/LumiaChat-qfsvm8gx/src/components/AIChat.tsx#L4017-L4019)、[AgentPanel.tsx#L843-L849](file:///workspace/LumiaChat-qfsvm8gx/src/components/AgentPanel.tsx#L843-L849) | 来源数按 speed/depth | 读 `profile.tools.webSources/webCharsPerSource` |
| [plugins/index.ts#L125-L129](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L125-L129)、[L140-L149](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/index.ts#L140-L149) | `webOff` / `mode==="fast"` | 读 `ToolPolicy.web`，删除档位字符串 |
| [shared.ts#L52](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/shared.ts#L52)、[webPlugin.ts#L180-L181](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/webPlugin.ts#L180-L181)、[forgePlugin.ts#L33](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/forgePlugin.ts#L33) | `ctx.mode === "fast"/"deep"` | 读 `ctx.toolPolicy`（`web` / `webDepth`），或插件元数据 |
| [PowerlineFooter.tsx#L12-L22](file:///workspace/LumiaChat-qfsvm8gx/src/components/PowerlineFooter.tsx#L12-L22) | 三档文案/颜色 | 三档新文案 + 预算与收尾徽标 |
| [SettingsTab.tsx#L309-L314](file:///workspace/LumiaChat-qfsvm8gx/src/components/SettingsTab.tsx#L309-L314)、[L455-L475](file:///workspace/LumiaChat-qfsvm8gx/src/components/SettingsTab.tsx#L455-L475)、[ChatPreferences.tsx#L4-L10](file:///workspace/LumiaChat-qfsvm8gx/src/components/ChatPreferences.tsx#L4-L10) | 三档单选 + 文案 | 档位单选 + `outputForm` 开关（文章/卡片） |
| [piRunner.ts#L28-L32](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L28-L32) | `BUDGET` 常量 | 删除，改 `MODE_PROFILES[mode]` |
| [piRunner.ts#L113-L130](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L113-L130) | `WRITE_TOOLS` 硬编码 | 插件 `capabilities.sideEffect` + `permission` |
| [piRunner.ts#L145](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piRunner.ts#L145) | 默认 `contextMaxChars = 60_000` | `profile.context.maxRequestChars` |

### 7.3 测试影响

- `agentRunner.test.ts` 中 `mode: "auto"`（[L71](file:///workspace/LumiaChat-qfsvm8gx/src/lib/__tests__/agentRunner.test.ts#L71) 等 3 处）→ `standard`。
- `agentTools.test.ts`（[L108](file:///workspace/LumiaChat-qfsvm8gx/src/lib/__tests__/agentTools.test.ts#L108)）、`agentPlugins.test.ts`（[L116-L117](file:///workspace/LumiaChat-qfsvm8gx/src/lib/__tests__/agentPlugins.test.ts#L116-L117)）、`forge.test.ts`（[L221](file:///workspace/LumiaChat-qfsvm8gx/src/lib/__tests__/forge.test.ts#L221)）等 8 个文件使用 `mode` 字段 → 跟随类型改名。
- 新增：`modes.test.ts`（映射/数值完整性）、`budget.test.ts`（收尾原因与阶梯）、`trimPolicy.test.ts`（档位裁剪）、`knowledgePolicy.test.ts`（开关默认关闭、超时降级）。

### 7.4 文档同步

| 文档 | 改动 |
| --- | --- |
| [agent-design.md#L43-L68](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L43-L68) | 钩子表补「预算五维 / finalizeReason / 二级裁剪」；`BUDGET` 表替换为 `ModeProfile` 表；生命周期图补 `planKnowledge` |
| [agent-design.md#L17-L40](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L17-L40) | 时序图补「收尾阶梯 L1/L2/L3」 |
| [agent-design.md#L124-L128](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-design.md#L124-L128) | 用量章节补 `RunReport` 字段与 `cacheRead` 实际为 0 的事实 |
| [agent-architecture-audit.md#L213](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-architecture-audit.md#L213)、[L264-L266](file:///workspace/LumiaChat-qfsvm8gx/docs/agent-architecture-audit.md#L264-L266) | 把「有 fast/auto/deep 预算」改为「五维预算 + 三档 profile」 |
| 本文 | 落地后把状态改为「已实施」，并回填实测数值 |

---

## 8. 分阶段实施计划

| 阶段 | 范围 | 明确不做 |
| --- | --- | --- |
| **P0 契约冻结** | 本文档评审；`ModeId/ModeProfile/ToolPolicy/FinalizePolicy/KnowledgePolicy` 类型草案；迁移表与测试清单 | 不写实现 |
| **P1 等价重构** | 新增 `modes.ts`（数值与旧值等价：quick 5/8、standard 10/20、research 16/36）；`normalizeMode`；`piRunner` 改读 profile；AIChat 只接别名与存储迁移；插件改为读 `toolPolicy`；`outputForm` 仅承接 deep→document | 不改数值、不加 token 预算、不动收尾文案 |
| **P2 预算扩展** | 五维预算（callsPerTurn、maxRequestChars、soft/hardRunTokens）；`finalizeReason`；收尾阶梯 L1/L2/L3；按档位裁剪与二级裁剪；`RunReport` + 状态栏/轮次日志 | 不改知识侧 |
| **P3 知识编排接口** | `knowledge/types.ts` + `planKnowledge` stub（默认关闭）；`ToolContext.knowledge`；trace 字段；三档 `KnowledgePolicy` 默认值 | 不实现检索算法、不改 KB 存储 |
| **P4 收尾与可选扩展** | 删除旧键与 `fastMode/autoMode/browseMode` 别名；视数据决定是否加第 4 档 `deliver`；清理 `WRITE_TOOLS` 残留 | 不引入新依赖、不动 Live2D/TTS |

---

## 9. 验收标准

**P1（等价重构）**
- `npm run lint`、`npm test` 全绿；用例数不少于现有 867。
- `normalizeMode("deep") === "research"`、`("fast") === "quick"`、`("auto") === "standard"`、未知值 → `standard`。
- 三档各跑一次 `runAgentTurn`（fake streamFn）：`turns/toolCalls` 上限与旧值一致（quick 5/8、standard 10/20、research 16/36）。
- 全仓 `rg '"fast"|"auto"|"deep"' src/lib/agent` 只剩 `modes.ts` 的别名表与测试。
- `deep` 用户首次进入：仍能触发文章生成（`outputForm=document`）。

**P2（预算扩展）**
- 构造假模型连续 3 轮超 `callsPerTurn`：第 3 次调用被 block，原因含「单轮上限」；`turnCallCount` 下一轮归零。
- 伪造 usage 使累计 token 超过 `softRunTokens`：下一次 `prepareNextTurn` 返回收尾消息且 `finalizeReason="softTokens"`，报告字段齐全。
- `research` 收尾轮 `tools` 恰好只剩 `write_artifact`；quick/standard 为 `[]`。
- transcript 超 `maxRequestChars`：`trim.dropped > 0` 且 `afterChars <= maxRequestChars + 单条最大值`。
- 实测采样（≥50 次真实提问）后回填 §4.2 的 token 初值，误差目标：`softRunTokens` 触发率落在 5%~15%。

**P3（知识接口）**
- 总开关默认 `"0"` 时，`planKnowledge` 不被调用（可用 spy 断言），`RunReport.knowledge` 为 `{ degraded: "off" }`。
- 注入一个假 provider（延迟 10ms）：`research` 档返回 top-k，`hits/chars` 与 `knowledgeChars` 上限一致。
- 假 provider 延迟超过 `latencyBudgetMs`：`degraded="timeout"`，回答仍正常返回（不阻塞主链）。
- `quick` 档自动召回关闭：显式附件仍生效（保持现状体验）。

**通用**
- `git` 无未完成合并/游离 HEAD；不新增运行时依赖；`npm run build` 通过。
- 文档与代码一致：`agent-design.md` 中不再出现「三档共用 60k」的旧描述。

---

## 10. 风险与边界

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 更早收尾被感知为「变笨」 | quick 轮次 5→4、上下文 60k→24k，长对话会忘更早内容 | 收尾话术明确建议升级档位；状态栏显示预算与原因 |
| token 预算滞后一轮 | usage 只在 `message_end` 可得，单轮轰长无法及时阻止 | 请求前字符预算 + 二级裁剪兜底；token 仅作轮间成本护栏 |
| 字符→token 估算误差 | `estimateTokens` 按「中文 1 字≈1 token、英文 4 字符≈1 token」粗估（[contextMode.ts#L21-L30](file:///workspace/LumiaChat-qfsvm8gx/src/lib/contextMode.ts#L21-L30)） | 只用它做「硬闸」，soft 预算用真实 `usage` |
| research 上下文 96k 字符 | 长文 + 多工具结果可能顶到模型窗口（[piLlm.ts#L76](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/piLlm.ts#L76) 设为 128k tokens） | 96k 字符≈48k tokens，留一半余量；超限走二级裁剪 |
| MCP 工具 schema 膨胀 | 多服务动态工具会挤压上下文（[mcpPlugin.ts#L57-L80](file:///workspace/LumiaChat-qfsvm8gx/src/lib/agent/plugins/mcpPlugin.ts#L57-L80)） | `maxExposed` + standard 只读筛选；工具描述截断沿用 300 字符 |
| `outputForm` 与档位二维 UI 复杂 | 设置页要解释两个概念 | 默认值覆盖 90% 场景；高级项放「/」弹出菜单（现 [ChatPreferences.tsx](file:///workspace/LumiaChat-qfsvm8gx/src/components/ChatPreferences.tsx)） |
| 迁移丢配置 | 旧键被提前删除 | P1 只读兼容一版，P4 才删；`normalizeMode` 兜底 `standard` |
| 收尾允许 `write_artifact` | 与「收尾轮不调工具」原则冲突 | 仅 research、仅 1 次、提示词写死「只允许落盘已确认结论」 |

---

## 11. 待你确认的 3 个决策点

1. **档位数量**：按方案 A（3 档 + `outputForm`）还是方案 B（4 档，多一个 `deliver`）？
2. **quick 的上下文**：24k 字符（更省、更健忘）还是保持 60k（体验不变、省不了钱）？
3. **知识编排开关默认值**：`"0"`（默认关，P3 后灰度打开）还是 `"1"`（默认开，出问题回滚）？
