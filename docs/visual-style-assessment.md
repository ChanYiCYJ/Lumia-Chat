# LumiaChat 视觉风格迁移评估（参照 ToneNote / Tone UI v1.1）

> 评估对象：ToneNote（`realchendahuang/tonenote`，Tone UI `TN-BRAND-111` v1.1）作为视觉参照
> 被评估对象：LumiaChat（React 19 + Vite 8 + TS 6 + Mantine 9 + BlockNote 0.53 + Tailwind 4）
> 评估人：视觉设计工程师 ｜ 结论面向设计决策，落地由前端开发执行

---

## 0. 结论（先给判断）

**局部换。换"规则与 token 层"，不换"组件库层"，不动品牌色相与 Live2D 舞台布局。**

三条支撑事实（详见第 3、4 节）：

1. **色板层几乎已经重合**：LumiaChat 的 `bg #f7f6f2 / surface #fffdf9 / line #e7e4db / fg #2c2e2b` 与 Tone UI 的 Radix Sand `#f7f7f5 / #ffffff / #e6e6e1 / #1a1a17` 只差明度与冷暖的极小偏移（同温暖中性、同 1px hairline 逻辑）。**"换一套配色"的边际收益接近于零**，用户不可辨。
2. **真正的差距在规则层与交付层**，而且是可量化的缺陷：
   - `text-[<12px]` 出现 **246 次**（Tone UI 硬性 12px 下限）；
   - `text-fg-muted` 使用 **306 次**，其对比度 `#7c7e77 on #f7f6f2` = **3.80:1**（AA 需 4.5:1），叠加 10–11px 字号属于双重不达标；
   - 表单边框用装饰色 `--color-line`（**1.18:1**），Tone UI 明确把 `border` 与 `border-control`（3.10:1）解耦，此处不满足 WCAG 1.4.11 的 3:1；
   - 组件惯例冲突：sunken 灰槽 segmented、11px 大写 eyebrow、6 色徽标、20px 卡片与 26px sheet 混用、14 种 z-index、pulse 状态点。
3. **成本结构决定了必须"局部"**：Tone UI 的完整收益绑定 `@base-ui/react + motion/react + lucide-react` 与 110 个原子组件；而 LumiaChat 主包已 **883 kB（gzip 289 kB）**、BlockNote chunk **935 kB**。引入其组件库与体积约束直接冲突，但**其 token/规则是纯 CSS，零依赖**。

### 判定矩阵

| 模块 | 现状偏离度 | 可感知收益 | 迁移成本 | 风险 | 判断 | 批次 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 对话 | 中低 | **高**（主路径，占屏 90%） | 低（1 个主文件 + 全局样式） | 低 | **局部换** | P0 |
| 设置页 | **高** | **高**（信任面 + "AI 味"主要来源） | 中（`ui.tsx` 原语 + 5 处调用点） | 中低 | **局部换**（强冲突必改） | P0 |
| Agent 面板 | 中 | 中 | 中低（1 个文件） | 低 | **局部换** | P1 |
| 知识库 | 中 | 中高（长文阅读面） | 中（外壳 + 编辑器受限覆盖） | 中（BlockNote） | **局部换（受限）** | P1 |
| 学习 / 间隔复习 | 中 | 中 | 低（2 个文件） | 低 | **局部换（受限）** | P2 |
| MCP 配置 | 高（但当前不可见） | 极低 | 低 | 低 | **不换**（维持现状） | 观察 |
| Live2D 舞台 | 低（自有语言成立） | 低 | 低～中 | **中高**（canvas 合成层） | **不换布局，仅外壳对齐** | P2 |

### 一句话给决策者

> 如果目标是"看起来更像 ToneNote"——**不必要**，色板已经同温，投入产出比极低。
> 如果目标是"去掉 AI 味、修掉可读性硬伤、让 7 个面共享一套可判定的规则"——**必要，但应分批做，且只做规则层**。

### 0.1 增补（组件库/动效库放开之后，结论已复核）

需求方随后放开了「引入组件库与动效库」的限制。本文档第 3 节所依据的"体积决定不能上组件库"因此需要重新论证，结论是**仍然不引入，但理由从"零依赖原则"换成了实测数据**：

| 候选 | 实测净增量（gzip，8 个原语） | 判定 |
| :--- | ---: | :--- |
| Radix Primitives | +42.3 kB | 最便宜，仍占首屏预算 15% |
| React Aria / Ark UI | +65.8 / +65.9 kB | 否 |
| Base UI 1.9.0 | +70.5 kB | **P1 条件引入**（仅 Select/Popover/Combobox，且必须懒加载分包） |
| Mantine（复用已装） | +74.2 kB JS **+39.3 kB CSS** | 否（且会形成第二套主题源） |
| `motion/react` 15 | +37.6 kB | 否（现有 keyframes 已覆盖） |
| `@formkit/auto-animate` | +3.6 kB | P1 可选 |
| 现方案（`ui.tsx` + `@theme` 改规则） | **+1.48 kB** | **P0 采用** |

执行方案、token 规格、逐屏规格、P0 试点结果见 [visual-p0-execution-plan.md](./visual-p0-execution-plan.md)。
因此本文档第 3.3 节末行"决定了不能上组件库"应读作"**决定了组件库只能按需、分包、且永远不进首屏**"。

---

## 1. 评估方法与证据来源

