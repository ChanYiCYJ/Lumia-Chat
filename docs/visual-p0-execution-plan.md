# LumiaChat 视觉 P0 执行方案（Tone 规则落地 · 组件库/动效库选型与试点）

> 前置文档：[visual-style-assessment.md](./visual-style-assessment.md)（必要性论证、逐模块判断）
> 本文档：**可执行方案**。选型实测 → 预算与分包 → token 规格 → 组件映射 → P0 逐屏规格 → 试点结果 → 交接清单
> 试点分支：`feat/visual-p0-tone-rules`（**未合入 main**）
> 执行人：视觉设计工程师 ｜ 落地：前端开发工程师

---

## 0. 一页结论

1. **组件库：P0 不引入，P1 条件引入 `@base-ui/react`。**
   实测（同一入口、同一 React 环境、gzip）：8 个原语 Base UI **+70.5 kB**、Radix **+42.3 kB**、React Aria **+65.8 kB**、Ark **+65.9 kB**、Mantine 复用 **+74.2 kB JS + 39.3 kB CSS**。
   即使只要 2 个原语（Switch + Dialog），最小代价仍是 **+15.1 kB（Radix）/ +21.8 kB（Base UI）**。
   而 P0 要修的是字号、对比度、层级、圆角、动效——**这些用现成的 `ui.tsx` + `@theme` 改 CSS 就能全部达成，实测增量 +1.48 kB gzip**。
2. **动效库：P0 不引入；P1 若需要列表增删动画，只选 `@formkit/auto-animate`（+3.6 kB gzip）。**
   `motion` 全量 **+37.6 kB**、官方瘦身路径（LazyMotion + domAnimation）**+33.7 kB**，且 15.x 的瘦身收益已明显收窄（12.x 时是 +25.7 kB）——为「淡入 + 位移」付这个价不划算，现有 19 个 keyframes + `--dur-*`/`--ease-*` 令牌已覆盖。
3. **P0 试点已跑通**：对话页（错误态结构化、状态栏 12px、来源行、会话侧栏元信息）+ 设置页（分区标题、开关、分段、输入框边界、语义色文字档）在独立分支落地，`lint 0 error / tsc 通过 / 876 tests 全绿 / build 通过`，明暗 + 390px 移动截图见第 7 节。
4. **体积红线**：首屏 `index.js` gzip ≤ **300 kB**（现 290.65），任何单条依赖新增 > **8 kB gzip** 必须动态 import + 独立 chunk。按此，**P0 之后首屏只剩 ~9 kB 预算**，这也是「不引组件库」的硬约束来源。

---

## 1. 选型：实测方法与结果

### 1.1 方法（可复现）

为避免「用包体积网站的数据拍脑袋」，本次搭了一个最小实验台，**只测真实打包产物**：

```bash
# /tmp/sizelab：vite 8 + @vitejs/plugin-react + tailwindcss 4 + react 19.2.7
# 每个候选一个入口，引用「LumiaChat 实际需要的那组原语」：
#   Switch / Tabs / Dialog / Popover / Tooltip / Select / Menu / Slider
ENTRY=baseui npx vite build          # 产出 dist/<name>/app.js
gzip -c dist/<name>/app.js | wc -c   # 与 ENTRY=baseline 相减 = 净增量
```

- `baseline` 入口只渲染等价的原生标记（`<input type=checkbox>`、`<select>`、`role=dialog/…`）+ 同样的 className，**因此 React 与 JSX 运行时被两边抵消**，差值即库的净成本。
- 压缩器用 Vite 8 默认（oxc），与仓库 `npm run build` 一致；gzip 用系统 `gzip -c`（等价 `Content-Encoding: gzip`）。
- 每个库都用其**推荐的最小引用方式**：Base UI 按子路径 `@base-ui/react/switch`、Radix 按单包 `@radix-ui/react-*`、RAC 单入口 + 具名导入、Mantine 需要 `MantineProvider` + `@mantine/core/styles.css`。

### 1.2 组件库结果（gzip，单位 kB）

| 候选 | 实测版本 | 8 原语总产物 | **净增量** | 2 原语（Switch+Dialog）净增量 | 树摇表现 |
| :--- | :--- | ---: | ---: | ---: | :--- |
| 基线（无库） | — | 58.9 | — | — | — |
| **Radix Primitives** | dialog 1.3.4 / switch 1.4.4 / tabs 1.2.4 / tooltip 1.4.4 / popover 1.3.4 / select 2.4.4 / menu 2.2.4 / slider 1.6.4 | 101.2 | **+42.3** | **+15.1** | 单包 ESM，按包摇树，未引用包不进产物 |
| **Base UI** | `@base-ui/react` 1.9.0（旧包名 `@base-ui-components/react` 1.0.0-rc.0 实测 +68.8，已改名） | 129.4 | **+70.5** | **+21.8** | 子路径导入有效，但每个原语自带 positioner/floating 层 |
| **React Aria Components** | 1.23.0 | 124.7 | **+65.8** | — | 单入口，集合/虚拟化逻辑常驻，摇树粒度粗 |
| **Ark UI** | `@ark-ui/react` 5.40.3 | 124.7 | **+65.9** | — | 同上，Zag 状态机 + 单入口 |
| **Mantine（复用已装）** | `@mantine/core` 9.9.1（仓库 9.8.0） | 133.1 JS + **39.3 CSS** | **+74.2 JS / +113.5 含 CSS** | — | 需 Provider + 全量 styles.css；`sideEffects` 含 CSS，摇树拿不到样式 |
| 零依赖手写（现 `ui.tsx` 路线） | — | 58.9 | **0** | **0** | — |

