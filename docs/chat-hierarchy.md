# 对话信息层级重设计（思考 / 正文 / 工具 / 引用）

> 分支：`feat/visual-chat-hierarchy`（基于 `feat/visual-p0-tone-rules`，未合入 main）
> 范围：**只改展示层**。选定 token 体系沿用 `src/index.css` 的 `@theme`（`fg / fg-muted / fg-faint`、`--dur-*`、`--ease-*`、`--z-*`），不新增颜色。

---

## 0. 结论

一句话：**一条消息里只允许一个视觉主角——正文。其余三层（思考 / 工具与状态 / 引用与产物）都必须能在 3 秒内被"扫过而不读"。**

落到数字上：

| 层 | 字号 | 行高 | 颜色 | 对比度 | 默认状态 |
| :--- | :--- | :--- | :--- | ---: | :--- |
| **正文回答** | **15px** | **26.25px（1.75）** | `fg #2c2e2b / #efeee8` | 12.7 / — | 常显，唯一主视觉 |
| **思考过程** | 13px（标题行 12px） | 22.1px（1.70） | `fg-faint #6b6c66 / #a3aba3` | **4.90 / 6.93** | **收起**，仅一行摘要；流式中自动展开 |
| **工具调用 / 状态** | 12px | 20px | `fg-muted #5f615a` + `fg-faint` | 5.81 / 8.39 | 单行摘要；执行中才出现时间线 |
| **引用 / 产物** | 12px | 16px | `fg-faint`，标签用 `fg-muted` | 4.90 / 6.93 | 正文下方，1px 上分隔线 |

之前的问题是：思考（推理模型流式文本、模型自写的 `<details>` 折叠块）与正文共用 `chat-md` 的 15px / 700 字重 / 卡片底，视觉重量完全相同，长会话里整屏都在"说话"。

---

## 1. 思考过程（`ThinkingBlock.tsx`）

### 1.1 状态机

| 状态 | 触发 | 头部 | 正文 | 动效 |
| :--- | :--- | :--- | :--- | :--- |
| `streaming` | 收到首个 reasoning delta | `◌ 正在思考…`（12px `fg-muted`，左侧转圈 12px `fg-faint`） | **自动展开**，13px `fg-faint`，左侧 2px 轨 | 高度随内容增长（不额外做动画，避免逐字抖动） |
| `done` | 正文首 token 到达 / 轮次结束 | `💡 已思考 12 秒 · 480 字`（12px，`▸` 转到 0°） | **自动收起** | 箭头 `rotate-90` 回正 + 容器卸载，`--dur-quick` |
| `done + 用户展开` | 点击头部 | 同上，箭头 90° | 13px，超过 1 200 字给「展开全部（还有 N 字）」 | 箭头旋转 `--dur-quick` / `--ease-soft` |
| `done + 超长` | 展开且 >1 200 字 | — | 先渲染 1 200 字 + `…`；点「展开全部」渲染全文，容器 `max-h-[40vh]` 内部滚动 | 无 |
| 空 | 无思考且已结束 | 不渲染（`return null`） | — | — |

### 1.2 规格

- 宽度：`max-w-[72ch]`，与正文同列，**不缩进**（避免和正文形成两条视觉轴）；移动端跟随容器 padding。
- 头部：`min-h-6`（24px 命中区，键盘可达），`gap-1.5`，图标 12px，`stroke 1.5`。
- 正文：`border-l border-line-strong/60 pl-3`，`mt-1`，`whitespace-pre-wrap`，`break-words`。
- 展开按钮（超长）：12px `fg-muted`，hover 变 `accent` 并加下划线。
- 键盘：头部是原生 `<button>`，`aria-expanded` + `aria-controls`（`useId()` 生成唯一 id，多实例安全），Enter/Space 切换；正文 `role="group" aria-label="思考过程"`。
- 动效与降级：只用 `rotate-90` 与显隐；全局 `prefers-reduced-motion` 已把时长压到 0.001ms，无需单独写。

### 1.3 数据来源（不含业务逻辑改动）

思考内容不进 `Message` 结构、不进 AI 上下文，通过两条**展示专用**通道进来：

1. 流式：`streamChat(..., onReasoning)` 与 `runAgentTurn({ onThinking })` 的回调 → `onThinkChunk()` 节流 160ms → `liveThink` state → 流式期间渲染在状态行位置 / 流式消息顶部。
2. 结束后：`saveThinking(messageId, text, ms)` 写入**展示缓存**（`thinkingCache.ts`：内存 `Map` + `sessionStorage`，单条上限 6 000 字，键 `kimo_think_<msgId>`），`MessageItem` 用 `loadThinking(m.id)` 读回，渲染收起态。刷新后仍在，隐私模式/配额满时静默降级为"不显示"。

> 唯一一处非展示层改动：`src/lib/agent/piRunner.ts` 增加 `onThinking?` 选项 + `extractThinking()`，在 `thinking_delta` 时**纯透传**（不改 `content`、不改消息、不影响上下文）。若不允许，可整段回退，功能只在非 Agent 通道可用。

---