| 项目 | 做法 |
| :--- | :--- |
| 参照侧 | `git clone` ToneNote 全仓（41 MB），读 `registry/systems/brands/tone/DESIGN.md`（294 行 RFC 2119 规范）、`packages/tokens/src/schema/{palettes,geometry,motion,elevation,glass}.ts`、`packages/css/*`、`registry/.../modules/{ai,blocks,primitives}.tsx`（AI 与知识库的 L3/L4 参考实现）、`docs/assets/preview-*.png` |
| 现状侧 | 读 `src/index.css`（1570 行 token 层）、`src/components/*.tsx`（29 文件 / 16 275 行）、`src/lib/theme.tsx`、`ui.tsx`；`npm ci` → `npm run build` 取真实体积；`vite dev` + puppeteer 截 1440×900 明/暗与 390×844 移动 |
| 量化 | 字号/类名出现次数统计、WCAG 2.1 对比度计算、构建产物体积、z-index 取值分布 |
| 边界声明 | ToneNote 是**设计系统 + 文档站**，不是同类产品：**没有 Live2D、没有间隔复习、没有 MCP 配置界面**。因此这三项只能借"规则"，不能借"布局"，第 5 节的判断以此为前提。 |

---

## 2. ToneNote 的视觉语言解剖

### 2.1 八个维度

| 维度 | Tone UI v1.1 的明确约束 |
| :--- | :--- |
| **布局结构** | 产品面 **90% 不透明中性画布**；页面主标题 ≤ `text-2xl`；首屏直接放真实工作数据（1440×900 首屏禁止放营销口号）；侧栏用垂直导航 `.tone-nav-item-active`，主区内容列宽 **740 px**（`ToneChatThread`）/ 文档面 `40ic`；次级详情用 `ToneSheet` 侧滑而非堆小卡片 |
| **色彩与层级** | **90/9/1**：90% Radix Sand 中性底，9% 墨色文字/描边，1% 品牌触点。默认 accent 是**纯墨**（Light `#1a1a17` / Dark `#eeeeec`，AAA ≥16:1）。文字分 4 阶：`ink 16.26 / ink-secondary 11.7 / ink-muted 7.65 / ink-faint 5.70`。语义色**只用于异常信号**（1.5px 图标 + 墨），日常状态用单色 + 图标；明令禁止 pastel 徽标底色、状态圆点、紫色 AI 光晕 |
| **字体** | `Instrument Sans`（display）+ `Inter v4.1 opsz`（sans）+ 自托管 CJK（MiSans VF 默认）+ `IBM Plex Mono`；**权重只用 400/500/600**；**硬性 12px 下限**；正文 **15px**；行高 EN 1.62 / ZH 1.76–1.82；数字用 `tabular-nums`，正文不用 |
| **组件形态** | 按钮**只有 6 个变体**（primary/secondary/ghost/destructive/link/accent），`secondary` 是唯一中性次按钮；13 类输入统一"凹陷 trough"；横向切换**只有一种**（零槽液滴玻璃胶囊），灰槽、下划线 tab 全部退役；卡片 `16px + shadow-card + 暗色 1px 顶高光`；徽标无底无框、只带 1.5px 图标；表格零斑马纹、零竖线 |
| **圆角与几何** | 阶梯 **6 / 10 / 16 / 22 / pill**；卡片 16 vs 浮层 22；同心规则 `R_inner = max(2, R_outer − padding)`；G² 连续曲率 `corner-shape: superellipse(1.75)`（Chromium 139+ 原生，其他浏览器需 SVG path 保真） |
| **动效** | 时长阶梯 75→440 ms，常规 UI **≤250 ms**，退出比进入快 30–40%；按压**非对称** 90 ms 进 / 230 ms 出；卡片/浮层用弹簧；`reduced` 与 `instant` 两档降级（0 ms 真值，不用 0.01 ms hack）；列表键盘高亮 0 ms |
| **明暗模式** | Light `#f7f7f5` 抬 `#ffffff` 卡片；Dark `#111110` 底 + `#191918` 面 + `#222220` 舞台，叠加 **1px 顶高光**（`inset 0 1px 0 rgba(255,255,255,.055)`）；暗色严格单调递进 `bg < recessed ≤ subtle < surface < popover ≤ stage` |
| **信息密度** | 每页**只允许一档**：`compact` 控件 30 / 行 6 / 卡片内边距 14；`default` 36 / 10 / 20；`spacious` 44 / 14 / 24 |
| **图标** | 统一 `lucide-react` + `1.5px` 光学描边，5 个尺寸（12/14/16/20/24），自定义 SVG 必须 24 格 + 2px 内缩 |
| **玻璃** | **仅 3 个 overlay 原语**（sticky bar / floating / active pill）；卡片、输入、AI 工作区**永不做玻璃**；有 `solid` / `prefers-*` / `forced-colors` 自动降级 |
| **文案语气** | 禁止 ALL-CAPS 微 eyebrow、禁止解释性副标题（"在这里管理你的设置"）、禁止 emoji；要求"把形容词翻译成可观测的设计决定"（"克制"= ≤1% 强调色 + 无彩色状态块 + ≤250 ms） |

### 2.2 最接近 LumiaChat 的三个 L4 参考块