关键结论：

- **Mantine 不是省钱的选项**。仓库里 `@mantine/core` 只为 BlockNote 提供视图皮肤（`@blocknote/mantine` 内部自建 `MantineProvider`，见 `node_modules/@blocknote/mantine/src/BlockNoteView.tsx:107`），**没有任何全局 Provider 可复用**；把它提升为产品级组件库，要额外吞下 39 kB gzip 的 CSS 和 74 kB JS，且会与 Tailwind `@theme` 形成两套主题源。
- **Radix 仍是「最便宜 + 最稳」的成熟档**；Base UI 是同一拨人做的继任者、API 更贴 Tailwind（`render` prop 直出元素，零 CSS 运行时），但**贵 28 kB**，且 1.9.0 刚转正、破坏性变更历史还在。
- 需要澄清一个常见误解：这 8 个原语里，LumiaChat 目前**真正缺**的只有「可访问的 Select/Combobox 与 Popover 定位」。Dialog（`ConfirmDialog`）、Switch、Tabs（分段）在 `ui.tsx` 与 `AgentPanel.tsx` 里已有可用实现，键盘可达性经本次复查基本成立（见 5.4）。

### 1.3 动效库结果（gzip，单位 kB）

| 候选 | 实测版本 | 总产物 | **净增量** | 降级能力 |
| :--- | :--- | ---: | ---: | :--- |
| 基线 | — | 58.9 | — | — |
| `motion`（framer-motion 后继）全量 `motion/react` | 15.0.3 | 96.5 | **+37.6** | 支持 `useReducedMotion`，但需自己接 |
| `motion` + `LazyMotion`/`domAnimation` + `m` | 15.0.3 | 92.6 | **+33.7** | 同上；**15.x 已看不出瘦身收益**（12.43 时 +25.7） |
| `@formkit/auto-animate` | 0.11.0 | 62.5 | **+3.6** | 尊重 `prefers-reduced-motion`（内建 `disrespectUserMotionPreference` 可关） |
| CSS `@keyframes` + `--dur-*`/`--ease-*`（现方案） | — | 58.9 | **0** | 全局 `@media (prefers-reduced-motion: reduce)` 已存在（`src/index.css:1562`） |

判断：对话流需要的动效只有「消息进入 fadeUp」「流式光标」「浮层 kpop」，**已全部存在且只用 transform/opacity**；引入 motion 的唯一理由是会做手势/拖拽/共享元素转场，那属于 P2 的 Live2D 舞台，不在 P0。

### 1.4 推荐版本（写死，便于前端落地）

| 用途 | 推荐 | 版本 | 引入门槛 |
| :--- | :--- | :--- | :--- |
| 基础原语（P0） | **不引入**，继续用 `src/components/ui.tsx` | — | — |
| 复杂原语（P1 起，按需） | `@base-ui/react` | `1.9.0` | 仅 `select` / `popover` / `combobox` 三个子路径；动态 import；单独 chunk；**单批 ≤ 25 kB gzip** |
| 复杂原语（若需长期稳定版） | `@radix-ui/react-select` + `@radix-ui/react-popover` | `2.4.x` / `1.3.x` | 同上；实测比 Base UI 便宜约 40% |
| 列表动效（P1，可选） | `@formkit/auto-animate` | `0.11.0` | 仅消息列表/知识库树；**≤ 4 kB gzip** |
| 手势/共享转场（P2） | `motion` + `LazyMotion` | `15.0.3` | 必须锁在 Live2D 舞台 chunk 内，禁止进首屏 |
| 明确不引入 | Mantine 作为产品组件库、React Aria、Ark UI、`lucide-react` | — | 体积或主题双源问题（见 1.2） |

> 说明：a11y 三者都达标（焦点管理/aria 由库负责）；维护活跃度 Radix 与 Base UI 同源、都在发版；RAC/Ark 也活跃但体积不占优。**维护活跃度不是本次的决策变量，体积与主题单一性才是。**

---

## 2. 体积预算与分包方案

### 2.1 现状（`main` 基线，`npm run build` 实测）

| 产物 | raw | gzip | 说明 |
| :--- | ---: | ---: | :--- |
| `index.js` | 883.36 kB | **289.32 kB** | 首屏主包（含对话页、设置页、路由） |
| `KbBlockEditor.js` | 934.92 kB | 277.73 kB | BlockNote，已异步 |
| `index.css` | 112.94 kB | 20.19 kB | Tailwind 产物 |
| `KbBlockEditor.css` | 252.23 kB | 37.40 kB | BlockNote 样式，已异步 |
| `native.js` / `display.js` / `pixi.js` / `cubism2.es.js` | 429 / 262 / 239 / 40 kB | 82.2 / 75.6 / 65.8 / 12.0 kB | Live2D 运行时，已按需 |
| `AgentPanel.js` | 88.66 kB | 25.53 kB | 面板 |

