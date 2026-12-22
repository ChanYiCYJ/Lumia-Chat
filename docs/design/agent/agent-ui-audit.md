# Lumia Agent Desktop · 现有界面审计

- 审计对象：`ChanYiCYJ/Lumia-agent` `main` @ `006e1f3`（2026-12-17 00:57 +08:00）
- 审计方式：只读 clone + `npm ci --ignore-scripts`（跳过 node-pty 原生构建）+ 本地 Vite 渲染 + 假桌面桥注入 + headless Chrome / CDP 截图与 DOM 度量
- 证据：`docs/design/agent/screenshots/agent-*.png`（1180×780 实际窗口、1440×900、900×620 最小窗口）
- 约束：**未修改任何仓库源码**；假桥仅存在于临时 harness，不进入仓库

> 说明：本文只描述现状与问题，不包含设计方案。设计方案见 `agent-design-system.md`。

---

## 1. 技术栈

| 层 | 现状 | 证据 |
| --- | --- | --- |
| 运行时 | Electron 38.8.6 | `package.json` |
| UI | React 19.3 + react-dom 19.3 | `package.json` |
| 构建 | Vite 8.4（renderer）+ esbuild（main/preload） | `vite.config.ts`、`scripts/build-electron.mjs` |
| 语言 | TypeScript 6.0，`type: module` | `tsconfig.json` |
| 样式 | **原生 CSS 单文件 754 行**，无 Tailwind、无 CSS Modules、无 CSS-in-JS | `src/styles.css` |
| 路由 | **无**。单页，`src/main.tsx` 直接挂载 `App` | `src/main.tsx`、`src/App.tsx` |
| 状态 | React `useState` + 局部 `useCallback`，无全局 store | `App.tsx`、`SkillsPanel.tsx` |
| 桌面通信 | `window.lumiaDesktop` 窄桥，25 个白名单 IPC 通道 | `electron/main.ts`、`electron/preload.ts`、`src/lib/desktop/types.ts` |
| 核心领域 | `@lumia/core`（`file:vendor/lumia-core-0.0.0.tgz`） | `package.json`、`vendor/` |
| 图标 | 无图标库，界面基本无图标 | `styles.css` |

窗口配置（`electron/main.ts:471-496`）：1180×780，最小 900×620，`backgroundColor: #0b0f17`，`Menu.setApplicationMenu(null)`，无托盘、无快捷键、无多窗口。

---

## 2. 路由与页面结构

```
index.html
└─ src/main.tsx (createRoot)
   └─ App.tsx              366 行：宿主信息 / 工作区 / 技能 / 自检 / 权限 / 审计
      ├─ SkillsPanel.tsx   816 行：已安装技能 / 搜索 / 安装进度 / 调用记录 / 审计 / 授权
      └─ （无其它页面组件）
```

- **没有导航层**：没有 Sidebar、没有 tab、没有 URL 路由；所有功能平铺在一张长页上。
- 页面高度：1180×780 视口下 `document.scrollHeight = 1429px`，约 **1.83 屏**。
- 断点只有一个：`@media (max-width: 860px)`（`styles.css:721,745`）。而窗口最小宽度是 900px，**该断点在实际窗口中永不触发**。

---

## 3. 组件结构（真实 DOM 层级）

```
.app (max-width 1180, padding 28/26)
├─ header.hero           品牌 + 版本/平台/端口 pill
├─ .banner (fatal|notice|info)  条件渲染
├─ main.grid (2 列, gap 14)
│  ├─ section.card  宿主          3 组 KV + 3 个能力 chip
│  ├─ section.card  工作区        刷新按钮 + 路径 + 最多 8 条文件
│  ├─ section.card.wide 技能      → SkillsPanel（内部再分 2 列）
│  ├─ section.card.wide 宿主自检   6 个按钮 + 操作日志
│  ├─ section.card.wide PTY 输出   条件渲染，关闭全部 + <pre>
│  ├─ section.card  权限矩阵       14 项权限 + 内层滚动
│  └─ section.card  最近审计       8 条记录
└─ footer                3 条状态文本
```