- `ToneAiWorkspaceBlock`：左线程栏（`nav-item-active`）+ 主会话列（740px）+ **顶部状态胶囊**（可展开看 tool trace 用时）+ 推理面板 + 回复正文包在 `radius-xl` 的 surface 卡内 + 底部 composer。→ 对应"对话 + Agent 面板"。
- `ToneKnowledgeDocsBlock`：DocTree + DocumentHeader + 选区工具条 + slash menu。→ 对应"知识库"。
- `ToneSettingsWorkspaceBlock`：分组行 + 36px 控件 + 无 eyebrow 的分区标题。→ 对应"设置页"。

---

## 3. LumiaChat 现状（同维度 + 体检）

### 3.1 结构事实

- 状态/主题只有 `src/lib/theme.tsx`（auto/light/dark 三态，`html.dark`），**全站无 MantineProvider**；`@mantine/core` 仅由 `@blocknote/mantine` 内部 `BlockNoteView` 自建 Provider 使用（见 `node_modules/@blocknote/mantine/src/BlockNoteView.tsx:107`）。
  → **不存在"改 Mantine 主题换肤"这条路**，所谓"Mantine 9"在本项目里只是 BlockNote 的视图皮肤。
- 唯一设计 token 源是 `src/index.css` 的 `@theme`（17 个语义色 + 5 个圆角 + 3 个阴影 + 动效令牌），外加一层"旧调色板兼容层"把 Tailwind `gray/blue/indigo/violet/sky/emerald/amber/red` 整族重映射到灰绿/暖沙。
  → **换 token 值会一次性影响 449 处旧色阶类（其中 `gray-*` 348 处）**，这是最大的隐性杠杆，也是最大的回归面。
- 组件规模：`AIChat.tsx` 6533 行、`AgentPanel.tsx` 1601 行、其余 29 个文件；**108 个内联 `<svg>`**（stroke 1.7/2 混用），无图标系统、无动画库。

### 3.2 Token 对照

| 角色 | LumiaChat | Tone UI（Sand） | 差异性质 |
| :--- | :--- | :--- | :--- |
| 画布 | `#f7f6f2` | `#f7f7f5` | 几乎相同（ΔL < 1） |
| 卡片 | `#fffdf9` | `#ffffff` | 几乎相同 |
| 描边 | `#e7e4db`（1.18:1） | `#e6e6e1`（1.17:1） | 相同；但 Tone 另有 `border-control #8f8d86`（3.10:1） |
| 正文 | `#2c2e2b`（12.67:1） | `#1a1a17`（16.26:1） | Tone 更黑，但均达标 |
| 弱化文字 | `#7c7e77`（**3.80:1**） | 3 阶：`#504f4a` 7.65 / `#63625d` 5.70 | **语义缺失**：只有 1 档 muted |
| 强调 | `#657561` on `#e2e9e0` = **3.97:1** | 纯墨 / 语义色仅异常 | 强调色承载了过多日常语义 |
| 品牌 | `#243b32` 深林绿（CTA 实心） | 纯墨 CTA | 品牌选择差异（非缺陷） |
| 圆角 | 8 / 12 / **20** / **26** / pill | 6 / 10 / **16** / **22** / pill | 整体大 1 档，且无同心规则 |
| 暗色 | `#1c211e` / `#232926` | `#111110` / `#191918` | Lumia 偏灰绿、亮度更高；无 1px 顶高光 |

### 3.3 量化体检（本次实测）

| 指标 | 实测 | 阈值 | 结论 |
| :--- | :--- | :--- | :--- |
| `<12px` 字号实例 | **246**（11px×126、10px×73、9px×16…） | Tone 12px 硬下限 | 不达标 |
| `text-fg-muted` 实例 | **306**，对比度 3.80–4.05:1 | AA 4.5:1 | 不达标（且多为小字） |
| 输入框边界对比 | 1.18:1（`--color-line`） | 1.4.11 需 3:1 | 不达标 |
| 语义色滥用 | 6 色 Badge、4 色评级、pulse 状态点 | 语义色仅用于异常 | 偏"AI 味" |
| z-index 取值 | 0/10/20/30/50/60/70/71/80/81/95/97/100/110 | 建议 7 档阶梯 | 分层不可推理 |
| 图标 | 108 个内联 SVG，stroke 1.7/2 | 1.5px 统一 | 光学不一致 |
| 字号基准 | 16px，正文 15px（`fontSizeCls` 默认 `text-[15px]`） | 15px | **已达标，无需改** |
| 主包体积 | index 883 kB / gzip 289 kB；BlockNote 935 kB / 278 kB；CSS 112 kB / 20 kB（编辑器 CSS 另 252 kB） | 关注体积 | 决定了"不能上组件库" |

现有视觉资产中**已经很好、应当保留**的部分：

- `src/index.css` 的语义 token 命名（`bg/surface/sunken/line/fg/accent`）与"组件只引用变量"的约定；
- 动效令牌（`--dur-quick/base/slow` + 2 条缓动）与 19 个 keyframes（基本只动 `transform/opacity`），已有 `prefers-reduced-motion` 全局降级；
- 顶栏 `bg-surface/80 + backdrop-blur-md`——这恰好等价于 Tone 的 `.tone-glass-bar`（唯一合法的 sticky bar 玻璃用法）；
- 用户气泡的非对称圆角（`rounded-[20px] rounded-br-md`）与助手 `max-w-[72ch]`：这是对话可读性的正确决策，**不应为对齐 Tone 的对称 22px 气泡而牺牲**；
- 移动端安全区工具类（`.pt-safe/.pb-safe`）与 `visualViewport` 处理，比 Tone 文档里的 safe-area 约定更落地。

