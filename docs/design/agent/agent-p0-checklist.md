# P0 实施清单 · Agent 工作台重构

- 适用仓库：`ChanYiCYJ/Lumia-agent`
- 依据：[`agent-design-system.md`](./agent-design-system.md)、[`agent-ui-audit.md`](./agent-ui-audit.md)、[`agent-redesign-prototype.html`](./agent-redesign-prototype.html)
- 范围：只做 UI 层与主题层，不改 `@lumia/core`、不改 MCP/技能宿主逻辑、不改 `lumia-chat`
- 约束：不引入 Tailwind、不引入 motion / xyflow / TanStack、不复制 Tone registry 源码

---

## 0. 依赖变更

| 包 | 版本 | 类型 | 理由 |
| --- | --- | --- | --- |
| `react-markdown` | `^10` | dependencies | 产品级对话必须有 Markdown；Tone 的 StreamMarkdown 依赖 `streamdown`，不采用 |
| `remark-gfm` | `^4` | dependencies | 表格、任务列表、删除线、自动链接 |

不新增：代码高亮库（P0 用等宽字体 + 复制按钮，P1 再评估 shiki）、图标库（内联 SVG）、样式库、动画库、状态库。

安全：`react-markdown` 默认不渲染原始 HTML，**不要**加 `rehype-raw`；外链统一 `target="_blank" rel="noreferrer noopener"`。

---

## 1. 文件清单

### 1.1 新增

| 路径 | 职责 | 关键导出 |
| --- | --- | --- |
| `src/styles/tone/tokens.css` | Tone Tier2 语义变量（Light/Dark），从 `01-tokens.generated.css` 裁剪 | CSS 变量 |
| `src/styles/tone/base.css` | reset、字体栈、滚动条、焦点环、选区、`prefers-reduced-motion` | — |
| `src/styles/tone/app.css` | 三栏布局与组件样式，只消费 Tier2 | — |
| `src/lib/theme.ts` | 主题读写、`matchMedia` 监听、首屏应用 | `getTheme/setTheme/resolveTheme/applyTheme` |
| `src/lib/themeProvider.tsx` | React Context 与 `useTheme()` | `ThemeProvider`、`useTheme` |
| `src/lib/useStickyScroll.ts` | 吸底滚动（上滑 2px 解钉、ResizeObserver、程序化滚动屏蔽） | `useStickyScroll(ref, deps)` |
| `src/lib/chatTypes.ts` | 消息/计划/工具/运行状态类型（UI 层，不替代 core 合同） | `ChatMessage`、`PlanStep`、`ToolCall`、`RunState` |
| `src/components/ui/primitives.tsx` | Button、IconButton、Badge、Segmented、StatusDot、EmptyState、Field、Section | 同名组件 |
| `src/components/shell/AppShell.tsx` | 三栏骨架、断点、快捷键 | `AppShell` |
| `src/components/shell/Sidebar.tsx` | 240/64 两档、分组导航、当前运行指示 | `Sidebar` |
| `src/components/shell/TopBar.tsx` | 面包屑、运行状态胶囊、上下文开关 | `TopBar` |
| `src/components/shell/ContextPanel.tsx` | 300px 默认、240–420 拖拽、宽度持久化、≤1024 覆盖层 | `ContextPanel` |
| `src/components/chat/ChatPage.tsx` | 对话页组合、状态编排、发送/停止 | `ChatPage` |
| `src/components/chat/MessageList.tsx` | 消息列表、吸底、空态 | `MessageList` |
| `src/components/chat/MessageItem.tsx` | 用户/助手消息、元信息、复制/重试 | `MessageItem` |
| `src/components/chat/Markdown.tsx` | `react-markdown` + `remark-gfm` + 代码块外壳 | `Markdown` |
| `src/components/chat/Composer.tsx` | 自适应高度、@ 文件、Agent/模型/Skills、发送/停止 | `Composer` |
| `src/components/chat/PlanCard.tsx` | 执行计划 1–4 步与状态 | `PlanCard` |
| `src/components/chat/ThinkingBlock.tsx` | 思考块，默认收起 | `ThinkingBlock` |
| `src/components/chat/ToolCallCard.tsx` | 工具调用折叠卡、I/O 懒序列化、错误与重试 | `ToolCallCard` |
| `src/components/agents/AgentsPage.tsx` | 定义/实例/任务/协作四视图（P0 只读 + 演示交互） | `AgentsPage` |

### 1.2 修改