SkillsPanel 内部（`SkillsPanel.tsx:489-814`）：

```
section.card.wide.skills-card
├─ .card-head            技能 · 共 N · 异常 N · 刷新
├─ .banner ×3           桥不可用 / 错误 / 提示
├─ .skills-columns (2 列)
│  ├─ 已安装 / 已发现    .skill-list (max-height 320, 内层滚动)
│  │  └─ .skill-row × N  名称+坐标 / 描述 / 5 个 pill / 能力数 / 2 条告警
│  │     └─ .skill-row-actions  调用 · 授权 · 升级 · 卸载（竖排 4 个按钮）
│  └─ SkillHub 搜索      input + 搜索 + 说明 / 结果行（安装按钮）
├─ 安装进度              阶段条 + 百分比 + message
├─ .skills-columns (2 列)
│  ├─ 调用记录           status + coordinate + detail + 时间
│  └─ 技能审计           同左
└─ 安全结论 banner
```

模态：`confirm`（安装/升级/卸载三态文案）与 `authorization`（逐能力 checkbox + 高风险二次勾选），见 `SkillsPanel.tsx:716-813`。

---

## 4. 样式系统

| 项 | 现状 | 问题 |
| --- | --- | --- |
| Token | `:root` 12 个变量：`--bg #0b0f17`、`--panel #121926`、`--border #223049`、`--text #e6edf7`、`--muted #8798b2`、`--accent #5eead4`、`--accent-strong #22d3ee`、`--warn`、`--danger`、`--ok` | 只有一套深色；无字号/间距/圆角/动效/层级 token |
| 主题 | `color-scheme: dark` 写死，无 Light/System | 无法随系统切换 |
| 背景 | body 两层 radial-gradient（青色 12% / 8%）+ 深底 | 大面积彩色光晕，违反新规范 |
| 卡片 | `linear-gradient(180deg, rgba(18,25,38,.96), rgba(15,22,34,.96))` + 1px 边框 | 每模块一张大卡，卡片套卡片 |
| 品牌块 | `linear-gradient(135deg, accent, accent-strong)` + 青色投影 | 渐变 + 发光 |
| 圆角 | 4 / 10 / 13 / 999（散落） | 无阶梯，pill 滥用 |
| 字号 | 11 / 12 / 12.5 / 13 / 14 / 22（散落） | 无阶梯，12.5 这类半像素值 |
| 阴影 | `0 8px 26px rgba(34,211,238,.25)` 等 | 带色彩的发光阴影 |
| 字体 | `Segoe UI, PingFang SC, Microsoft YaHei, system-ui` | 无字重/字形规范 |
| 动效 | 无 transition 定义；hover 仅颜色变化 | 无动效规范，也无 reduced-motion |

---

## 5. 业务逻辑与数据流

```
main.tsx
└─ App
   ├─ getDesktopBridge() → window.lumiaDesktop | null
   ├─ getStatus() → DesktopStatus（宿主、能力、origin、policy）
   ├─ workspace.list('.') → 文件列表
   ├─ audit.tail(8) → 最近审计
   ├─ onEvent() → pty:data / pty:exit / workspace:changed / skills:install-progress
   └─ runAction(label, task) → busy + actionLog（最多 40 行）
SkillsPanel
   ├─ createSkillsHost({bridge}) → status / list / search / install / update / uninstall / grant / revoke / invoke
   ├─ host.onProgress() → 安装进度（保留 8 条）
   └─ host.recentActivity(30) → 技能审计（过滤 skill.*）
```

- 数据全部来自窄桥，UI 不做文件系统/CLI 操作（`SkillsPanel.tsx` 顶部注释明确此红线）。
- 桥不可用时：`App` 显示致命 banner，`SkillsPanel` 显示 "技能管理需要在 Electron 宿主中运行"。
- 业务状态机完整（安装阶段 8 个：resolving → downloading → scanning → verifying → authorizing → installing → indexing → done），但**状态表达只靠 pill 与进度条**。

---

## 6. 功能入口清单（按界面顺序）