---

## 4. 差距归因：为什么"换风格"的收益不在色板

把差异拆成三层，收益与成本完全不同：

| 层 | 现状重合度 | 用户可感知收益 | 迁移成本 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **A. 色板 / 明暗值** | ~85% | **≈0**（ΔE 极小） | 低但回归面大（449 处旧色阶 + 348 处 gray 被重映射） | **不做"换色"**，只补 2 个缺失角色（faint ink、border-control）并修对比度 |
| **B. 规则 / 组件惯例** | ~40% | **高**（12px 下限、单色 CTA、无 eyebrow、无 pastel 徽标、圆角阶梯、密度档、z 阶梯、1.5px 图标） | 中（集中改 `ui.tsx` + `index.css` + 5 个高频页面） | **主战场** |
| **C. 交付层（字体/图标/合规）** | ~20% | 中高（字体是"AI 味"的第二来源；Google Fonts 外链在境内不可靠） | 中（自托管 Latin 子集 + 系统中文栈；图标保持内联但统一 1.5px） | **做**，但不引入 lucide 依赖 |

这张表就是"必要性"的答案：**换皮不必要，换规则必要**。

---

## 5. 逐项判断

> 统一模板：现状 → 可迁移点 → 收益 → 成本 → 风险与约束 → 判断 → 落地清单（尺寸/状态/动效/边界）。
> 所有条目**只描述设计决定**，实现交前端；涉及 vendored 产物（`public/lib/live2d*.min.js`）与锁定依赖（`@earendil-works/pi-agent-core@1.5.2`、BlockNote 0.53）一律不动。

### 5.1 对话（`AIChat.tsx`：顶栏 / 消息流 / 输入区 / 状态栏）

- **现状**：顶栏 = 汉堡 + 品牌 + Agent 入口（`bg-surface/80` + blur）；消息列 `max-w-3xl`（768px）；用户气泡 `rounded-[20px] rounded-br-md bg-accent-soft`；助手无容器、正文 15px；型号/模式/token 状态栏 `text-[10.5px] text-fg-muted/80`；错误态直接 dump 接口 JSON（实测：401 原文 + `request_id` 全屏裸露）。
- **可迁移点**：`ToneChatThread` 的 740px 内容列、助手正文不加气泡、系统消息居中浅底、footer 操作 chrome-less（单色 icon，无胶囊底）、流式状态行只保留 spinner + 一句事实。
- **收益**：**高**。对话是唯一 100% 时长的界面；12px 下限 + 对比度修复直接把"小字糊"变成"读得清"，这是本项目的最大体感差。
- **成本**：**低**。改动集中在 `AIChat.tsx` 的消息区（约 596–1000 行）与 `index.css` 的 `.chat-md` / `.markdown-body`；不涉及数据层。
- **风险与约束**：
  - 字号受设置项 `fontSizeCls`（sm/base/lg）影响，**不能把 15px 写死**；提升的应是"元信息/状态栏"的 10–11px，而非正文；
  - `.chat-md` 与 `.markdown-body` 是两套排版（18px 文章版 / 紧凑版），改一处必须同步；
  - 正文列宽改 740px 会与 `max-w-3xl`（768px）冲突，需只作用于助手正文容器，避免影响输入区对齐。
- **判断：局部换（P0）**
- **落地清单**：
  1. 状态栏 `10.5px → 12px`；`fg-muted/80 → ink-muted`（对比度 3.8→7.6），分隔符从 `gray-300/600` 改 `line-strong`；
  2. 消息元信息（时间、token、反馈计数）统一 12px，禁止 `text-[9px]`/`[10px]`；
  3. 错误态改为结构化块：`1.5px` 警示图标 + 一行事实（"鉴权失败：API Key 无效"）+ 「打开设置 / 重试」两个动作；**禁止把 JSON 喂给用户**（属于可用性修复，与风格无关但同一片改动）；
  4. 助手正文容器宽度 `min(72ch, 740px)`；用户气泡保留非对称圆角与 `accent-soft`，仅补 `1px line` 描边以保证暗色下边界成立；
  5. 空态建议胶囊统一 32px 高 / 12px 字（现 `text-[13px]` 可保留）；
  6. 保留 `stream-caret` 与现有 `fadeUp`；**不替换**为 Tone 的 shimmer 文本（收益低、需新增动画）；
  7. **不做**：不引入 `motion/react` 的进入动画，不改气泡对称圆角。

### 5.2 设置页（`SettingsTab.tsx` + `ui.tsx` 原语 + `LocalApiForm/NotionForm/ChatPreferences`）

