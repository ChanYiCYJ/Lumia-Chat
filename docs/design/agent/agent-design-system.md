# Lumia Agent Desktop · 设计系统与 Tone UI 集成记录

- 目标栈：Electron 38.8.6 + React 19.3 + Vite 8.4 + TypeScript 6 + **原生 CSS（无 Tailwind）**
- 参考：Tone UI v1.2（`realchendahuang/tonenote`，MIT）
- 本文只写规范与决策；现状证据见 [`agent-ui-audit.md`](./agent-ui-audit.md)；可交互原型见 [`agent-redesign-prototype.html`](./agent-redesign-prototype.html)；工程实施见 [`agent-p0-checklist.md`](./agent-p0-checklist.md)
- 本轮为第一检查点：只覆盖 Shell、Agent Chat、Agent 管理；Projects / Tasks / Skills / Tools / Settings 在第二检查点补

---

## 1. 许可证与可商用性

| 项 | 结论 |
| --- | --- |
| 许可证 | MIT（`Copyright (c) 2026 ToneNote Contributors`） |
| 义务 | 保留版权与许可声明；可闭源商用、可修改、可分发 |
| 商标 | 许可证不授予商标权：**不使用 Tone / ToneNote 名称与 Logo**，产品内仍叫 Lumia |
| 第三方素材 | 组件内演示文案、示例数据不进仓库；图标统一用自绘 1.5px 线性 SVG |
| 结论 | **合规可用**：复制 token CSS 与结构性代码，保留 LICENSE 声明即可 |

---

## 2. Tone UI 的真实结构（决定怎么接）

### 2.1 两套正交的「L0–L4」，不要混为一谈

**交付分层**（`packages/core/src/contracts.ts` 的 `layer`）：

| 层 | 内容 | 例子 |
| --- | --- | --- |
| L0 基础 | 纯静态资源、无 React | tokens.css、字体、图案 |
| L1 原子 | 110 个契约组件 | Button、Badge、Input、Switch |
| L2 外壳 | 应用壳与导航 | AppShell、SidebarNav、PageHeader |
| L3 垂直域 | 领域块 | AI Workspace、Agent Studio、Settings Workspace |
| L4 页面块 | 组合页面 | 品牌站、控制台页面 |

**令牌分层**（`packages/tokens/src/schema/`）：

| Tier | 内容 | 使用规则 |
| --- | --- | --- |
| Tier1 Primitive | 原始色阶、字号、间距 | **产品代码禁止直接消费** |
| Tier2 Semantic | `--tone-bg` / `--tone-ink` / `--tone-border` 等 | **唯一允许消费的一层** |
| Tier3 Component | 组件内部局部变量 | 仅组件内部 |

命名强制 `--tone-<域>-<角色>-<状态>`；`schema/validate.ts` 会在编译期校验对比度、暗色单调层级与"零提亮"。

### 2.2 分发真相

- `@tone-ui/tokens`、`css`、`core`、`sdk` 四个包在仓库里全部 `private: true`，`exports` 指向未提交的 `dist/*` → **没有发布到 npm，路线 A（直接装包）当前不可行**。
- 真实可用的分发只有两种：shadcn 风格 registry JSON（复制组件源码）与静态 `tone.min.css`。
- `packages/css` 是零 JS 的原生 `@layer` 配方：`@layer tone.tokens, tone.base, tone.components, tone.utilities`；**Tailwind 完全不是必需**（只有 sdk 把 react/vue/solid 列为 optional peer）。
- CSS 里**没有 `prefers-color-scheme`**：System 明暗必须由 JS `matchMedia` 驱动。

### 2.3 集成决策

**采用路线 B 的精简变体：复制 token CSS，重写组件为纯 CSS。**

1. 从 `registry/systems/brands/tone/styles/01-tokens.generated.css`（845 行）复制，裁剪三类内容：
   - `@font-face`（CSP `script-src 'self'` 且不打包外部字体，改用系统字体栈）；
   - glass 相关（本项目禁用玻璃拟态）；
   - chart / sparkline 相关（第一检查点不用）。