1180×780 下实测：**6 个卡片、24 个按钮、1 个输入框、1.83 屏滚动、2 处内层滚动**。

| # | 区域 | 入口 | 类型 | 归属 | 建议 |
| --- | --- | --- | --- | --- | --- |
| 1 | Hero | 版本 / 平台 / 端口 3 个 pill | 信息 | 开发诊断 | 降级到设置「关于」 |
| 2 | 宿主 | Electron/Chromium/Node/本地 origin 4 组 KV | 信息 | 开发诊断 | 隐藏，移到设置-诊断 |
| 3 | 宿主 | PTY / MCP / safeStorage 3 个能力 chip | 信息 | 开发诊断 | 移到 Context Panel「运行环境」 |
| 4 | 工作区 | 根路径 + 刷新 | 操作 | 用户 | 保留，合并进 Context Panel 文件上下文 |
| 5 | 工作区 | 文件/目录列表（最多 8） | 信息 | 用户 | 保留，改为项目/文件树 |
| 6 | 技能 | 共 N / 异常 N | 信息 | 用户 | 合并为 Skills 页统计 |
| 7 | 技能 | 刷新 | 操作 | 用户 | 移除（自动刷新） |
| 8 | 技能 | 每个技能：调用 | 操作 | 用户 | 保留，主操作 |
| 9 | 技能 | 每个技能：授权 | 操作 | 用户 | 合并进「详情/安全」 |
| 10 | 技能 | 每个技能：升级 | 操作 | 用户 | 收进「⋯」或详情 |
| 11 | 技能 | 每个技能：卸载 | 操作（危险） | 用户 | 收进「⋯」+ 二次确认 |
| 12 | 技能 | 5 个状态 pill（来源/版本/状态/风险/扫描） | 信息 | 用户 | 减到 2 个（状态 + 风险），其余进详情 |
| 13 | 技能 | SkillHub 搜索 input + 搜索 | 操作 | 用户 | 保留，合并进 Skills 页 |
| 14 | 技能 | 搜索结果：安装 | 操作 | 用户 | 保留 |
| 15 | 技能 | 安装进度 | 信息 | 用户 | 改为任务卡 / Context Panel |
| 16 | 技能 | 调用记录 | 信息 | 用户 | 合并进 History / 运行详情 |
| 17 | 技能 | 技能审计 | 信息 | 开发诊断 | 移入设置-审计 |
| 18 | 技能 | 安全结论 banner | 信息 | 用户 | 合并进授权弹窗 |
| 19 | 宿主自检 | 刷新状态 / 执行 node / 新建 PTY / 读取审计 / 安全存储 / 越界读取 | 6 个操作 | 开发诊断 | **全部隐藏**（放到开发者面板，默认关闭） |
| 20 | 宿主自检 | 操作日志 | 信息 | 开发诊断 | 隐藏 |
| 21 | PTY | 输出 + 关闭全部 | 操作 | 开发者 | 移入 Tools / 终端页 |
| 22 | 权限矩阵 | 14 项权限 | 信息 | 开发诊断 | 移入设置-安全 |
| 23 | 最近审计 | 8 条 | 信息 | 开发诊断 | 移入设置-审计 |
| 24 | 页脚 | 3 条安全声明 | 信息 | 开发诊断 | 隐藏 |
| 25 | 弹窗 | 安装/升级/卸载确认 | 操作 | 用户 | 保留，统一 Dialog |
| 26 | 弹窗 | 逐能力授权（含高风险二次确认） | 操作 | 用户 | 保留，改为 Drawer/Dialog |

**结论**：26 类入口里，面向最终用户的只有 6–7 类；**约 2/3 是开发诊断入口直接暴露在首屏**。

---

## 7. 不合理实现