- **现状**：分区标题 `text-[11px] uppercase tracking-[0.06em]`（`SectionTitle`）与表单标签同款大写（`Field`）；居中 `max-w-3xl` 单列；开关 20×36（`h-5 w-9`）；输入框 `border-line`（1.18:1）；说明文字 `text-[11px]`。
- **可迁移点**：Tone 明令禁止 ALL-CAPS 微 eyebrow 与"解释性副标题"；设置行 = 14/500 主标签 + 12 次级说明，控件 36px，开关 40×22，分组间距 24px（`space-y-6` 已符合）。
- **收益**：**高**。设置页是"信任面"，也是当前"AI 味"最集中的地方（大写 eyebrow 是典型的模板化信号）；同时顺手修掉表单边界 3:1 不达标。
- **成本**：**中**。杠杆点是 `ui.tsx` 的 `SectionTitle / Field / Switch / inputCls / SegmentedControl`，改一处扩散到 5 个页面；`SettingsTab` 595 行需逐段复核。
- **风险与约束**：
  - `SectionTitle`/`Field` 是共用 API，语义结构变化（标题去掉 uppercase、加可选 desc）会引起 5 个调用点的排版回流；
  - `SHOW_INTEGRATIONS = false`（`SettingsTab.tsx:23`）说明"插件与 MCP"当前不展示，改样式时不要顺手打开；
  - 搜索模式 `SegmentedControl` 与 Agent 面板 tab 是两套实现，**不要合并**（合并属重构，超出本次范围）。
- **判断：局部换（P0，强规则冲突必改）**
- **落地清单**：
  1. `SectionTitle` → 13px / 500 / `ink-secondary` / 正常大小写，删除 uppercase 与 tracking；可选 `desc` 12px；
  2. `Field` 标签同规则（11px 大写 → 13px 正常），hint 12px；
  3. `Switch` 20×36 → **40×22**（thumb 18，travel 18），保持 200 ms 过渡；
  4. `inputCls` 边界改 `border-control`（3:1），focus 保留 accent 环；禁用态用 `sunken`；
  5. 区块间距 24px、行内 8–10px（= Tone `default` 密度），不引入三档切换；
  6. 按钮：主操作仍是 `bg-brand`（品牌保留），次操作用 `ghostBtn`；**不为对齐 Tone 的纯墨 CTA 而放弃品牌绿**（有意偏离，见 §8）。

### 5.3 Agent 面板（`AgentPanel.tsx` / `AgentActivityCard.tsx` / `ArtifactList` / `ArtifactDetail`）

- **现状**：桌面端 `m-2` 的 20px 卡片 + `shadow-soft`；tab 为 `bg-sunken p-0.5` 灰槽 + 白块 active（Tone 明确退役的"灰槽"形态）；产物列表/详情大量 10–11px；工具卡 `rounded-card` + `text-[10px]` 元信息 + `animate-pulse` 状态点；产物详情正文被 `.kimo-artifact` 压到 13px。
- **可迁移点**：横向切换只留一种形态（无槽 + 选中态 ink/`bg-selected`）；工具卡改用 1.5px 线性图标表达状态（运行/成功/失败），禁止 pulse 圆点；`ToneToolCallCard` 的单色层级（标题 14/500、参数 12 mono、结果区 13）。
- **收益**：中。Agent 面板是"过程可见性"的载体，信息密度本来就该高，但当前是"小字堆叠"而非"分层"——改成 12px 下限 + 3 级层级后，可读性提升明显。
- **成本**：中低。1 个 1601 行文件为主，`memo` 组件只改类名，不动 props 结构。
- **风险与约束**：
  - 面板内嵌 Live2D tab 与 `Live2DStage` 的容器尺寸耦合（`m-2` + `flex-1`），改圆角/外边距必须回归测 canvas 尺寸；
  - 桌面/移动双实例共用组件，改动需两端各验一次；
  - 面板宽度可拖拽（`agentWidth`），任何固定列宽（如 740px）不能写进面板内部。
- **判断：局部换（P1）**
- **落地清单**：
  1. tab 去灰槽：无槽背景，active `bg-sunken + fg + 500`，inactive `ink-secondary`；**不引入**液滴玻璃（见 §8）；
  2. 面板 `rounded-card(20) → 16`、`shadow-soft → shadow-card`；移动端 bottom sheet `26 → 22`；
  3. 工具卡：状态点 → 1.5px 图标（运行中 spinner / 成功 check / 失败 x），失败才用 `danger`；元信息 10px → 12px；
  4. 产物详情正文 13px 保留（面板内窄栏，属"组件级例外"，需在样式表注释里写明理由），但行高 1.75 与段距对齐正文规则；
  5. 列表行高统一 34px，操作按钮命中区 ≥32px。

### 5.4 知识库（`KbPageTree` / `KbBlockEditor` / `KbPicker` / `KbInsightPanel`）