2. 落位：`src/styles/tone/tokens.css`（语义层，不改值）+ `src/styles/tone/app.css`（项目样式，只消费 Tier2）。
3. `src/styles.css` 保留为入口：`@import "./styles/tone/tokens.css";` + 项目样式，逐步删掉旧的深色/青色规则。
4. 主题由 `src/lib/theme.ts` 管理：`data-theme="light|dark"` + `matchMedia`，写入 `localStorage`。

**不采用**：不引入 Tailwind（现有 754 行原生 CSS + 无构建插件，引入等于重建构建链）；不引入 `motion/react`（包体积与 Electron 首屏不值得）；不复制 registry 组件源码（全是 Tailwind 类名，转写成本高于按结构重写）。

**保留的义务**：`docs/design/agent/LICENSE-TONE-UI.txt` 与文件头声明。

---

## 3. 设计哲学（可验收的规则）

1. **Simple, not simplistic**：默认界面只有 Sidebar + 当前任务 + 输入框；统计、权限、审计一律进上下文面板或设置。
2. **暖中性**：Light = Radix Sand 系暖白；Dark = 暖 Obsidian（不是蓝黑）。文字用纯墨色，不用彩色文字做层级。
3. **90 / 9 / 1**：90% 中性面、9% 结构与边框、1% 强调（`--tone-primary` = 墨色）。状态色只用于状态，不做装饰。
4. **禁止**：无意义蓝紫渐变、大面积彩色、玻璃拟态、装饰性图标、每个模块一张大卡、>22px 的非模态圆角、不统一的阴影、彩色发光。
5. **一个界面只有一个主操作**：主按钮是墨色实心；危险操作永远不进主操作位。
6. **密度优先**：行高 1.55，列表行 40–44px，卡片内边距 12–16px；不为了"透气"把信息推到第二屏。
7. **所有假数据必须标注**：原型与演示态统一显示"演示数据"徽标，不允许把 mock 说成运行状态。

---

## 4. Tokens

### 4.1 色彩（Light / Dark）

| 语义变量 | Light | Dark | 用途 |
| --- | --- | --- | --- |
| `--tone-bg` | `#f7f7f5` | `#111110` | 应用底色 |
| `--tone-bg-sidebar` | `#f2f2ef` | `#141413` | 侧栏 / 上下文面板 |
| `--tone-bg-surface` | `#ffffff` | `#191918` | 卡片、浮层、输入框 |
| `--tone-bg-recessed` | `#eeeeea` | `#131312` | 代码块、内嵌区 |
| `--tone-bg-subtle` | `#efefec` | `#141413` | 次级面 |
| `--tone-bg-hover` | `rgba(26,26,23,.045)` | `rgba(240,240,236,.065)` | hover |
| `--tone-bg-selected` | `rgba(26,26,23,.06)` | `rgba(238,238,236,.10)` | 选中 |
| `--tone-bg-bubble` | `#f3f3f2` | `#1b1b19` | 用户消息 |
| `--tone-ink` | `#1a1a17` | `#f0f0ec` | 主文字 |
| `--tone-ink-secondary` | `#383733` | `#d2d0c9` | 次文字 |
| `--tone-ink-muted` | `#504f4a` | `#b3b1a9` | 辅助文字 |
| `--tone-ink-faint` | `#63625d` | `#929088` | 元信息（仍 ≥ 4.5:1） |
| `--tone-primary` | `#1a1a17` | `#eeeeec` | 主按钮 / 选中滑块 |
| `--tone-ink-on-primary` | `#fdfdfc` | `#111110` | 主按钮文字 |
| `--tone-border` | `#e6e6e1` | `#252522` | 常规边框 |
| `--tone-border-subtle` | `rgba(26,26,23,.055)` | `rgba(240,240,236,.06)` | 分隔线 |
| `--tone-border-strong` | `#d2d1cb` | `#43423d` | 输入框 / 强调边界 |
| `--tone-border-control` | `#8a8881` | `#6e6c65` | 控件边界（≥3:1） |
| `--tone-success` | `#18794e` | `#1f6f5c` | 成功图形 |
| `--tone-success-ink` | `#0d5c3a` | `#1fd8a4` | 成功文字 |
| `--tone-warning` | `#ffc53d` | `#ffc53d` | 运行中图形 |
| `--tone-warning-ink` | `#8a4f00` | `#ffca16` | 运行中文字 |
| `--tone-danger` | `#ce2d32` | `#e5484d` | 失败图形 |
| `--tone-danger-ink` | `#bf2328` | `#ff9592` | 失败文字 |
| `--tone-info` | `#0d74ce` | `#1273c4` | 中性提示 |
| `--tone-info-ink` | `#0d5c9e` | `#70b8ff` | 提示文字 |