## 2. 正文回答（唯一主视觉）

| 项 | 规格 | 实现位置 |
| :--- | :--- | :--- |
| 字号 | 15px，受用户设置 `fontSizeCls`（sm/base/lg）调节，**不写死** | `MessageItem` 外层 class |
| 行高 | 1.75（15px → 26.25px） | `.chat-md { line-height: 1.75 }` |
| 段间距 | **0.75em**（约 11.25px，原 0.55em 偏挤） | `.chat-md p { margin: 0.75em 0 }` |
| 最大行宽 | **72ch ≈ 658px**（实测渲染宽 658.78px） | `max-w-[72ch]` |
| 颜色 | `fg`（12.67:1 / 暗色 `#efeee8`） | token |
| 列表 / 代码 / 引用 | 保持现有 `.chat-md` 规则；代码块 13px，不参与字号阶梯 | `index.css` |
| 段首缩进 | 无（中文长文也不缩进，靠段间距断句） | — |

**唯一性检查**：同一条消息内，只有正文使用 15px 且 `fg`；其余元素最大 13px 且弱于 `fg`。

---

## 3. 工具调用与状态（压缩为一行）

`AgentActivityCard.tsx` 从"卡片 + 圆形图标 + 标题 + 三点步骤 + 指标行 + 4 行活动列表"压缩为：

```
⟳ 搜索资料 · 关键词            › 检索 › 阅读 › 撰写     3 个来源   1.2k 字   完成
   │ ● 读取  知识库/产品.md
   │ ● 检索  bestdori live2d
   └ （仅执行中出现，最多 3 行，12px fg-faint，1px 左轨）
```

- **去掉卡片**：无 `border` / `bg-surface` / 圆角；整块只占 1 行 + 可选时间线，不会与正文抢边框视觉。
- 图标：12px 线性图标（`stroke 2`），`fg-faint`；错误态用 `warning-strong`（4.95:1），不再用琥珀色实心圆点。
- 状态文案：12px `fg-muted`，单行截断（`truncate`），查询词跟在后面。
- 阶段步骤：由"圆形步骤点 + 连接线"改为 `检索 › 阅读 › 撰写` 文本链，当前阶段 `fg-muted`、其余 `fg-faint`。
- 指标（来源数 / 字数 / 备注 / 完成）：同行 `fg-faint`，`gap-x-2`。
- **时间线只在 `running` 时出现**；完成后不复述活动明细（因此历史消息里工具痕迹天然收起）。
- 动作（打开 / 重新执行）：`h-6` 文字按钮，`hover:bg-sunken`，不再用胶囊描边。
- 骨架：2 条 `h-1.5` 灰条，仍走 `animate-pulse`（会被 reduced-motion 压缩）。

---

## 4. 引用与产物

| 元素 | 规格 | 说明 |
| :--- | :--- | :--- |
| 引用行 | `mt-2 border-t border-line/70 pt-1.5`，12px `fg-faint`，标签「参考」用 `fg-muted` | 用 1px 分隔线把它"挂"在正文尾部，而不是并列成第二段 |
| 引用条目 | 域名 + 标题，单行 `truncate`，hover 下划线；最多 4 条 | 与正文至少 2 个字号级差 |
| 产物 / 学习卡 | 卡片 `rounded-card border-line bg-surface`，标题 14px、描述 12px | 属于"次级内容块"，允许有边框，但字号阶梯严格低于正文 |
| 模型自写 `<details>` | 见 §5.3 | 模型自己包"思考/补充说明"时同样降级 |

---

## 5. 实现落点（组件与 props 映射）

### 5.1 新组件 `ThinkingBlock`

```tsx
<ThinkingBlock
  text={thinkingText ?? ""}     // 思考全文（缓存或 liveThink）
  streaming={thinkingStreaming} // 流式中：自动展开；结束：自动收起
  durationMs={thinkingMs}       // 头部「已思考 N 秒」
  defaultOpen={false}           // 可选：强制初始展开（默认跟随 streaming）
  className="mb-1.5"            // 与正文的间距
/>
```

### 5.2 `AIChat.tsx` 内的展示接线

| 位置 | 改动 |
| :--- | :--- |
| `MessageItem` props | 新增 `thinkingText?: string` / `thinkingMs?: number` / `thinkingStreaming?: boolean`（原始类型，保持 `memo` 稳定） |
| `MessageItem` 渲染 | 正文之前插入 `<ThinkingBlock>`，`mb-1.5`，与正文同列 |
| 消息列表 | `isStreamingThis` 时取 `liveThink`，否则 `loadThinking(m.id)` |
| 状态行位置 | 思考已到、正文未到时先渲染 `<ThinkingBlock streaming>`（`sm:pl-11` 对齐头像缩进） |
| 状态栏 | 保持 12px `fg-faint`（P0 已收敛） |

### 5.3 模型自写 `<details>` 的降级（纯 CSS）

`.chat-md details.chat-details` 从"卡片（surface-raised + 1px 边框 + 0.9em 半粗）"改为：