| 路径 | 改动 |
| --- | --- |
| `package.json` / `package-lock.json` | 新增两个依赖 |
| `src/main.tsx` | 挂载 `ThemeProvider`，保留 `StrictMode` |
| `src/App.tsx` | 替换为 `AppShell` + 路由状态（`chat | agents | ...`），移除自检面板 |
| `src/styles.css` | 只保留入口：`@import` 四个文件 + 少量页面级样式；删除旧深色/青色规则（实施时先保留，最后一步删） |

### 1.3 不改

`src/lib/desktop/*`、`src/lib/skills/*`、`electron/*`、`@lumia/core` 合同；技能安装/授权/审计逻辑保持原样，只在 Skills 页换 UI（P2）。

---

## 2. 实施顺序与完成定义

| 步骤 | 内容 | 完成定义（DoD） |
| --- | --- | --- |
| S0 | 复制并裁剪 tokens，落 `tokens.css` / `base.css` | 打开应用无报错；`getComputedStyle` 能取到 `--tone-bg` 等变量；Light/Dark 手切无残留旧色 |
| S1 | `theme.ts` + `ThemeProvider` + `main.tsx` | 三档主题可切、刷新保持、System 跟随系统变化；首屏无闪白 |
| S2 | `AppShell` + `Sidebar` + `TopBar` | 240/64 折叠；`⌘B`；1024 以下自动 64；焦点顺序正确 |
| S3 | `ContextPanel` | 240–420 拖拽；双击复位 300；`⌘J` 开关；宽度持久化；≤1024 覆盖层 + Esc 关闭 |
| S4 | `primitives` + `ChatPage` 静态结构 | 空态、消息、计划、工具卡可渲染真实 props；无假数据硬编码 |
| S5 | `Markdown` + `Composer` | GFM 表格/任务列表/代码块/长链接正确；代码块可复制；输入框 56–168px 自适应；Enter 发送、Shift+Enter 换行 |
| S6 | 吸底滚动 + 流式更新 | 流式时不抖；上滑解钉；回到底部按钮出现/消失正确；200 条消息滚动无明显掉帧 |
| S7 | `AgentsPage` 四视图（只读） | 定义/实例/任务/协作均来自 props；无数据时显示空态；演示数据带徽标 |
| S8 | 删除旧样式、回归 | `styles.css` 只留入口；`npm run lint`、`npm run build`、`npm test` 通过 |

---

## 3. 关键实现约定

### 3.1 主题

```ts
// src/lib/theme.ts
export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_KEY = 'lumia.theme';

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode): void {
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}
```

- 首屏防闪：`index.html` 内联 6 行脚本，挂载前读 `localStorage` 并写 `data-theme`；不引用外部脚本（CSP）。
- `ThemeProvider` 只监听 `matchMedia` 变化，卸载时移除监听。
- 不写 `prefers-color-scheme` 的 CSS 分支，避免与手动选择冲突。

### 3.2 Context Panel 宽度

```ts
export const CTX_MIN = 240;
export const CTX_MAX = 420;
export const CTX_DEFAULT = 300;
export const CTX_KEY = 'lumia.contextWidth';

export function clampCtxWidth(w: number): number {
  return Math.min(CTX_MAX, Math.max(CTX_MIN, Math.round(w)));
}
```

- 拖拽手柄 4px，命中区 8px，`cursor: col-resize`；拖拽中 `user-select: none`。
- 只在 `>1024` 生效；`≤1024` 用 `position: absolute` 覆盖层 + 遮罩，`z-index` 沿用 base/sticky/header/dock/modal/popover/toast/tooltip 阶梯。
- 持久化写 `localStorage`，读写失败静默回默认值（localStorage 可能被禁用）。
- 键盘：手柄 `role="separator"`、`aria-orientation="vertical"`、`aria-valuemin/max/now`，方向键 ±8px，Home/End 到边界。

### 3.3 对话状态

`RunState = 'idle' | 'thinking' | 'planning' | 'running' | 'tool' | 'waiting' | 'completed' | 'failed'`。

- 状态由外部（桥事件）驱动，组件不自己造状态机。
- 状态到 UI 的映射固定：计划步骤、工具卡、状态胶囊、Composer 按钮同源。
- 断言：不存在"胶囊显示执行中、停止按钮已消失"这类分叉。

### 3.4 吸底滚动

- 阈值 64px；上滑累计 >2px 解钉；`wheel deltaY < 0` 立即解钉；触摸上滑 >6px 解钉。
- `ResizeObserver` 监听内容高度，钉住时滚到底。
- 程序化滚动期间用时间戳屏蔽中间帧，避免误判为用户上滑。
- 仅在 `messages.length` 或最后一条内容变化时触发。