状态色另有 `-soft`（浅底）与 `-border`（描边）各一组，仅用于状态块，不用于大面积背景。

### 4.2 字体

| 变量 | 值 | 说明 |
| --- | --- | --- |
| `--tone-ui-font-size` | `15px` | 基准字号（可在设置里 15/16 两档） |
| `--tone-text-2xs` | `12px` | 元信息，**硬下限**，禁止 9/10/11px |
| `--tone-text-sm` | `13px` | 次级文字、列表副标题 |
| `--tone-text-caption` | `14px` | 表单说明 |
| `--tone-text-base` | `15px` | 正文 |
| `--tone-text-lg` | `17px` | 小标题 |
| `--tone-text-xl` | `19px` | 页面标题 |
| `--tone-text-xl-plus` | `21px` | 大标题 |
| `--tone-text-2xl` | `25px` | 空态主标题（唯一允许 >21 的地方） |
| 字重 | 400 / 500 / 600 | 不用 700 做正文强调 |
| 行高 | 标题 1.25 / 正文 1.55 / 长文 1.7 | — |
| 字体栈 | `"Inter", ui-sans-serif, system-ui, "PingFang SC", "Microsoft YaHei UI"` | 不打包外部字体 |
| 等宽 | `"IBM Plex Mono", ui-monospace, Menlo, Consolas` | 代码、路径、命令 |

### 4.3 间距、圆角、阴影、动效、层级

| 组 | 取值 |
| --- | --- |
| 间距 | 4 基准：4 / 6 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 64；页面内边距 `clamp(16px, 1rem + 1.5vw, 32px)` |
| 圆角 | 6（小控件）/ 10（输入、按钮）/ 16（卡片、气泡）/ 22（浮层、面板）/ pill（标签、胶囊）；**超过 22px 只允许 pill** |
| 阴影 | `shadow-xs`（1px 贴合）、`shadow-sm`（默认卡片）、`shadow-md`（悬浮）、`shadow-popover`（浮层）、`shadow-focus`（焦点环） |
| 动效时长 | 75 / 90 / 110 / 160 / 220 / 300 / 440 ms |
| 按压 | 进 90ms / 出 230ms；scale `.98`（卡片与按钮）`.95`（纯图标按钮） |
| 缓动 | 进入 `cubic-bezier(.23, 1, .32, 1)`；退出 `cubic-bezier(.4, 0, 1, 1)` |
| 层级 | base 0 / sticky 20 / header 30 / dock 40 / modal 50 / popover 60 / toast 70 / tooltip 80 |
| 断点 | 640 / 768 / 1024 / 1280 / 1536 |

**降级**：`prefers-reduced-motion: reduce` → 全部 0ms（不是缩短）；低性能设备 → 关闭布局类动效，保留 120ms 透明度变化；流式输出与 Live2D 同时运行时，动效减半。

---

## 5. 主题方案

| 模式 | 实现 |
| --- | --- |
| Light | `data-theme="light"`，`color-scheme: light` |
| Dark | `data-theme="dark"`，`color-scheme: dark`，暖 Obsidian |
| System | 监听 `matchMedia('(prefers-color-scheme: dark)')`，变化时重解析，**CSS 不写 media query** |
| 持久化 | `localStorage["lumia.theme"]`：`light | dark | system` |
| 首屏防闪 | `index.html` 内联脚本在挂载前写入 `data-theme`（打包内联，符合 CSP） |
| 自定义主题（后续） | 只开放三个旋钮：accent 色相（OKLCH）、中性暖度、圆角档；不开放阴影/字号自由编辑 |