### 2.2 预算红线（本方案主张，需与前端确认后写入 CI）

| 约束 | 阈值 | 当前 | 余量 |
| :--- | ---: | ---: | ---: |
| 首屏 `index.js` gzip | **≤ 300 kB** | 290.65 kB | **9.35 kB** |
| 首屏 CSS gzip | ≤ 24 kB | 20.50 kB | 3.50 kB |
| 单条第三方依赖新增 | ≤ **8 kB gzip**（超出必须 `import()` 分包） | — | — |
| 任一批次总增量 | P0 ≤ 2 kB；P1 ≤ 12 kB；P2 ≤ 25 kB（且必须非首屏） | P0 +1.48 kB | — |

### 2.3 按需引入与分包方案（若 P1 引入 Base UI）

```
src/components/ui-primitives/
├── Popover.tsx        # import { Popover } from "@base-ui/react/popover"
├── Select.tsx         # import { Select } from "@base-ui/react/select"
└── index.ts           # 唯一出口，且只允许被 React.lazy 引用
```

```ts
// vite.config.ts（示意）
build: {
  rollupOptions: {
    output: {
      // Base UI 及其 floating 依赖单独成块，不混入 index
      manualChunks: (id) =>
        id.includes("@base-ui") || id.includes("@floating-ui")
          ? "ui-primitives"
          : undefined,
    },
  },
}
```

```tsx
// 使用侧：只有真的打开浮层时才拉 chunk
const Select = lazy(() => import("./ui-primitives/Select"));
```

四条纪律：

1. **禁止**在 `AIChat.tsx` / `SettingsTab.tsx` 顶层静态 import 任何新组件库（这两个文件在首屏 chunk 里）。
2. **禁止**为了「以后可能用到」而整包 import；Base UI 必须走子路径，Radix 必须单包。
3. 引入后用 `npm run build` 对比 `index.js` 与 `ui-primitives.js` 两行，确认首屏没涨。
4. `@mantine/core` 维持现状（只服务 BlockNote），**不要**新建 `MantineProvider`，否则会多一份 39 kB CSS 与两套主题源。

---

## 3. Token 规格（已落地于 `src/index.css`）

### 3.1 颜色（语义角色，均给实测对比度，背景为 `--color-bg`，浅/深各一）

| Token | Light | 对比度 | Dark | 对比度 | 用途 / 规则 |
| :--- | :--- | ---: | :--- | ---: | :--- |
| `--color-bg` | `#f7f6f2` | — | `#1c211e` | — | 页面底 |
| `--color-surface` | `#fffdf9` | — | `#232926` | — | 卡片/输入底 |
| `--color-sunken` | `#efede5` | — | `#2a312c` | — | 凹陷/选中底 |
| `--color-line` | `#e7e4db` | 1.18:1 | `#333b35` | — | **仅装饰分隔线**，禁止用于可交互控件边界 |
| `--color-line-strong` | `#d5d1c6` | — | `#46514a` | — | hover 态分隔线 |
| **`--color-border-control`（新）** | `#8f8d86` | **3.07:1** | `#7a7c72` | **3.85:1** | 输入框/开关/次要按钮边界（WCAG 1.4.11 ≥3:1） |
| `--color-fg` | `#2c2e2b` | 12.67:1 | `#efeee8` | — | 正文 |
| **`--color-fg-muted`（改）** | `#5f615a`（旧 `#7c7e77` = 3.80:1） | **5.81:1** | `#b4bcb4` | **8.39:1** | 说明文字 / 次要标签 |
| **`--color-fg-faint`（新）** | `#6b6c66` | **4.90:1** | `#a3aba3` | **6.93:1** | 元信息 / 时间戳 / 页脚；**仍必须 ≥4.5:1**，不要再用 `text-fg-muted/70` 降透明度 |
| **`--color-accent`（改）** | `#5c6b58`（旧 `#657561` 在 accent-soft 上 3.97:1） | 5.25:1（on `#e2e9e0` 4.59:1） | `#a8b8a0` | 7.80:1 | 链接 / focus / 选中态文字 |
| `--color-accent-soft` | `#e2e9e0` | — | `#303a33` | — | 选中底 / 用户气泡 |
| `--color-brand` | `#243b32` | — | `#2e4339` | — | 主 CTA（唯一实心深绿，**品牌资产，不动**） |
| `--color-success` / `--color-warning` / `--color-danger` | `#5c8068` / `#b0853f` / `#9b6961` | 4.09 / 3.10 / 4.23 | `#8fb99b` / `#d0a86a` / `#d09a91` | — | **图标/边框**档（≥3:1 即可） |
| **`--color-success-strong` / `--color-warning-strong`（新）** | `#4a6b56` / `#8a6420` | **5.50 / 4.95** | `#9dc4a8` / `#e0bd85` | 8.47 / 9.17 | **文字**档；语义色当文字时必须用这组 |