- **现状**：页面树是手写 CSS 组件（`.kimo-kb-tree`，13px、34px 行高、active 左侧 3px 竖条 + `accent-soft`、拖拽落点用 inset shadow）——**这套已经非常接近 Tone 的 `nav-item-active`**；编辑器用 BlockNote 0.53（`@blocknote/mantine`），仅通过 `theme="light|dark"` + `.kimo-block-editor` 覆盖字号/标题/占位色；正文 14px/1.7；`KbPicker` 移动端 `rounded-t-[24px]`、桌面 `rounded-[18px]`。
- **可迁移点**：树保持现状（只把 3px 竖条与选中底做成 token 引用）；编辑器正文 14 → 15px、行高 1.7 → 1.75，边界/圆角对齐 16px 阶梯；`KbInsightPanel` 的 10px 盲区升到 12px。
- **收益**：中高。知识库是长文阅读面，1px 字号与行高的差别在连续阅读里可感知；树已经达标，属于"低成本一致性"。
- **成本**：中。外壳（tree/insight/picker）是纯 CSS 改值；编辑器只能"受限覆盖"。
- **风险与约束（关键）**：
  - **BlockNote 0.53 内部自带 Mantine CSS 变量与 252 kB 样式**，`BlockNoteView` 在组件内部创建 `MantineProvider`，**没有全局 Mantine 主题可调**——想"通过 Mantine 主题换肤"在此项目不成立，只能走 `theme` 对象 + 自建 `.kimo-block-editor` 覆盖；
  - 深改 `.bn-*` 内部结构属于与上游样式打架，**禁止**；只允许覆盖：正文字号/行高、标题字阶、caret 色、占位色、容器 padding；
  - `KbPicker.test.tsx` 直接断言 `rounded-t-[24px]` 与 `rounded-[18px]`（第 85、144 行）→ **改圆角必须同步改测试**，这是已知回归点；
  - 编辑器 `theme` 只接受 `"light" | "dark" | Theme`，暗色切换必须继续跟随 `useTheme()`，否则出现"页面暗、编辑器亮"。
- **判断：局部换（P1，编辑器受限）**
- **落地清单**：
  1. 树：保留 3px 选中竖条（等价 `nav-item-active`），行高 34、字号 13 不动；hover 用 `sunken`、拖放指示继续用 inset shadow（比描边更稳）；
  2. 编辑器：正文 14 → 15px、行高 1.75、`caret-color` 用 `accent`；标题 h1/h2/h3 字阶按 1.4/1.2/1.05rem 保持；
  3. `KbInsightPanel`：10px → 12px；搜索框高度 28 → 32px；
  4. `KbPicker`：圆角维持现值（收益 < 测试改动成本），仅把 12px 以下文案提上来；
  5. **不做**：不替换编辑器、不升级 BlockNote、不引入第二套编辑器主题。

### 5.5 学习 / 间隔复习（`StudyWorkspace` / `ReviewSession` / `LearningCard` / `StudyChatCard`）

- **现状**：复习卡嵌在对话流内（`rounded-control` 面板 + 4 键 `grid-cols-4`）；评级按钮用 4 种语义色（`danger / amber / emerald / sky`）+ 9px 间隔数字；卡片正面 13px、背面 12.5px；学习页头部 11px 说明；「复习 3 次 · 遗忘 1」10px。
- **可迁移点**：Tone 无 SRS 先例 → 只能借三条规则：12px 下限、控件 ≥36px（`default`）、**禁止仅用色相编码**（需叠加图标/文字/顺序）。评级按钮的"忘记/模糊/记住/简单"本身是有序语义，可用"单色 + 权重点/图标"表达，颜色只保留 `danger` 一处。
- **收益**：中。直接关系到触屏误触率（当前 9px 数字 + 小内边距）与"复习疲劳"时的可读性。
- **成本**：低。2 个文件，纯样式 + 一处色彩收敛。
- **风险与约束**：
  - 卡片宽度受聊天气泡列约束（72ch / 768px），4 个按钮在 390px 移动端每格约 80px，字号提升需同步减内容（把"复习次数/遗忘次数"降级为 12px 单行或 title tooltip），**不能靠缩字号解决拥挤**；
  - 评级半衰期/间隔文案来自 `lib/srs`（FSRS-5），**只改呈现不改文案语义**；
  - 复习事件会触发 Live2D 表情（`emitAvatarEvent("review-*")`），改布局不得改变事件触发顺序。
- **判断：局部换（P2，受限）**
- **落地清单**：
  1. 评级按钮 `min-h-9`（36px），标签 12px/500，间隔数字 12px/tabular，禁用 9px；
  2. 颜色收敛：`忘记` 保留 `danger`，其余三档用 `ink-secondary`，靠文字与间距区分（有序性由位置表达）；
  3. 卡片正面 14px、背面 13px，行高 1.7；
  4. 头部统计（待复习数、卡片数）12px/tabular，删除 11px 说明句（Tone 的"删解释性副标题"规则）。

### 5.6 MCP 配置（`McpSettings.tsx`）

- **现状**：**当前不展示**（`SettingsTab.tsx:23` `SHOW_INTEGRATIONS = false`，注释写明"按需求隐藏，实现保留"）；实现内文案 9–10px、字段密集、危险按钮实心 `bg-danger`。
- **可迁移点**：Tone 的"单列字段 + 36px 控件 + 12px 说明"；危险操作走 `destructive` 变体但**不是**实心红块（Tone 只在异常信号用色）。
- **收益**：**≈0（不可见）**。为不可见面做风格迁移没有任何用户价值。
- **成本**：低（单文件），但机会成本高（同样的工时放到对话/设置页收益高一个量级）。
- **风险与约束**：一旦打开，MCP 表单会直接暴露 9px 字号与 1.18:1 边框，届时应作为"新面"按 P0 标准一次做到位，而不是补丁式对齐。
- **判断：不换（维持现状）**；仅在"重新上架"时按 §5.2 的字段规范一次性落地。

### 5.7 Live2D 舞台（`Live2DStage` / `Live2DBackground` / `Live2DLoading`）