### 3.5 演示数据

P0 允许用 props 注入演示数据，但必须满足：
- 页面顶部显示「演示数据 · 非真实运行」；
- 不显示虚构的计费金额与 token 统计；
- 不写"已连接""已安装"等真实状态断言；
- 代码中演示数据集中在 `src/components/**/__demo__.ts`，生产构建可通过环境变量剔除（可选）。

---

## 4. 验收截图（提交到 `docs/design/agent/screenshots/`）

| 文件名 | 视口 | 内容 |
| --- | --- | --- |
| `p0-1440-light-empty.png` | 1440×900 | 空态 + 建议项 |
| `p0-1440-light-running.png` | 1440×900 | 计划 + 工具卡 + 流式 |
| `p0-1440-dark-running.png` | 1440×900 | 同上，Dark |
| `p0-1440-failed.png` | 1440×900 | 失败步骤 + 错误块 + 重试 |
| `p0-1440-agents.png` | 1440×900 | Agents 定义列表 |
| `p0-1024-overlay.png` | 1024×700 | Context Panel 覆盖层 |
| `p0-1920-wide.png` | 1920×1200 | 内容列不拉伸 |
| `p0-drag-width.png` | 1440×900 | 拖拽到 420px 后 |

截图要求：真实运行截图（非原型），窗口标题栏外框可裁掉；Light/Dark 各一张同状态对照。

---

## 5. 测试点

### 5.1 单元（vitest）

| 目标 | 用例 |
| --- | --- |
| `resolveTheme` | light/dark 原样返回；system 跟随 `matchMedia`；非法值回落 system |
| `clampCtxWidth` | 200→240、500→420、300→300、小数取整 |
| 吸底判定 | 距底 ≤64 保持钉住；上滑 3px 解钉；程序化滚动不误判 |
| `ToolCallCard` I/O | 未展开不序列化；循环引用不抛错；>64k 截断 |

### 5.2 手动

1. 主题：三档切换 + 刷新 + 系统切换（改系统外观后 1s 内跟随）。
2. 侧栏：`⌘B`、1024 边界、折叠后 tooltip、Tab 焦点环可见。
3. 上下文：拖拽到 240/420 卡住；刷新保持；双击复位；`⌘J`；覆盖层 Esc 关闭且焦点回到触发按钮。
4. 对话：Enter/Shift+Enter、输入框高度上限、停止后状态一致、失败重试保留上下文。
5. Markdown：表格、任务列表、代码块、超长链接、`<script>` 不执行、外链新窗口。
6. 滚动：流式 30s 不掉底、上滑解钉、回到底部按钮、200 条消息。
7. 降级：`prefers-reduced-motion: reduce` 下动效为 0ms；禁用 localStorage 时主题与宽度回落默认值且不报错。
8. 对比度：用 DevTools 检查 `ink-faint` 在 `bg/surface/recessed` 三种底上 ≥4.5:1，`border-control` ≥3:1。

---

## 6. 风险与回滚

| 风险 | 应对 |
| --- | --- |
| tokens 裁剪漏变量导致局部透明/黑块 | 保留原文件对照表；只删 `@font-face`/glass/chart 段；逐屏回归 |
| Markdown 引入后包体增大 | 路由级动态 import；代码高亮延后 |
| 拖拽与 Electron 窗口拖拽冲突 | 手柄区域 `-webkit-app-region: no-drag`；标题栏保持 `drag` |
| 1024 覆盖层遮挡输入框 | 覆盖层只覆盖主区，不覆盖 Composer；Esc 必关 |
| 旧样式残留 | S8 一次性删除，删除前用截图对比 |

回滚：所有改动在 `docs/agent-ui-redesign` 分支；P0 不触碰 core 与宿主逻辑，回滚只需还原 `src/` 与 `package.json`。

---

## 7. 演示数据与未实现项（PR 必须注明）

- Agents 页的定义/实例/任务/协作数据全部为演示数据，没有真实注册表、CRUD、实例控制。
- 技能页（Skills）P0 不改造，入口保留现状；安装/授权/审计逻辑不变。
- Diff 视图、产物画布、协作 DAG 编辑不在 P0。
- 代码高亮、消息分支、附件预览不在 P0。
- 原型 HTML 中的流式输出、运行时长、计划进度均为本地模拟，不代表真实运行时。