字号的硬规则（P0 已执行，剩余清理见第 8 节）：

- **12px 是绝对值下限**。允许 12 / 13 / 14 / 15 / 16 / 18 / 22 / 24；禁止 9 / 10 / 10.5 / 11px。
- 正文 15px 由用户设置 `fontSizeCls`（`sm/base/lg`）决定，**不写死**。
- 行高：中文元信息 `leading-4`(16px) 起；正文 `leading-relaxed`(1.625)。

### 3.2 圆角 / 阴影 / 层级 / 动效

| 类别 | 令牌 | 值 | 规则 |
| :--- | :--- | :--- | :--- |
| 圆角 | `--radius-sm` / `control` / `card` / `sheet` / `pill` | 8 / 12 / 20 / 26 / 999 | 控件 12、卡片 20、浮层 26；内层 `R_inner = R_outer − padding`（例：`rounded-control` 内放 `p-0.5` 的子块用 10px） |
| 阴影 | `--shadow-soft` / `card` / `float` | 已存在 | 静置卡片不加阴影，只有浮层用 `shadow-float`；暗色靠 0.055 白描边而非加重阴影 |
| z-index | `--z-base/sticky/content/dropdown/backdrop/modal/popover/toast` | 0/10/20/30/40/50/60/70 | **只准这 8 档**；新浮层用 `z-[var(--z-popover)]` 这类引用，禁止再出现 `z-[71]`/`z-[81]` |
| 时长 | `--dur-quick/base/slow` | 160 / 240 / 360 ms | 常规 UI ≤250ms |
| 按压 | `--dur-press-in/out` | 90 / 230 ms | 按下快、松开慢（非对称） |
| 缓动 | `--ease-soft` / `--ease-standard` | `cubic-bezier(.22,1,.36,1)` / `(.4,0,.2,1)` | 进入用 soft，位移/颜色用 standard |
| 降级 | `@media (prefers-reduced-motion: reduce)` | 全局压缩到 0.001ms | 已存在；新增动画不需要各自写降级 |

### 3.3 融合方式（为什么不是「上组件库」而是改 token）

- `src/index.css` 的 `@theme` 是**唯一** token 源，Tailwind 4 会把它编译成 `--color-*` 变量 + utility；组件库自带样式无法参与这套变量，只能并列。
- `src/components/ui.tsx` 是**原语层**（`btnPrimary/ghostBtn/chipCls/inputCls/Field/SegmentedControl/Switch/Badge/SectionTitle/PageHeader/Card`），被 5 个页面复用。**改这里 = 改全站**，是成本最低、回归面最可控的杠杆。
- 因此本方案的「组件库」答案就是：**把 `ui.tsx` 当成内部组件库来维护**，新原语按同样风格追加；只有在「键盘/焦点/虚拟化」自己实现成本过高时（Select、Combobox、Popover 定位）才外购。

---

## 4. 组件映射（设计 → 代码 → props）

| 设计对象 | 组件 / 位置 | 关键 props / 类 | 尺寸与状态 |
| :--- | :--- | :--- | :--- |
| 主按钮 | `btnPrimary`（`ui.tsx`） | `disabled` | h≈36（`px-4 py-2 text-sm`）；hover `opacity-90`；active `scale .985`；disabled `opacity-40` |
| 次按钮 | `ghostBtn` / `btnSoft` | `disabled` | 1px `border-line`；hover 切 `border-line-strong + bg-sunken` |
| 胶囊筛选 | `chipCls` + `chipOn` / `chipOff` | — | `px-3 py-1.5 text-xs`，最小 32px 命中区 |
| 输入框 | `inputCls` | `placeholder` | 1px **`border-border-control`**；focus `border-accent + ring-2 ring-accent/15`；hover `border-fg-faint` |
| 字段 | `Field` | `label` `hint` `htmlFor` | 标签 **12px 常规字重**（旧：11px 大写 eyebrow，已废）；hint 12px `fg-faint` |
| 开关 | `Switch` | `on` `onChange` `label` `sub` | 轨道 38×22、滑块 18；行高 `min-h-11`；关= `bg-border-control`，开= `bg-accent`；滑块 `left` 过渡 `--dur-press-out` |
| 分段 | `SegmentedControl<T>` | `value` `options` `onChange` `label` | **无灰槽**：容器透明、`gap-1 p-0.5`、`max-w-[420px]`；选中 = `bg-surface + border-line + shadow-soft`；`h-9`；`role=radiogroup`/`aria-checked` |
| 徽标 | `Badge` | `tone` | 12px；`gray` 中性、`amber/red` 仅异常；`violet` key 保留但视觉已中性 |
| 分区标题 | `SectionTitle` / 设置页 `Section` | `right` | **14px semibold 常规大小写**（旧：11px uppercase，已废） |
| 页头 | `PageHeader` | `title` `desc` `action` | 标题 18px semibold；desc 13px `fg-muted` |
| 图标按钮 | `IconButton` | `label` `active` | 36×36；选中 `bg-accent-soft text-accent` |
| 错误块（新） | `MessageItem` 内 `role="alert"` | `m.error` `m.errorKind` `onRetry` `onOpenSettings` | 见 5.3 |
| 空态 | `EmptyState` | `icon` `title` `description` `action` | 图标 56×56 `rounded-card`，标题 16px，说明 14px |