- **现状**：
  - 面板内：`m-2` + `rounded-card` + `border-line/60` + `bg-gradient-to-b from-surface via-sunken to-sunken`，底部悬浮"换角色"胶囊与向上弹出的 opaque 面板（`rounded-card bg-surface`）；
  - 移动沉浸：`Live2DBackground` 占 `z-0` 独立主视觉区，消息区 `z-10`、顶栏 `z-10`、Agent 面板 `fixed z-50`、机器人菜单 `z-[70]/[71]`、另有 `z-[80..110]` 若干；
  - 加载态：`kbreathe` 呼吸 + `$ loading …` 等宽字体彩蛋。
- **可迁移点**：只有外壳与规则，**没有布局先例**（Tone 无 canvas/角色场景）：舞台容器圆角 16、描边用 `border`（非 60% 透明）、暗色加 1px 顶高光、控件 chrome-less、文案 12px、z-index 收敛为 7 档阶梯。
- **收益**：低。舞台的视觉主角是角色本身，UI 越少越好——当前"卡片 + 渐变 + 悬浮胶囊"的结构已是合理答案，改造空间只在边缘。
- **成本**：低（外壳）～中（z 阶梯梳理：14 个取值散布在 5 个文件）。
- **风险与约束（高危区）**：
  - canvas 上方**禁止** `backdrop-filter` / 半透明玻璃面板：会新增合成层，直接冲击 60fps，且角色为浅色人物时玻璃会吃掉对比；
  - `visualViewport` 高度绑定、`touch-none` 手势、`attach/detach` 单例（`live2dCore`）都不能动，改容器 padding/圆角要回归"键盘弹起不裁切"；
  - 不改 `public/lib/live2d*.min.js` 与 `pixi 6`；
  - 角色着装/发色不受 UI 色板约束——**不要**为了色彩统一去调 Live2D 材质或加色调滤镜。
- **判断：不换布局，仅外壳对齐（P2）**
- **落地清单**：
  1. 舞台卡片：`rounded-card(20) → 16`、`border-line/60 → border-line`、暗色加 `inset 0 1px 0 rgba(255,255,255,.05)`；
  2. 悬浮胶囊与下拉面板：控件 32px 命中区、文案 ≥12px、面板保持**不透明** `bg-surface`；
  3. 加载态文案 12px，保留 `kbreathe`（已有 reduced-motion 兜底）；
  4. z 阶梯常量化：`stage 0 / content 10 / header 20 / dock 30 / panel 40 / overlay 50 / popover 60 / toast 70`，把 `z-[80..110]` 收敛进阶梯（纯 class 替换，不动逻辑）；
  5. **不做**：玻璃舞台、角色描边光、彩色调色。

---

## 6. 迁移成本与风险台账

| 项 | 结论 |
| :--- | :--- |
| **新增依赖** | **0**。不引入 `@base-ui/react` / `motion/react` / `lucide-react`（后者若引入可把 108 个内联 SVG 收敛，但会增加 tree-shaken 体积与构建面，建议保留内联、只把 stroke 统一 1.5） |
| **包体积影响** | CSS 预计 **+6～10 kB**（新增 faint ink、border-control、z 阶梯、密度常量与少量工具类），gzip 后 +1.5～2.5 kB；主 JS 包**不变**（883 kB 不动） |
| **杠杆文件** | `src/index.css`（token + 规则）、`src/components/ui.tsx`（Badge/SectionTitle/Field/Switch/inputCls/SegmentedControl）——两者覆盖 29 个组件中的绝大多数样式来源 |
| **回归面** | 旧色阶兼容层（449 处）+ `gray-*`（348 处）会随 token 改值被动变化；`amber/emerald/sky` 仍承载语义（警告/成功/浏览），改值需逐个确认 |
| **已知测试回归点** | `src/components/__tests__/KbPicker.test.tsx` 断言 `rounded-t-[24px]` / `rounded-[18px]` → 若动 KbPicker 圆角必须同步改测试 |
| **必须保持不变** | `npm run lint` / `npm run build` / `npm test`（69 文件 / 1041 用例）全绿；Live2D runtime、`pi-agent-core@1.5.2`、BlockNote 0.53 版本 |
| **最大风险** | ① BlockNote 编辑器被过度覆盖导致输入法/选区样式异常；② Live2D canvas 被玻璃/模糊污染导致掉帧；③ 一次性改 token 值导致暗色下对比反转（暗色 `fg-muted` 目前 6.29:1 是达标的，别为了"统一"把它调低） |

---

## 7. 执行批次与验收

### P0（1 个迭代内可完成，收益最大）

1. `index.css` 补齐 token 角色：`--color-ink-faint`、`--color-border-control`、z 阶梯常量、`--dur-press-in/out`；修 `fg-muted`（3.80 → ≥4.5）与 `accent/accent-soft`（3.97 → ≥4.5）。
2. 对话：12px 下限 + 状态栏/元信息 + 结构化错误态（§5.1）。
3. 设置页：去 uppercase eyebrow、Switch 40×22、输入边界 3:1（§5.2）。
4. `ui.tsx` 原语同步（`SectionTitle / Field / Switch / inputCls`）。

**验收（可脚本化）**

- `grep -rE "text-\[(9|10|11)(\.[0-9])?px\]" src/components` 结果为 0（或仅剩登记在案的组件级例外）；
- 对比度脚本：`fg-muted` ≥4.5、`accent on accent-soft` ≥4.5、表单边界 ≥3.0（明/暗各一次）；
- 圆角取值集合 ⊆ {6, 10, 16, 22, pill}（允许 sheet 22）；
- `npm run lint && npm run build && npm test` 全绿。