扩展约束：自定义主题只能改 Tier2 语义变量；Tier1 与组件内部变量不改，保证对比度校验仍有效。

---

## 6. Tone 组件取舍（按本项目技术栈修正）

> 重要前提：Tone 组件全部是 **Tailwind class + `var(--tone-*)`**。本项目没有 Tailwind，所以下表的「直接用」指**结构、状态机、props 设计可直接复用，类名需转写为纯 CSS**，不是复制即可运行。

| Tone 组件 | 位置 | 判断 | 说明 |
| --- | --- | --- | --- |
| `ToneEmptyState` | `modules/empty-state.tsx:563-623` | **结构直接用** | 零第三方依赖；图标改内联 SVG，class 转写 |
| `TonePageHeader` | `modules/shells.tsx:476-550` | **结构直接用** | breadcrumb / title / status / actions 四段式，正是本项目缺的 |
| `ToneSettingsSection` | `modules/shells.tsx:554-639` | **结构直接用** | 4/8 双栏 + 标题/说明/状态/底部操作；第二检查点设置页复用 |
| `ToneContextTray` | `modules/ai.tsx:4102-4472` | **结构直接用** | 用量、分类比例、条目筛选、prune/compact；本项目改为上下文面板的「文件 / 工具 / 结果」三段 |
| `ToneToolCallCard` | `modules/ai.tsx:3396-4099` | **适配后采用** | 折叠头、五态体、审批卡、I/O 懒序列化都值得保留；去掉 motion 与 lucide，chevron 用 CSS 旋转 |
| `ToneAppShell` | `modules/shells.tsx:28-472` | **适配** | 只借三栏宽度与断点（240/64、300/0、main max 1280）；`ToneSheet` 移动端不用（桌面最小 900），改为 <1024 时上下文面板覆盖式展开 |
| `ToneChatThread` | `modules/ai.tsx:2796-3390` | **适配** | 只复用吸底滚动算法（见 §7.3）；motion / ToneGlass 全部去掉 |
| `ToneChatMessage` / `ReasoningPanel` | `modules/ai.tsx` | **适配** | 消息结构可用；本项目的 Markdown 渲染需自建（当前无 react-markdown） |
| `ToneStreamMarkdown` | `modules/ai-stream.tsx:36-364` | **不用** | 硬依赖 `streamdown`，且样式覆盖绑定其 `data-streamdown` 标记；本项目新增 `react-markdown` 或自写轻量渲染 |
| `ToneDiffViewer` | `modules/ai.tsx:530-1313` | **本阶段不用** | 依赖 `diff` + `@react-symbols/icons`；落地成本高，第二检查点再评估 |
| `ToneAgentGraph` | `modules/ai.tsx:4477-5152` | **不用** | 硬依赖 `@xyflow/react`；协作视图先用「时间线 + 依赖列表」表达，确有需要再引 SVG 简化版 |
| `ToneVirtualDataGrid` | `modules/data-grid.tsx` | **不用** | 依赖两个 TanStack 包；任务列表规模 <200，普通表格足够 |
| `ToneSidebarNav` | `modules/ui/sidebar-nav.tsx` | **适配** | 分组、折叠、flyout 结构可用；`layoutId` 滑块改成静态选中底色 |
| `ToneArtifactCanvas` | `modules/ai.tsx:2196-2788` | **第二阶段** | 三段式工具栏（预览/代码/差异 + 视口切换）值得借鉴，依赖较多 |
| 全部 `motion/react` 动画 | — | **不用** | 改用 CSS transition/keyframes，避免新增运行时依赖 |
| `cn.ts`（clsx + tailwind-merge） | — | **不用** | 本项目用模板字符串拼类名即可 |

### 6.1 Agent 管理能力缺口

Tone 只有**展示层**：协作 DAG、执行树、计划卡、线程列表、工具审批；**没有** Agent 定义、注册表、CRUD、实例控制、团队编排编辑。

因此本项目的 Agents 页面是**新增设计**，只能复用 Tone 的 `PlanCard` / `AgentTree` 视觉结构，不能声称"沿用 Tone 能力"。第一检查点先做「定义列表 / 实例列表 / 任务 / 协作时间线」四个视图，编辑能力放第二检查点。