---

## 5. P0 逐屏规格

### 5.1 对话页 · 顶栏（`AIChat.tsx` L≈4830）

| 项 | 规格 |
| :--- | :--- |
| 高度 | 48px（`py-2` + 32px 控件），`pt-[max(0.5rem,env(safe-area-inset-top))]` |
| 背景 | `bg-surface/80 + backdrop-blur-md`——**全站唯一允许玻璃的条**（等价 Tone 的 sticky bar 例外） |
| 元素 | 左：会话侧栏开关（36×36）；中：品牌名 14px semibold；右：Agent 入口 |
| 状态 | 滚动时保持玻璃；Live2D 沉浸模式下隐藏非必要项 |
| 边界 | 窄屏 390px 不换行；顶部安全区不为 0 时不裁切 |

### 5.2 对话页 · 消息区

| 项 | 规格 |
| :--- | :--- |
| 内容列 | 助手 `max-w-[72ch]`（≈640px @15px），整列 `max-w-3xl`；**不改成 740px**，避免输入区对齐漂移 |
| 用户气泡 | `rounded-[20px] rounded-br-md bg-accent-soft`，`max-w-[85%] sm:max-w-[70%]`，`px-4 py-2.5`（**保留非对称圆角，不向 Tone 的对称 22px 妥协**） |
| 助手正文 | 无容器；`chat-md` 排版；15px/1.625；流式时纯文本 + `.stream-caret` |
| 消息元信息 | 12px（本次从 10/10.5px 提升）；来源行 ≤4 条，`text-xs text-fg-faint`，域名截断 42% |
| 结构化选项 | 胶囊 `text-xs`，`px-2.5 py-1`，hover `border-accent/50`，`disabled` 时 `opacity-50` |
| 悬停工具条 | 桌面 hover 才显形（`opacity-0 → 100`），移动端常显；按钮 28×28 |
| 进入动效 | `chat-message-enter`（fadeUp 200ms `--ease-soft`），只动 `opacity/transform` |
| 边界 | 超长无空格串必须 `break-words`；代码块横向滚动不撑破气泡；流式期间不解析 Markdown |

### 5.3 对话页 · 错误态（本次重做）

| 项 | 规格 |
| :--- | :--- |
| 结构 | `role="alert"`，`flex flex-wrap items-start gap-2`，`rounded-control border border-danger/25 bg-danger/[0.06] px-3 py-2` |
| 图标 | 14×14、`stroke 1.5`、`text-danger`（圆 + 感叹号），`aria-hidden` |
| 主文案 | 13px `text-fg`，来自 `describeChatError()` 的 `title`（≤40 字） |
| 副文案 | 12px `text-fg-faint`，按 `errorKind` 给下一步：auth→"到设置里重新填写 Key…"；network→"检查网络或代理后重试"；其它→"可以稍后重试，或检查设置里的模型配置" |
| 动作 | `重试`（主色实心，h-28px）+ `打开设置`（仅 `auth`，描边 h-28px）；移动端自动换到第二行右对齐 |
| 动效 | 无进场动画（错误要立刻被看见），只保留按钮 `--dur-quick` 颜色过渡 |
| 边界 | **绝不上屏 JSON / request_id / 堆栈**（技术原文 `console.error`）；中文原生错误（如"该模型不支持工具调用"）原样展示、不加"错误："前缀；内容安全拦截（400/403）仍走友好话术且 `error=false`；`error` 消息不参与 AI 上下文（`messages.filter(m => !m.error)` 已保证） |
| 覆盖的错误通道 | ①`res.errorMessage`（Agent 原生通道）②`catch`（流式通道）③非 401 的 4xx/5xx/网络异常 |

### 5.4 对话页 · 输入区与状态栏

| 项 | 规格 |
| :--- | :--- |
| 输入框 | `min-h-[38px]`，`max-h-40`，15px，`placeholder:text-fg-muted`；`Enter` 发送、`Shift+Enter` 换行 |
| 发送键 | 36×36 圆 —— `bg-brand`；disabled `bg-line-strong`；冷却中显示数字 12px |
| 状态栏（左） | `Shift+Enter 换行 · AI 生成内容仅供参考`，**12px `text-fg-faint`**（原 10.5px `fg-muted/70`） |
| 状态栏（右） | `PowerlineFooter`：模型名 + 模式 + token，12px，`tabular-nums` |
| 安全区 | `pb-safe`；移动端键盘弹起用 `visualViewport` 兜底（已存在） |
| 边界 | Live2D 沉浸模式不显示状态栏（垂直空间让给角色）；输入为空时发送键 disabled |

### 5.5 对话页 · 空态与会话侧栏