### P1（紧随其后）

5. Agent 面板：去灰槽 tab、工具卡状态图标化、面板 16px（§5.3）。
6. 知识库：树微调 + 编辑器 15px/1.75 受限覆盖 + Insight 12px（§5.4）。

**验收**：Agent 面板桌面/移动双端截图对比；BlockNote 明暗切换无"页面暗编辑器亮"；编辑器输入法、粘贴、拖拽上传回归。

### P2（择机）

7. 学习/复习：36px 评级 + 色彩收敛 + 12px（§5.5）。
8. Live2D 外壳 + z 阶梯收敛 + MCP 观察（§5.6 / §5.7）。

**验收**：移动端 390×844 复习卡不换行溢出；Live2D 沉浸态键盘弹起不裁切、滚动稳定 60fps。

---

## 8. 明确不做（反向清单与理由）

| 不做 | 理由 |
| :--- | :--- |
| 整体换皮 / 引入 Tone UI 组件库（`@base-ui/react` + `motion/react` + 110 原子） | 与 883 kB 主包、935 kB BlockNote 的体积约束直接冲突；本项目 16k 行组件全部手写，替换等于重写 |
| 换掉品牌绿（`#243b32`）改纯墨 CTA | Tone 的 90/9/1 允许 1% 品牌触点；对话产品的"角色感"依赖品牌色，纯墨会让 CTA 与正文墨色混淆。**有意偏离，需在设计规范里登记为例外** |
| G² `superellipse(1.75)` 连续曲率 | 仅 Chromium 139+ 原生支持，Safari/Firefox 需 SVG path 保真，跨浏览器不一致；本项目服务多端且移动端占比高 |
| 液滴玻璃切换器（`.tone-glass-pill-active`） | 需要反射高光、拖拽折射与三重降级，实现复杂度高；Agent 面板只有 2 个 tab，收益不足 |
| 所有浮层改玻璃 | Tone 自己也只在 3 个 overlay 原语允许玻璃；本项目已有 header 一处，保持即可 |
| 玻璃化 Live2D 舞台 | canvas 合成层 + 角色对比度双重风险 |
| 全量自托管 CJK 字体（MiSans VF 全字重） | 数百 kB 级新增资源，与体积约束冲突；中文继续走系统栈（PingFang/微软雅黑），**仅把 Manrope 从 Google Fonts 外链改为自托管 Latin 子集**（解决境内不可达与隐私问题，约 30–60 kB） |
| 深改 BlockNote 内部 `.bn-*` 结构与 Mantine 主题 | 0.53 内部封装 Provider，无全局主题入口；深改必然在升级时破裂 |
| 顺手打开 `SHOW_INTEGRATIONS` | 属产品决策，不在视觉范围 |

---

## 9. 附录：Token 映射与改值结论

| LumiaChat 现有 | 建议角色（借 Tone 语义） | 动作 |
| :--- | :--- | :--- |
| `--color-bg / surface / surface-raised / sunken` | `bg / bg-surface / bg-subtle / bg-recessed` | 值不动（已同温） |
| `--color-line` (1.18:1) | `border`（装饰） | 值不动，**明确禁止用于表单边界** |
| —（缺失） | `border-control`（3.10:1） | **新增** `#8f8d86`（暗色 `#696760`），实测 3.07:1 on `#f7f6f2` |
| `--color-fg` | `ink` | 值不动 |
| `--color-fg-muted` (3.80:1) | `ink-muted`（7.65:1） | **改值** `#7c7e77 → #6b6c66`（实测 4.90:1 on bg / 5.22:1 on surface，已验证）；暗色 `#a3aba3` 已达标（6.29:1）不动 |
| —（缺失） | `ink-secondary` / `ink-faint` | 视需要新增（列表行标题 / placeholder） |
| `--color-accent` / `accent-soft` | `accent`（1% 触点） | 保留色相；**要求 `accent on accent-soft ≥4.5`**：`#657561 → #5c6b58`（实测 4.59:1 on soft / 5.25:1 on bg），或反向减淡 `accent-soft` 至 `#eef2ec` |
| `--color-brand` / `on-brand` | 品牌触点（例外登记） | 不动 |
| `--radius-card 20` | `radius-lg 16` | **改** 16（卡片）；sheet `26 → 22`；control 12 保留 |
| `--shadow-soft / card / float` | `shadow-xs / card / popover` | 保留（已是同一逻辑），暗色补 1px 顶高光 |
| `--dur-quick/base/slow` | `75–440 ms` 阶梯子集 | 保留；**新增** `press-in 90 / press-out 230` |

---

## 10. 结论复述

- **必要性**：作为"换一套皮肤"——**不必要**（色板重合度 ~85%）；作为"补规则、修可读性、去 AI 味、统一 7 个面"——**必要**。
- **范围**：局部换。P0 = 对话 + 设置页 + token 基建；P1 = Agent 面板 + 知识库；P2 = 学习/复习 + Live2D 外壳；MCP 不动。
- **红线**：不引入 Tone 的组件库与动效库、不动 Live2D runtime 与画布层、不深改 BlockNote、不丢品牌绿、不为了"像"而牺牲对话可读性（非对称气泡、72ch 列宽保留）。