| 严重度 | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| P0 | 首屏是开发自检面板，不是 Agent 工作台 | `App.tsx:206-306`「宿主自检」6 个按钮 | 产品无主任务入口 |
| P0 | 无导航 / 无多页面 | 无 router，全部平铺 | 功能无法扩展，入口必然继续堆 |
| P0 | 技能每行 4 个竖排按钮，列表内滚动 320/690px | 实测 `clientHeight 320 / scrollHeight 690`；`SkillsPanel.tsx:549-580` | 主操作与危险操作同级，误触风险 |
| P0 | 最小窗口 900px 时仍强制双列，技能区被压到 833px 内再分两列（388.5px×2） | `styles.css:434-438`，实测 `gridTemplateColumns: 388.5px 388.5px` | 内容拥挤、大量截断 |
| P1 | 深色写死 + 青色渐变光晕 + 渐变卡片 | `styles.css:2-36, 133-160` | 与新设计哲学（禁渐变/玻璃/大卡片）直接冲突 |
| P1 | 无 token 分层，字号出现 12.5px、圆角 13px | `styles.css` 全文 | 无法统一，改版成本高 |
| P1 | 同一信息重复出现：技能审计 + 最近审计；权限矩阵 + 页脚安全声明 | `App.tsx:331-355`、`SkillsPanel.tsx:693-714` | 信息噪声 |
| P1 | 5 个 pill 并列 + 2 条告警文案，单行信息密度过高 | `SkillsPanel.tsx:523-547` | 扫描困难 |
| P2 | 无空态设计（仅一行 "工作区为空"） | `App.tsx:199` | 新用户无引导 |
| P2 | 无加载态（仅 "连接宿主中…" 与 "加载中…"） | `App.tsx:123,340` | 无骨架/进度 |
| P2 | 无键盘操作、无 focus 样式规范 | `styles.css` 无 `:focus-visible` | 可访问性缺失 |
| P2 | 混用中英文技术词（DIR/FILE/ok/denied） | `App.tsx:194`、审计列表 | 语言不一致 |
| P2 | 页面无滚动容器约束，body 直接滚动 | 实测 `body overflow: visible`，高度 1429 | 与固定窗口的滚动体验差 |

---

## 8. 可复用资产

| 资产 | 位置 | 复用方式 |
| --- | --- | --- |
| 窄桥合同 | `src/lib/desktop/types.ts`（605 行） | 原样保留，UI 重构不得改合同 |
| 技能宿主适配 | `src/lib/skills/hostClient.ts`、`uiModel.ts` | 原样保留；`uiModel` 的 label/tone 映射可复用于新组件 |
| 安装阶段机 | `types.ts: SkillInstallProgressEvent` 8 阶段 | 直接映射为新「执行状态」 |
| 授权流程 | `SkillsPanel.tsx:761-813` | 逻辑保留，重做为 Dialog |
| 事件订阅 | `bridge.onEvent` | 保留，接入任务状态 |
| 视觉资产 | 无 | **没有可复用视觉资产，全部重做** |

---

## 9. 对重构的硬约束

1. 不引入路由也可以做出三层布局，但**建议引入轻量路由**（或明确的状态机）承载 Chat / Agents / Tasks / Skills 等页面。
2. 桥合同与 25 个 IPC 通道不可改；UI 只能消费 `window.lumiaDesktop`。
3. Electron `sandbox: true` + CSP `script-src 'self'`：**不能引入 CDN 字体/图标/脚本**，所有资源本地打包。
4. 窗口最小 900×620：设计必须在该尺寸下可用，不能依赖 860px 断点。
5. 禁止在 renderer 执行 Shell / 读文件；所有能力经桥。
6. `web-dist/` 可能托管 lumia-chat 构建产物（`electron/main.ts`），重构时不要假设 renderer 一定是 React 页面。

---

## 10. 审计结论

现有界面是 **T0 开发自检面板**，不是产品界面：

- 结构上：单页平铺、无导航、无三层空间；
- 视觉上：深色写死、青色渐变、卡片堆叠，与新设计哲学冲突；
- 信息上：26 类入口中约 2/3 是开发诊断，用户主任务（对话 / Agent 管理）完全没有入口；
- 资产上：**只有通信层与业务状态机可复用，视觉层需要整体重做**。

因此本轮不是"改皮肤"，而是**重建 Shell 与信息架构**；Tone UI 只作为规则与组件结构参考，不直接覆盖到现有页面上。