---

## 7. 页面 Shell

### 7.1 三层空间

| 层 | 宽度 | 折叠 | 交互 |
| --- | --- | --- | --- |
| Sidebar | 240px；折叠 64px | `⌘B` 或按钮，`width` 440ms | 折叠后仅图标，hover 显示原生 tooltip |
| Main | 自适应；内容列 `min(720px, 100%)`；页面容器 max 1280px | — | 独立滚动，滚动条细 |
| Context Panel | 300px；范围 240–420px | `⌘J` 或按钮，220ms 退出缓动 | 可拖拽调宽（Tone 无此能力，本项目扩展），宽度写入 `localStorage["lumia.contextWidth"]`；双击手柄复位 300；`≤1024` 改为覆盖层 + 遮罩，不挤压主工作区 |

断点：
- `>1024`：三栏；
- `768–1024`：Sidebar 自动收成 64px，Context 覆盖；
- `<768`：Sidebar 变抽屉（桌面应用实际不会到，但保留）。

### 7.2 标题与内容宽度

| 页面 | 标题字号 | 内容宽度 | 说明 |
| --- | --- | --- | --- |
| Agent Chat | 顶栏 15px（任务名） | 对话列 720px；正文 65ch | 不放大标题，把空间留给内容 |
| Agents | 19px | 1080px | 列表页，允许更宽 |
| Tasks | 19px | 1080px | 第二检查点 |
| Skills / Tools | 19px | 1080px | 第二检查点 |
| Settings | 19px | 940px（4/8 双栏） | 第二检查点 |

### 7.3 对话区规范

- 消息：用户右侧气泡（`radius-lg`，最大 60ch），助手左侧无气泡；头像 26px。
- 元信息：12px，`ink-faint`，格式「Agent · 状态 · 耗时」。
- 思考块：默认收起，标题「思考 3.4s」；展开显示 4 行以内要点。
- 计划卡：步骤 1–4 条，状态 `done/now/fail/wait`；右上角 `n / 总数`。
- 工具调用卡：默认突出**当前**一条（展开），历史折叠；`running` 用 warning 边，`failed` 用 danger 边；I/O 序列化只在展开时执行。
- 流式：光标 1px，`opacity` 呼吸 1.1s；末条消息吸底（上滑 >2px 解钉，滚轮上滑立即解钉）。
- 失败：错误块紧贴失败工具之后，保留已完成步骤，提供「重试」与「查看日志」，不整页报错。
- 输入框：`radius-lg`，最小 56px，最高 168px；底部工具行 `@ 文件 / Agent / 模型 / Skills`，运行中显示「停止」，完成后恢复发送。

### 7.4 列表、表单、空态、加载、错误

| 类型 | 规范 |
| --- | --- |
| 列表 | 行高 40–44px，hover 只变底色，不加边框；表头 11px `ink-faint`，首行无分隔线 |
| 表单 | label 13px 占 96px，控件 36px 高，说明 12px 在控件下方；错误用 `danger-ink` 文字 + 控件边框，不闪红 |
| 空态 | 图标 20px + 标题 15px + 说明 13px + 一个主操作；不用插画 |
| 加载 | 首屏骨架 ≤3 行；对话用思考块，不用全屏骨架；按钮 loading 只换图标 |
| 错误 | 就地展示，保留上下文与可重试动作；禁止 toast 承担错误 |
| 弹窗 | Dialog 宽 420px，`radius-xl`，标题 15px，主按钮墨色；危险操作用 danger 文字按钮 |
| 抽屉 | 从右侧 360px，`radius` 仅左侧；用于工具详情/授权，不用于整页导航 |
| 页面切换 | 150–220ms 透明度 + 4px 位移；禁止闪白、禁止整页缩放 |

### 7.5 演示数据规则

- 所有 mock 必须带可见的「演示数据 · 非真实运行」徽标；
- 演示文案不写具体 token 数、不写虚构的计费金额；
- 原型内交互只做本地模拟，不发起网络请求，不写文件。

---

## 8. 落地成本与分期

工作量用 S/M/L（S≈单文件、M≈跨 3–5 文件、L≈新模块或状态机）。