| 项 | 规格 |
| :--- | :--- |
| 空态 | 标题 20px、副标 13px `fg-muted`、3 个建议胶囊（32px 高 / 12–13px 字），垂直位置 `pt-[14vh]` |
| 侧栏新建 | `h-10 rounded-control bg-brand text-[13px]`；搜索键 40×40 |
| 会话项 | 单行截断，元信息 **12px `fg-faint`**（原 10.5/9px） |
| 侧栏页脚 | 词标 + 免责 **12px `fg-faint`**（原 10.5/9px `muted/80`、`muted/50`） |
| 边界 | 搜索无匹配给 12px 空提示；会话 >100 条时列表虚拟化不在 P0 范围 |

### 5.6 设置页（`SettingsTab.tsx`）

| 屏幕 | 规格 |
| :--- | :--- |
| 容器 | `p-4 sm:p-8`，`max-w-3xl` 居中，`space-y-6`；页标题"设置" 24px + 12px 副标（来自外层页面） |
| 分区 | `border-b border-line/60 pb-5`；标题 **14px semibold `text-fg`** + 14px 图标 `text-fg-faint`；内容 `space-y-2.5` |
| 字段行 | 标签 12px `fg-muted`；说明 12px `fg-muted`；危险提示 12px `text-danger`；**全部 11px 已清** |
| 开关 | 与对话页共用 `Switch`（38×22 轨道，`min-h-11` 行）；关态轨道 `bg-border-control`（3.07:1） |
| 分段 | 无灰槽胶囊，`h-9`，选中 `bg-surface + border-line + shadow-soft`（对话字体 sm/base/lg；搜索 fast/auto/deep；TTS 来源） |
| 输入 | `inputCls`（`border-border-control`）；搜索 Key / Notion Token / 头像地址一致 |
| 语义状态 | "已启用" `text-success-strong`、"未配置 Key" `text-warning-strong`（原 emerald-600/amber-600 在暖底上偏浅） |
| 常量 | 封面/头像 48×48 `rounded-full`；说明块 `bg-sunken p-3 text-xs`；页脚"AI 生成内容仅供参考" 12px `fg-faint` |
| 动效 | 仅 TTS 展开区 `kfade 200ms`；开关滑块 `--dur-press-out` |
| 边界 | 管理员托管时隐藏自定义模型表单并给 12px 说明；`SHOW_INTEGRATIONS=false` 时 MCP/插件分区不渲染（保持既有行为）；长 Key 单行省略 |

---

## 6. 试点落地清单（分支 `feat/visual-p0-tone-rules`）

### 6.1 改动文件

| 文件 | 改动 |
| :--- | :--- |
| `src/index.css` | 新增 `--color-fg-faint`、`--color-border-control`、`--color-success-strong`、`--color-warning-strong`、`--z-*` 八档、`--dur-press-in/out`；`--color-fg-muted` `#7c7e77→#5f615a`、`--color-accent` `#657561→#5c6b58`（含暗色同名覆盖） |
| `src/components/ui.tsx` | `Field` 去掉 11px 大写 eyebrow；`SectionTitle` 11px→14px 常规大小写；`Badge` 11px→12px；`inputCls` 改用 `border-control`；`Switch` 38×22 + `min-h-11` + 关态 3:1；`SegmentedControl` 去灰槽 + 选中浮起 + `max-w-[420px]` |
| `src/components/SettingsTab.tsx` | 分区标题/图标层级；全部 11px→12px；删除本地 `Toggle` 改用 `Switch`；TTS 三处控件统一 `inputCls`/`border-control`；语义状态色改用 `*-strong` |
| `src/components/AIChat.tsx` | 错误态结构化（`role=alert` + 图标 + 两行文案 + 重试/打开设置）；`Message` 增加 `errorKind`；`error` 消息不再渲染正文；状态栏/来源行/生成中标签/侧栏元信息/额度行统一 12px；5 处特殊 z-index 收敛到 `--z-*`；新增 `openSettingsPage` 回调 |
| `src/lib/chatError.ts`（新） | `describeChatError` / `pickStatus` / `stripTechnical`：把网关 JSON 归为鉴权/额度/网络/服务端/其它，输出人话 |
| `src/lib/__tests__/chatError.test.ts`（新） | 9 条用例：状态码识别、JSON 抹除、五类归类、空错误兜底 |
| `docs/visual-p0/*.png` | 明/暗/移动 5 张验收截图 |

### 6.2 验证结果（实测）

| 检查 | 结果 |
| :--- | :--- |
| `npx tsc -b` | 通过 |
| `npm run lint`（oxlint） | **0 error**，53 warning（与改动前同量级，均为历史文件） |
| `npm test` | **56 文件 / 876 用例全绿**（基线 55/867，+1 文件 +9 用例） |
| `npm run build` | 通过 |
| 首屏 `index.js` | 883.36 → **887.13 kB**（gzip 289.32 → **290.65**，**+1.33 kB**） |
| 首屏 `index.css` | 112.94 → **114.16 kB**（gzip 20.19 → **20.50**，+0.31 kB） |
| `AgentPanel.js` | 88.66 → **87.90 kB**（删重复 `Toggle` 后 −0.16 kB gzip） |
| 首屏合计 | **+1.48 kB gzip（+0.5%）** |
| 页面级 12px 以下叶子文本 | 1440px 对话页实测 **0 处**（脚本 `getComputedStyle` 遍历叶子节点） |