- 无背景、无圆角、无边框 → `border-left: 2px solid var(--color-line-strong)` + `padding-left: .7em`
- `summary`：12px / 500 / `fg-muted`，hover → `fg`；`▸` 用 `fg-faint`，展开时 `rotate(90deg)`
- 正文：13px / 1.7 / `fg-faint`，去掉原来的 `border-top` 分隔线

这样即使模型把"思考"写成 `<details>`，也会落进同一套层级。

---

## 6. 字体阶梯与间距总表

| 角色 | 字号 / 行高 | 字重 | 颜色 | 间距 |
| :--- | :--- | :--- | :--- | :--- |
| 页面/会话标题 | 20px / 1.35 | 600 | `fg` | 空态区 `pt-[14vh]` |
| **正文** | **15px / 26.25px** | 400 | `fg` | 段间距 0.75em；消息之间 20px（`sm:py-5`） |
| 正文内 h3/h4 | 16px / 1.4 | 600 | `fg` | 上下 0.8em |
| 代码块 | 13px / 1.6 | 400 mono | `--color-code-block` 底 | 上下 0.75em |
| 思考正文 | 13px / 22.1px | 400 | `fg-faint` | 左轨内边距 12px |
| 思考标题行 | 12px / 20px | 400 | `fg-muted` | 与正文间距 6px（`mb-1.5`） |
| 工具摘要 | 12px / 20px | 400 | `fg-muted` + `fg-faint` | `py-1`，时间线 `pl-2.5` |
| 引用行 | 12px / 16px | 400 | `fg-faint`（标签 `fg-muted`） | 上分隔线 `pt-1.5` |
| 消息元信息（时间/字数） | 12px / 16px | 400 | `fg-faint` | 8px |

**阶梯规则**：15 → 13 → 12，三级；**12px 为下限**（P0 已清零 <12px）。同一屏内不超过 3 个字号。

---

## 7. 移动端 / 暗色 / 可访问性 / 动效

| 维度 | 结论 |
| :--- | :--- |
| 移动端 | 与桌面同规格（15/13/12），只是容器内边距收窄；思考块不额外缩进，避免 390px 下正文过窄；长思考 `max-h-[40vh]` 内部滚动，不撑破消息卡 |
| 暗色 | `fg-faint` 暗色值 `#a3aba3`（6.93:1），`fg-muted` `#b4bcb4`（8.39:1）；思考与正文靠**明度**区分（正文 `#efeee8` vs 思考 `#a3aba3`），不靠透明度，暗色下仍可读 |
| 对比度 | 思考正文 4.90:1（浅）/ 6.93:1（暗），均 ≥ AA 4.5:1；不使用 `/70`、`/80` 透明度写法 |
| 键盘 | 思考头部 `aria-expanded`/`aria-controls`，Enter/Space 可切换，焦点环由全局 `focus-visible` 提供；工具卡动作按钮均为原生 `button` |
| 屏读 | 思考块 `role="group" aria-label="思考过程"`，摘要文案自带"已思考 N 秒 · M 字"，不逐字播报 |
| 动效 | 仅箭头旋转（`--dur-quick`）、工具图标 spin、骨架 pulse；全部只动 `transform/opacity`，被 `prefers-reduced-motion` 全局接管 |

---

## 8. 实测验证（Puppeteer + 本地假 SSE，含 reasoning_content）

| 断言 | 结果 |
| :--- | :--- |
| 思考结束后自动收起 | 头部 `aria-expanded="false"`，文案 `已思考 2 秒 · 122 字` ✅ |
| 正文规格 | `font-size 15px` / `line-height 26.25px` / 宽 `658.78px`(72ch) / 色 `rgb(44,46,43)` ✅ |
| 思考正文规格 | `13px` / `22.1px` / 色 `rgb(107,108,102)` = `fg-faint` ✅ |
| 页面 <12px 叶子文本 | **0** |
| 长思考截断 | >1 200 字时渲染前 1 200 字 + 「展开全部（还有 N 字）」 |
| 移动端 / 暗色 | 见 `docs/chat-hierarchy/05-thinking-mobile.png`、`04-thinking-dark.png` |

**检查**：`tsc -b` 通过 ｜ `lint` **0 error / 53 warning** ｜ `test` **56 文件 / 876 用例全绿** ｜ `build` 通过
**体积**：`index.js` 887.05 → **890.95 kB**（gzip 290.60 → **291.44，+0.84 kB**）；CSS 113.91 → 113.61 kB（−0.30，details 卡片样式被删）

---

## 9. 边界与后续

- 未改消息数据结构（`Message` / 会话持久化 schema 不变），未改检索/生成/重试逻辑。
- BlockNote 内嵌样式、`public/lib/live2d*.min.js`、锁定依赖均未触碰；P1/P2 其他项未动。
- 若允许改业务层，建议后续把「思考」正式落到消息结构（`Message.reasoning`），可去掉 `thinkingCache` 这层旁路；当前实现是为满足"不动数据结构"的约束。
- 顶部「Live2D 自动建档」这类后台任务会临时禁用输入区，属于既有行为，未在本任务范围内调整。