| 阶段 | 内容 | 工作量 | 依赖/风险 |
| --- | --- | --- | --- |
| P0 基础层 | 复制并裁剪 `01-tokens.generated.css`；`theme.ts`；`index.html` 防闪脚本；删除旧深色/渐变样式 | M | 低；需逐屏回归对比度 |
| P0 Shell | Sidebar / Main / Context 三栏、折叠、拖拽调宽、快捷键 | M | 低；无新依赖 |
| P0 对话 | 消息、Markdown、思考块、计划卡、工具调用卡、吸底滚动、输入框 | L | 中；Markdown 需新增 `react-markdown` 或自写 |
| P1 Agents | 定义/实例/任务/协作四视图（只读 + 演示交互） | L | 中；无 Tone 能力可抄，需自建数据模型 |
| P1 状态体系 | Thinking/Planning/Running/Tool/Waiting/Completed/Failed 七态统一 | M | 与桥事件对齐 |
| P2 其余页面 | Projects / Tasks / Skills / Tools / Knowledge / History / Settings | L | 技能页复用现有 `SkillsPanel` 逻辑，仅重做 UI |
| P2 Diff / 产物 | DiffViewer、ArtifactCanvas | L | 需评估 `diff` 是否值得引入 |

**明确不做**：引入 Tailwind、引入 motion/xyflow/tanstack、玻璃拟态、渐变装饰、每模块大卡片、彩色发光。

**已定依赖**：P0 引入 `react-markdown@^10` + `remark-gfm@^4`。理由：产品级对话必须有 Markdown 与代码块；Tone 的 `ToneStreamMarkdown` 强依赖 `streamdown`，不采用。安全上不加 `rehype-raw`，不渲染原始 HTML。代码高亮不进 P0：先用等宽字体 + 复制按钮，P1 再评估 shiki 按需加载。

---

## 9. 原型截图（第一检查点）

| 文件 | 窗口 | 内容 |
| --- | --- | --- |
| `screenshots/proto-1440-light.png` | 1440×900 | 三栏 + 对话执行中（Light） |
| `screenshots/proto-1440-dark.png` | 1440×900 | 三栏 + 对话执行中（Dark） |
| `screenshots/proto-1440-thinking.png` | 1440×900 | Thinking：思考块展开 |
| `screenshots/proto-1440-failed.png` | 1440×900 | Failed：失败步骤 + 错误块 + 重试 |
| `screenshots/proto-1440-completed.png` | 1440×900 | Completed：计划全完成、停止隐藏 |
| `screenshots/proto-1024-small.png` | 1024×700 | 小窗口：侧栏图标轨、上下文自动收起 |
| `screenshots/proto-1024-context.png` | 1024×700 | 小窗口：上下文覆盖层 + 遮罩（Dark） |
| `screenshots/proto-1920-hires.png` | 1920×1200 | 高分辨率：内容列不拉伸 |
| `screenshots/proto-1440-agents.png` | 1440×900 | Agents 定义列表 |
| `screenshots/proto-1440-agents-dark.png` | 1440×900 | Agents 定义列表（Dark） |

## 10. 验收清单（第一检查点）

- [x] Light / Dark / System 三主题，无写死深色
- [x] 三层空间：Sidebar 240/64、Main 720、Context 300（可拖宽）
- [x] 对话七态可在原型中切换，状态同步到消息、计划、工具、上下文面板
- [x] 工具调用可折叠，当前状态优先展示
- [x] Agent 定义 / 实例 / 任务 / 协作四个视图
- [x] 三档窗口：1440×900、1024×700、1920×1200
- [x] 演示数据全部标注
- [x] 无渐变、无玻璃、无大卡片堆叠、无彩色发光
- [x] `prefers-reduced-motion` 真 0ms

## 11. 待确认

1. Agent 管理的数据来源：`@lumia/core` 是否已有定义/实例模型，还是本轮新设计？
2. 任务中心（Tasks）与 Agent 实例的关系：任务归属于 Agent 实例，还是独立实体？
3. 技能页（Skills）在 P2 改造时，是否需要把"调用记录 / 审计"合并为单一时间线？