### 6.3 截图（`docs/visual-p0/`）

| 文件 | 内容 |
| :--- | :--- |
| `01-chat-empty-light.png` | 对话空态（12px 状态栏、建议胶囊、输入区） |
| `02-chat-error-light.png` | **401 错误块**：`鉴权失败：API Key 无效或已过期` + `打开设置` + `重试`，无 JSON |
| `03-settings-light.png` | 设置页浅色：分区层级、输入框 3:1 边界、无灰槽分段 |
| `04-settings-dark.png` | 同上暗色：`fg-muted 8.39:1`、开关关态可辨识 |
| `06-chat-mobile-light.png` | 390×844：错误块动作自动换行、状态栏不溢出 |

复现方式：`npx vite` 起 dev，Puppeteer 请求拦截伪造 401 + 预置 `kimo_ai_local_<id>`，见第 9 节脚本说明。

### 6.4 明确未做（避免误读）

- 未改 `public/lib/live2d*.min.js`、未动 `@earendil-works/pi-agent-core@1.5.2`、未动 BlockNote 版本。
- 未新增任何 npm 依赖（`package.json` 零变化）。
- 未改用户气泡的非对称圆角、`--color-brand` 品牌绿、72ch 正文列宽、header 玻璃——这四项是**有意偏离 Tone 的品牌决策**。
- 未动 Agent 面板、知识库、学习/复习、Live2D 舞台（P1/P2）。
- `KbPicker.test.tsx` 里断言 `rounded-t-[24px]`/`rounded-[18px]` 的用例**未触碰圆角**，故未同步修改。

---

## 7. 剩余待办：交给前端开发的清单

### 7.0 P0 收尾实测（已完成，同一分支）

| # | 事项 | 实际执行 | 结果 |
| :--- | :--- | :--- | :--- |
| 1 | <12px 字号清零 | **214 处**（`text-[9/9.5/10/10.5/11/11.5px]`，含 `sm:`/`max-sm:` 前缀变体）→ `text-xs`；`index.css` 里 2 处 `font-size: 10px`（知识库树拖放条、移动标记）→ 12px | `grep` 计数 **0** |
| 2 | `text-fg-muted/NN` 透明度写法 | **34 处** → `text-fg-faint`（含 `placeholder:`/`hover:` 等变体） | 计数 **0**，无 `text-xs text-xs` 重复类 |
| 3 | 表单边界 3:1 | **7 处真正的输入类控件**：`ui.tsx inputCls`、`McpSettings` 的 `inputCls`+传输方式 select、`NotionForm` Token、`AIChat` 会话重命名 input、`AgentPanel` 知识库搜索框、`KbInsightPanel` 搜索框 | 见下方说明 |
| 4 | z-index 收敛 | 组件内 **30 处** 数字 z 全部改为 `z-[var(--z-*)]`；`index.css` 的 `.kimo-kb-tree-menu` 改 `--z-dropdown` | 组件内数字 `z-[N]` 计数 **0** |
| 5 | `--color-line` 与控件解耦 | 已通过第 3 项达成（控件走 `border-control`，`line` 只做分隔线） | 视觉复查通过 |

**z-index 映射表（本次统一执行）**：

| 原值 | 新令牌 | 用途 |
| :--- | :--- | :--- |
| `z-0` | `--z-base` | 背景/装饰层 |
| `z-10` | `--z-sticky` | 吸顶工具栏、内容重排 |
| `z-20` | `--z-content` | 页内浮标、吸顶头 |
| `z-30` | `--z-dropdown` | 页内下拉菜单、浮提示 |
| `z-40` / `z-[100]` | `--z-backdrop` / `--z-popover` | 顶层遮罩 / 嵌套浮层遮罩 |
| `z-50` / `z-[95]` / `z-[97]` | `--z-modal` | 模态面板、抽屉、对话框 |
| `z-[71]` / `z-[81]` / `z-[110]` | `--z-popover` | 菜单、嵌套选择器（靠 DOM 顺序压在模态之上） |
| `z-[60]` | `--z-toast` | 顶部告警条 |
| `z-index: 40`（CSS） | `var(--z-dropdown)` | 知识库树的 ⋯ 菜单 |

**第 3 项的重新分类（重要，避免误伤）**：原来 grep 出的 42 处 `border-line bg-surface` 里，**35 处是卡片 / 弹层 / 次级按钮 / 分段选中态**（如 `cardCls`、`ConfirmDialog` 面板、`KbInsightPanel` 条目、`AgentPanel` 弹出菜单、`PluginsPage` 小按钮）。它们按 Tone 的规则应当保留 1.18:1 的装饰线——把卡片边框改成 3:1 会让整页"框感"过重，属于明显改变观感。因此只对**输入类控件**（input/select/textarea 及其外层字段容器）替换，共 7 处。

**未做（有意保留，已在报告中说明）**：对话输入区外壳 `border-line bg-surface-raised`（`AIChat.tsx` 约 5459 行）保持 `line`——它已用 `shadow-soft` + 抬升底色区分层次，改成 3:1 实线会破坏"落地式输入条"的观感；若要严格执行 1.4.11，需连同阴影一起去掉，属于重设计而非收尾。

### 7.1 P0 收尾后续（仍可做，不阻塞）

| # | 事项 | 位置 | 验收 |
| :--- | :--- | :--- | :--- |
| 1' | 把 `text-[12.5px]`（7 处）归一到 13px，去掉半像素字号 | `grep -rn 'text-\[12\.5px\]' src/components` | 无半像素字号 |
| 2' | 学习卡片里的 `border-line/70` 字段框（2 处）纳入 `border-control` | `StudyChatCard.tsx:163`、`StudyWorkspace.tsx:133` | 与 P2 复习改版同批做 |

### P1（需评审后再动）

| # | 事项 | 说明 |
| :--- | :--- | :--- |
| 6 | Agent 面板 tab 去灰槽，与 `SegmentedControl` 对齐 | `AgentPanel.tsx` 的 `bg-sunken p-0.5` 灰槽 → 浮起胶囊 |
| 7 | 知识库外壳对齐（文档树行高、阅读列 40ic、选中态） | 不动 BlockNote 内嵌样式 |
| 8 | 若确认需要 Select/Combobox：按第 2.3 节引入 `@base-ui/react@1.9.0`，先只做 1 个，量一次产物再继续 | 首屏 gzip 必须仍 ≤300 kB |
| 9 | 图标统一 `stroke 1.5`（108 处内联 svg，逐屏替换，不做一次性大改） | 允许分屏提交 |
| 10 | 自托管 Latin 子集（Manrope/Inter）替代外部字体请求 | 与「AI 味」相关，但涉及字体文件体积，先评估 |

### P2

| # | 事项 | 说明 |
| :--- | :--- | :--- |
| 11 | 学习/复习四档评级从 4 色相收敛为「单色 + 强度 + 图标」 | `ReviewSession.tsx:12-21` |
| 12 | Live2D 舞台外壳对齐（不改 canvas 层级与禁玻璃规则） | 若要做手势/共享转场，此时才评估 `motion@15 + LazyMotion`，并锁进舞台 chunk |
| 13 | MCP 配置页维持现状（`SHOW_INTEGRATIONS=false`，当前不可见） | 恢复可见前不投入 |

---

## 8. 复现实验（供前端复核）

```bash
# 1) 体积基线
git checkout main && npm run build    # 记录 dist/assets 下 index-*.js / *.css 的 gzip 行

# 2) 试点对比
git checkout feat/visual-p0-tone-rules && npm run build

# 3) 库体积（独立实验台，不污染仓库 package.json）
mkdir /tmp/sizelab && cd /tmp/sizelab   # vite8 + react19 + tailwind4
npm i @base-ui/react@1.9.0 @radix-ui/react-dialog @radix-ui/react-switch \
      @radix-ui/react-tabs @radix-ui/react-tooltip @radix-ui/react-popover \
      @radix-ui/react-select @radix-ui/react-dropdown-menu @radix-ui/react-slider \
      react-aria-components@1.23.0 @ark-ui/react@5.40.3 @mantine/core@9.9.1 \
      motion@15 @formkit/auto-animate@0.11.0
# 每个库一个入口（引用同一组 8 原语），逐个 build 并 gzip 计数，与 baseline 相减

# 4) 页面级字号审计（浏览器控制台）
[...document.querySelectorAll('*')]
  .filter(n => n.offsetParent && !n.children.length && n.textContent.trim())
  .filter(n => parseFloat(getComputedStyle(n).fontSize) < 12)
  .map(n => `${getComputedStyle(n).fontSize} :: ${n.textContent.trim().slice(0,20)}`)
```

---

## 9. 风险与反向清单

| 风险 | 影响 | 缓解 |
| :--- | :--- | :--- |
| `--color-fg-muted` 一次性变深，影响 287 处 | 观感整体「变重」一点 | 已实测截图：暗色/浅色均更清晰，无「糊」；如需更轻可只对非文字装饰换回旧值 |
| `--color-accent` 变深 | 选中胶囊底色反差略增 | 影响 1 档亮度，已在明暗截图确认 |
| 设置页去掉灰槽分段 | 与 Agent 面板 tab 暂不一致 | 列在 P1 #6，同一批统一 |
| 错误块改变既有文案 | 依赖"错误："前缀的外部断言 | 已检索：仅 `contextMessages.test.ts` 的构造数据用到该字符串，不涉及渲染断言 |
| 引入组件库 | 首屏预算击穿 | 第 2.2/2.3 节红线 + `manualChunks` + lazy |

**明确不做**：换色板（ΔE 极小）、对称气泡、G² superellipse、AI 紫色、pastel 徽标底、状态圆点 pulse、Mantine 主题化、lucide 整包、`motion` 进首屏。
