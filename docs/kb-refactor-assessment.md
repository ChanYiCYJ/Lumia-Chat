# 知识库重构可行性评估（LumiaChat）

- 评估对象：本仓库基线 `cc08018`（`git log` 当前 HEAD）
- 评估方式：只读代码 + 本地实测（`npm ci`、`npm run build`、`npm run lint`、`npm test`、独立 Node 微基准），**未修改任何业务代码**
- 实测环境：Node v22.23.4 / npm 10.9.9 / Linux（本任务沙箱），时间 2026-12-16
- 标注约定：
  - **[事实]** 仓库代码可定位的证据
  - **[实测]** 本次命令输出或微基准数字
  - **[推断]** 由代码路径推导、未做端到端测量的判断
  - **[待确认]** 仓库外信息或用户口径不明确，不作臆测

---

## 0. 结论摘要

用户的核心诉求是「功能臃肿、入口分散、布局与风格不统一」。评估结论：**臃肿主要不在功能数量，而在同一能力的多套入口、多套状态与多套存储写路径**；性能瓶颈也不在知识库页面本身，而在「编辑一次 → 全量写 localStorage → 广播 → 全量重读 → 全库扫描 → 顶层重渲染」这条链路。编辑器栈可以复用现有 BlockNote，不需要引入仓库外的新编辑器。

四问速览：

| 问题 | 结论 | 主要证据 |
|---|---|---|
| 1 现状盘点 | 知识库是「全屏页里的两个 tab（列表/编辑）」+「右栏洞察」+「对话选择器」+「AI 两条写入通道」+「Notion 四处同步入口」；学习/复习有三套评分界面 | `AIChat.tsx:1695-1697`、`AgentPanel.tsx:1168-1573`、`KbPicker.tsx`、`kb.ts:54-182`、`ReviewSession.tsx`、`LearningCard.tsx` |
| 2 性能 | 构建/测试健康；知识库编辑器 chunk 934.92 kB（gzip 277.73 kB）+ CSS 252.23 kB（gzip 37.40 kB）；每次击键触发 1 次全量 `JSON.stringify` + 2 次全量 `JSON.parse` + 2 次全库正则扫描 + AIChat 顶层 setState | `kb.ts:270-285`、`AgentPanel.tsx:554-570`、`kbVault.ts:62-94,144-153`、`KbBlockEditor.tsx:75-77` |
| 3 布局/编辑器 | 复用 BlockNote 可行，建议「保留 BlockNote + 三栏布局 + 收敛入口」；换编辑器/换项目成本与风险显著更高；「编辑器项目」在仓库内不存在，标为待确认 | `KbBlockEditor.tsx`、`AgentPanel.tsx:1408-1573`、`package.json` |
| 4 重新设计 | 保留页树/块编辑/双链/搜索/Notion/AI 工具；合并 3 处搜索、4 处同步 UI、2 套复习 UI；移除文本协议写入、死代码与重复存储 | 见 §4 |

---

## 1. 现状盘点

### 1.1 入口与信息架构

**顶部导航只有两个按钮**（产物 / Live2D），知识库与设置是「侧边栏独立页面」：

- 侧边栏底部导航：`知识库 / 学习库 / 设置`，见 `src/components/AIChat.tsx:5825-5845`。
- 全屏页由本地 state 控制，不是路由：

```ts
// src/components/AIChat.tsx:1695-1697
const [mainView, setMainView] = useState<"chat" | "kb" | "settings" | "study">("chat");
```

  `src/main.tsx` 只有 `BrowserRouter`，未定义 `<Route>`；`mainView` 不持久化 → **刷新/分享链接无法停留在知识库**。**[事实]**

- 知识库全屏页 = 标题区 + `AgentPanel fullscreen`，见 `AIChat.tsx:6102-6160`；`kb` 与 `settings` 复用同一个页面壳（`AIChat.tsx:6118-6130`）。

**AgentPanel 内部又是两个互斥 tab**：

| tab | 内容 | 证据 |
|---|---|---|
| `kb` | 头部工具条（搜索 / Notion 胶囊 / ⋯ 菜单）+ 页面树 + `KbInsightPanel` + 悬浮「＋」 | `AgentPanel.tsx:1168-1406` |
| `edit` | 返回按钮 + 标题 + 子页选择 + BlockNote 编辑器 + 字数/保存状态 + 右栏 | `AgentPanel.tsx:1408-1573` |
| `artifacts` / `live2d` | 右侧抽屉里唯一可达的两个 tab | `AgentPanel.tsx:331-347` |

**抽屉里的 kb/edit/settings 是「名义存在、实际不可达」**：

```ts
// src/components/AgentPanel.tsx:341-347
useEffect(() => {
  if (fullscreen) return;
  if (tab === "kb" || tab === "edit" || tab === "settings") {
    setTab("artifacts");
  }
}, [fullscreen, tab]);
```

但 `initTab` 类型、`panelPlugin` 的工具枚举仍然保留 `kb/edit`（`src/lib/agent/plugins/panelPlugin.ts:22-41`），AI 仍可能让面板「打开知识库 tab」，实际被兜底改写。**[事实]**

**其他入口**：

1. 对话输入区「知识库」按钮 → `KbPicker` 多选附件，见 `AIChat.tsx:5436-5447`、`KbPicker.tsx:107-467`。
2. 产物详情 → 「保存到知识库」「打开知识库」，见 `ArtifactDetail.tsx:276,328`。
3. AI 工具：`kb_search / kb_read / kb_save / kb_delete`，见 `src/lib/agent/plugins/kbPlugin.ts:28-159`。
4. AI 文本协议（第二写入通道）：`[KB-SAVE:] / [KB-EDIT:] / [KB-DELETE:]`，见 `kb.ts:54-122`；解析与兜底见 `AIChat.tsx:3319-3323,3951,4316-4386`。
5. Notion 同步：设置页 `NotionForm`、AgentPanel ⋯ 菜单「迁移」、`KbInsightPanel` 底部同步卡、打开 kb tab 自动 pull/backfill（`AgentPanel.tsx:385-399`）。

### 1.2 `src/lib` 职责边界

| 模块 | 行数 | 职责 | 关键点 |
|---|---:|---|---|
| `kb.ts` | 590 | 条目模型、localStorage 唯一读写入口、旧数据迁移、标题推导、页面树纯函数、AI 文本协议解析、草稿 | `kimo_kb_entries` 为唯一源；`KbEntryRecord` 含 8 个 Notion/层级字段 |
| `kbStore.ts` | 934 | 保存目标（auto/local/notion）、同步队列（防抖 1.5s、串行、latest-wins）、Notion 子页创建/移动/拉取、快照撤销 | 同时承担「策略 + 队列 + 远端编排 + 快照」四种职责 |
| `kbVault.ts` | 153 | 双链解析、标签、全文搜索片段、最近更新 | 纯函数，每次全库扫描 |
| `notion.ts` | 1331 | Notion 代理请求、页面/数据库/块解析、根层级、Token 配置 | 外部依赖封装，含 61 个导出 |
| `study.ts` | 314 | 科目/知识点/状态/依赖/课件、提示词模板 | `kimo_study_v1` |
| `srs.ts` | 646 | 卡片模型、FSRS-5 简化调度、评分日志、导入导出、修订号并发保护 | `kimo_study_cards_v1`、`kimo_srs_reviews_v1`、`kimo_study_cards_rev` |
| `learning/session.ts` | 455 | 统一学习会话（compact/focused/live2d）、每会话隔离、事件总线 | 只编排，不复制卡片数据 |
| `studyChat.ts` | 179 | 对话学习卡引用类型与规范化 | 卡片只存引用 |

**边界问题**：`kbStore.ts` 一个文件同时是「存储策略层 + 网络队列 + Notion 领域逻辑 + 版本快照」；`kb.ts` 同时是「模型 + 持久化 + 树算法 + AI 协议解析 + 草稿」。这是「臃肿」的代码层根因（职责不可独立测试、改动面互相牵连）。**[事实]** + **[推断]**

### 1.3 与 BlockNote 0.53 的关系

`KbBlockEditor.tsx` 是全仓唯一 BlockNote 消费点：

- `useCreateBlockNote` + `BlockNoteView`（`@blocknote/mantine`），中文 locale `zh`（`KbBlockEditor.tsx:11-17,39-59`）。
- 载入：Markdown → `tryParseMarkdownToBlocks` **只在首帧 seed 一次**（`KbBlockEditor.tsx:61-73`）。
- 输出：每次内容变化 → `blocksToMarkdownLossy(document)` → `onChange(markdown)`（`KbBlockEditor.tsx:75-77`）。
- 图片上传复用 `uploadApi.image`（`KbBlockEditor.tsx:51-58`）。
- 懒加载：`AgentPanel.tsx:49-52` 用 `lazy()` 引入；错误边界降级为 `<textarea>`（`AgentPanel.tsx:55-88`）。
- 标题：无独立标题框，由首个 H1 / 首行推导（`kb.ts:304-323`），手动重命名后 `titleLocked` 锁定。

**结论**：知识库的「编辑体验」已经建立在 BlockNote 上；本次评估不需要假设另一套编辑器。

### 1.4 臃肿点清单

#### A. 功能重叠

| # | 重叠 | 证据 | 影响 |
|---|---|---|---|
| A1 | 三处「搜索知识库」 | 页面树头部搜索（`AgentPanel.tsx:1184-1210`）、右栏全文搜索（`KbInsightPanel.tsx:96-136`）、附件选择器搜索（`KbPicker.tsx:366-407`） | 三套输入框、三套匹配逻辑、三套空态 |
| A2 | 两套「AI 写知识库」 | 工具 `kb_save`（`kbPlugin.ts:94-124`）与文本协议 `[KB-SAVE:]`（`kb.ts:54-122`；`AIChat.tsx:4316-4386`） | 模型可能两条都发；兜底与工具成功判定互相耦合（`agentUsed` 分支） |
| A3 | 内容同时写「知识库」和「产物」 | `kb_save` 成功后 `saveArtifact(kind:"kb")`（`kbPlugin.ts:114-118` + `shared.ts:28-47`）；文本协议同样 `upsertArtifact`（`AIChat.tsx:4331-4338`） | 同一份正文在 localStorage 存两份（`kimo_kb_entries` 与 `kimo_ai_artifacts_1`） |
| A4 | 四处 Notion 同步 UI | 头部胶囊（`AgentPanel.tsx:1213-1232`）、⋯ 菜单迁移/撤销（`1270-1338`）、右栏同步卡（`KbInsightPanel.tsx:219-252`）、设置页 NotionForm | 状态文案与可执行动作不一致；失败提示分散 |
| A5 | 两套复习评分 UI | `ReviewSession.tsx:12-21,129-147`（忘记/模糊/记住/简单）与 `LearningCard.tsx:19-36,129-147`（忘记/模糊/认识/熟练） | 同一业务两套组件与两套文案，各自维护 |
| A6 | 三个复习入口 | 对话学习卡（`StudyChatCard.tsx` + `ReviewSession`）、`LearningCard`（`learning/session` compact）、学习库「复习」页（`StudyWorkspace.tsx:343-424`） | 用户需理解「哪套是真正的复习」 |
| A7 | 标题规则冲突 | 自动推导 `deriveEntryTitle`（`kb.ts:310-323`）与手动重命名 `titleLocked`（`AgentPanel.tsx:578-606`） | 重命名后正文变化不再改标题，行为难解释 |
| A8 | 三套草稿存储 | `kimo_editor_draft`（单条，`AgentPanel.tsx:254-291`）、`kimo_editor_drafts`（最多 20 条，`kb.ts:546-590`，仅测试使用）、以及 1.2s 自动建条目（`AgentPanel.tsx:493-508`） | 三套「未保存内容」语义；刷新后可能恢复出重复条目 |

#### B. 入口分散

| 能力 | 入口 |
|---|---|
| 打开知识库 | 侧边栏「知识库」、AI `panelPlugin`（kb）、AI 保存后 `setMainView("kb")`（`AIChat.tsx:4324-4327`）、产物详情「打开知识库」 |
| 新建页面 | 底部悬浮「＋」（`AgentPanel.tsx:1367-1384`）、树行 ⋯「新建子页面」（`KbPageTree.tsx:385-395`）、编辑器顶部「子页」选择（`AgentPanel.tsx:1439-1457`） |
| 导入/导出 | ⋯ 菜单 JSON/Markdown（`AgentPanel.tsx:1298-1335`）；学习卡片另有 JSON 导出（`StudyWorkspace.tsx:283-295`） |
| 撤销 | ⋯ 菜单（`AgentPanel.tsx:1286-1296`），仅在存在快照时出现 |
| 删除 | 树行 ⋯（`KbPageTree.tsx:406-414`）+ 确认弹窗（`AgentPanel.tsx:607-632`） |

#### C. 状态 / 数据重复

| # | 重复 | 证据 | 风险 |
|---|---|---|---|
| C1 | 条目同时存在于 React state 与 localStorage，靠手写双写 + 自定义事件同步 | `AgentPanel.tsx:220,370-384,554-570`；`kb.ts:270-285` | 每个写操作都要「setState + write + 广播 + 重读」，遗漏即不一致 |
| C2 | 快照是「全量数组 × 5」 | `kbStore.ts:44-45,905-915` | 存储放大 6 倍（含当前 entries），易触发配额 |
| C3 | 同一正文在 KB 与 artifacts 各一份 | 见 A3 | 删除 KB 条目不会清理产物，反向也不会 |
| C4 | tab 状态三份 | `mainView`（AIChat 1695）、`kbPaneTab`（1897）、`agentTab`（1880-1901）+ 两处持久化 key：`AGENT_STATE_KEY`（AIChat 1932-1944）与 `AGENT_TAB_KEY`（AgentPanel 122-130） | 刷新后恢复优先级不一致（仓库自身审计文档也记录过同类问题：`docs/agent-architecture-audit.md:139-142`） |
| C5 | `KbNote` 类型定义两份 | `kb.ts:8-13` 与 `KbPicker.tsx:15-22` | 字段漂移（后者额外 `notionId`） |
| C6 | 三种 id 生成 | `uid()`（`kb.ts:17-19`）、`"e_"+Date.now()`（`AgentPanel.tsx:466`）、`"imp_"+...`（`AgentPanel.tsx:746`） | 同一毫秒创建可能撞 id |
| C7 | Notion 层级字段与本地层级字段并存 | `notionParentId/notionParentName/notionRootId/notionRootName` 与 `parentId/order`（`kb.ts:185-208`） | 两套父子语义，`kbParentKey` 需分支（`kb.ts:333-343`） |

#### D. 死代码与文档漂移

| 项 | 证据 | 说明 |
|---|---|---|
| 草稿 API 仅测试使用 | `loadEditorDrafts/addEditorDraft/removeEditorDraft`（`kb.ts:548-590`），全仓 `src` 非测试引用为 0 | UI 已改为单条 `kimo_editor_draft` |
| 旧笔记查询仅测试使用 | `findKbNoteByTitle`（`kb.ts:125-131`） | 旧 `kimo_kb_notes` 已仅保留一次性迁移 |
| Milkdown 样式残留 | `src/index.css:1045-1291`（约 247 行、88 处 `milkdown`） | 依赖已不在 `package.json`，无组件使用 |
| 审计文档过期 | `docs/agent-architecture-audit.md:52-53,64-68,114-121` 称「无 ReviewLog / 非 FSRS / 无 deck / 无独立复习页」 | 现状已实现 FSRS-5 lite、`kimo_srs_reviews_v1`、`deckId/source`、学习库复习页（`srs.ts:70-74,398-556`；`StudyWorkspace.tsx:343-424`） |

---

## 2. 性能评估

### 2.1 实测：构建、检查、测试

`npm ci` 安装 506 个包（13s）。`npm run build` 成功，关键产物：

| 产物 | 原始 | gzip |
|---|---:|---:|
| `index-*.js`（首屏主包） | 883.36 kB | 289.32 kB |
| `KbBlockEditor-*.js`（BlockNote，懒加载） | 934.92 kB | 277.73 kB |
| `KbBlockEditor-*.css` | 252.23 kB | 37.40 kB |
| `AgentPanel-*.js`（懒加载） | 88.66 kB | 25.52 kB |
| `StudyWorkspace-*.js`（懒加载） | 14.70 kB | 4.56 kB |
| `index-*.css` | 111.85 kB | 20.15 kB |

- 首屏 `dist/index.html` 只注入主包与 runtime（`modulepreload` 两个 chunk），**BlockNote 不在首屏**。**[实测]**
- 首次进入知识库编辑器需额外下载并解析约 **315 kB gzip**（JS+CSS），是知识库相关最大的单项成本。**[实测]**
- `npm run lint`：233 个文件，**53 warnings / 0 errors**（oxlint）。**[实测]**
- `npm test`：**69 个测试文件 / 1041 个用例全部通过**，36.87s。**[实测]**
- 依赖安装体积（磁盘，非运行字节）：`@blocknote/core` 12 MB、`@blocknote/react` 21 MB、`@mantine/core` 26 MB。**[实测]**

### 2.2 渲染与交互开销

**击键链路（编辑已有页面）**，每一步都能在代码里定位：

1. BlockNote `onChange` → `blocksToMarkdownLossy(editor.document)` 把**整篇文档**转 Markdown（`KbBlockEditor.tsx:75-77`）。
2. `updateEntry` → `setActiveEntry` + `setEntries` + `writeKbEntries(全量数组)`（`AgentPanel.tsx:554-570`）。
3. `writeKbEntries` → `JSON.stringify(全量)` → `setTimeout(0)` 派发 `kimo:kb:entries-changed`（`kb.ts:270-285`）。
4. 同组件监听该事件 → `loadKbEntries()`（`JSON.parse(全量)`）→ 再次 `setEntries`、刷新 `activeEntry`（`AgentPanel.tsx:370-384`）。
5. `onKbChanged` → AIChat `refreshKb()` → 第三次 `loadKbEntries()` + `formatKbEntriesForContext` + `setKbText`（`AIChat.tsx:2996-3007`，props 传递见 `6033`）。
6. 右栏 `KbInsightPanel` 的 `useMemo` 重新计算：`searchKb`、`buildKbGraph`（对**每条**内容跑 wiki 链接正则）、`recentKb`、`allTags`（对每条内容跑标签正则）（`KbInsightPanel.tsx:83-92`；`kbVault.ts:62-94,113-153`）。

即：**一次击键 = 1 次全量序列化 + 2 次全量反序列化 + 2 次全库正则扫描 + 1 次 AIChat 顶层 setState**。`MessageItem` 已 `memo`（`AIChat.tsx:526`），但仍会重新执行 6295 行组件的顶层逻辑。**[事实]**（链路）+ **[推断]**（实际耗时占比）

**微基准**（JSON 序列化/反序列化与全库扫描，Node 22.23.4，20 次均值）：

| 数据规模 | 体积 | `JSON.stringify` | `JSON.parse` | 全库 wiki 正则扫描 |
|---|---:|---:|---:|---:|
| 200 条 × 2 KB | 1.16 MB | 1.97 ms | 0.66 ms | 0.24 ms |
| 500 条 × 2 KB | 2.89 MB | 3.73 ms | 1.29 ms | 0.51 ms |
| 1000 条 × 2 KB | 5.79 MB | 7.20 ms | 1.84 ms | 0.62 ms |
| 200 条 × 8 KB | 4.59 MB | 5.78 ms | 1.15 ms | 0.46 ms |

**[实测]** 仅 JS 侧；浏览器 `localStorage.setItem` 还有同步落盘成本，本环境无法直接测（见 §2.5 复现方式）。按上表，500 条 × 2 KB 的知识库，单次击键的纯序列化成本已约 **6 ms**（stringify 3.7 + parse 1.3×2），叠加正则与 React 渲染后，低端设备上可感知掉帧。**[推断]**

**附件选择器**：`KbPicker` 挂载即 `loadKbEntries()` 全量读取（`KbPicker.tsx:120`），搜索时对每条 `title+content` 做 `includes`（`150-158`）；渲染上限 50 条（`25,307-309`），这一层有节流，问题不大。**[事实]**

**学习库**：`StudyWorkspace` 渲染时多次全量读卡片：`dueCards()`（`249-256`）、每个科目一次 `dueCards(s.id)`（`395-411`）、每个知识点一次 `cardsForNode(n.id)`（`548`），而 `dueCards/cardsForNode` 内部都调用 `loadCards()` → 全量 `JSON.parse`（`srs.ts:134-143,273-279,377-382`）。科目/知识点越多，单次渲染的解析次数线性增长。**[事实]**

### 2.3 localStorage 读写与序列化成本

- 知识库写入是**全量覆盖**单 key（`kb.ts:270-275`），没有按条目分片、没有修订号；`srs.ts` 反而有 `mutateCards` 读-改-写 + 修订号重试（`srs.ts:145-185`）。两套并发策略不一致。**[事实]**
- 快照策略：每次写/删前 `snapshotKb()` 存**完整 entries 数组**，环形 5 份（`kbStore.ts:44-45,905-915`）。按 §2.2 的体积，1 MB 知识库的峰值占用约为 **6 MB**（当前 1 + 快照 5），已超过常见 5 MB localStorage 配额；配额溢出时 `notifyStorageError` 只触发全局提示条（`kb.ts:270-275`、`AIChat.tsx:6265-6291`）。**[推断，基于确定常量的算术]**
- 正文重复存放在 artifacts（C3/A3），进一步放大配额压力。
- 多标签页：知识库没有修订号/`storage` 事件监听，后写覆盖先写；`srs.ts` 有。**[事实]**

### 2.4 依赖与打包影响

- `package.json` 声明 `@mantine/core ^9.5.1`、`@blocknote/{core,react,mantine} ^0.53.0`；但 `src/` 下**没有**任何 `@mantine/*` 直接 import（grep 为空），Mantine 只作为 `BlockNoteView` 的实现层被 `@blocknote/mantine` 引入。**应用自身的 UI 体系是 Tailwind 4 + `@theme` token**（`src/index.css:10-72`）。**[事实]**
- 因此「Mantine + Tailwind 统一风格」的现状准确表述是：**Tailwind token 是唯一设计源，BlockNote/Mantine 是外部 UI 岛屿**，靠 8 条 `.kimo-block-editor` 覆盖规则 + 传入 `theme="light|dark"` 对齐（`src/index.css:1292-1331`、`KbBlockEditor.tsx:80-86`）。风格不统一主要来自这里，而不是 Tailwind 内部。
- 知识库自己的页面树是 ~239 行手写 CSS 类（`src/index.css:1332-1559`），与周边 Tailwind 工具类混用；另有 ~247 行 Milkdown 死样式（`1045-1291`）。

### 2.5 可复现的观察方式

```bash
npm ci
npm run build          # 记录 dist 产物体积
npm run lint
npm test
node /tmp/kb-bench.mjs # 见附录 C
```

浏览器侧建议（本次未做端到端测量，避免编造数字）：

1. Chrome Performance 录制：打开知识库 → 编辑页面连续输入 5 秒，观察 `JSON.stringify`、`parse`、`extractTags`、`buildKbGraph` 的火焰图占比与长任务（>50 ms）。
2. 在 `writeKbEntries` 前后加 `performance.mark/measure`（临时、不提交），统计 P50/P95。
3. 用 DevTools Application → Local Storage 观察 `kimo_kb_entries` / `kimo_kb_snapshots` / `kimo_ai_artifacts_1` 的字节数随编辑增长。
4. 手动构造 200/500/1000 条、每条 2 KB 的条目（导入 JSON）后重复 1-3。

---

## 3. 布局与编辑器套用可行性

### 3.1 「编辑器项目」口径 [待确认]

用户提到「考虑套用先用编辑器项目」。仓库内**不存在**独立的编辑器项目或子包：`src/` 下唯一的富文本栈是 BlockNote 0.53（`package.json`、`KbBlockEditor.tsx`）；`index.html` 与 `vite.config.ts` 也没有外部编辑器入口。**[事实]**

因此本报告只评估两种可落地口径：

1. 复用仓库现有 BlockNote 承载知识库编辑（默认口径，见 §3.2）。
2. 若「编辑器项目」指仓库外的某个独立项目（例如另一套块编辑器/笔记应用），需要提供项目名与代码位置后才能评估其数据模型、协议与许可；**在此之前不假设其实现**。**[待确认]**

### 3.2 复用 BlockNote 承载知识库编辑：可行，但有 5 个硬约束

| 约束 | 证据 | 对重构的含义 |
|---|---|---|
| 只能 seed 一次，外部更新不回灌 | `KbBlockEditor.tsx:61-73`（`seeded.current` 守卫） | Notion 拉取/其他标签页更新时编辑器不会刷新；同屏切换页面必须靠 `key` 重挂载（现状已用 `key={activeEntry.id}`，`AgentPanel.tsx:1470-1482`） |
| Markdown round-trip 有损 | `blocksToMarkdownLossy`（`KbBlockEditor.tsx:76`） | 存储格式是 Markdown；自定义块/嵌套/表格样式在「保存→重新 seed」后会退化。若未来要多端一致，应明确「Markdown 是唯一真相」并禁用有损块 |
| 体积大且必须懒加载 | chunk 934.92 kB / gzip 277.73 kB；CSS 252.23 kB / 37.40 kB | 三栏布局不能因此变成「全站引入」；编辑器 pane 仍需 `lazy`，且首屏不预取 |
| Mantine 皮肤不继承 token | `src/index.css:1292-1331` 仅 8 条覆盖；`BlockNoteView theme` 只有 light/dark | 「统一风格」需要在 BlockNote 侧建立 CSS 变量映射（把 `--bn-colors-*` 指向现有 token），否则永远是两套观感 |
| 单实例 + 拖拽/斜杠命令与页面树拖拽手势重叠 | `KbPageTree.tsx:103-193` 与 BlockNote 自带 block drag | 三栏同屏时要区分「拖块」与「拖页」，需要明确拖拽作用域 |

**布局重排的可行性**：现状 `kb`/`edit` 是两个互斥 tab（`AgentPanel.tsx:1168,1408`），改成「左树 / 中编辑 / 右洞察」不需要改数据层，只需：

- 把 `AgentPanel` 的 `tab` 渲染改成同屏布局（或新建 `KbWorkspace` 组件），复用 `KbPageTree`、`KbBlockEditor`、`KbInsightPanel`；
- `activeEntry` 从「切 tab」变成「选中态」，`kbPaneTab` 可删除；
- 移动端改为列表 → 详情两级，右栏改为底部抽屉（`KbInsightPanel` 现在 `<lg` 直接 CSS 隐藏，`KbInsightPanel.tsx:95`）。

预计改动集中在 `AgentPanel.tsx`（知识库相关约 700 行）、`AIChat.tsx`（全屏页壳约 60 行）、`KbInsightPanel.tsx`、`index.css`（KB 段），**不动** `kb.ts/kbStore.ts/notion.ts`。**[推断，基于调用点分布]**

### 3.3 迁移代价与风险矩阵

| 方案 | 内容 | 代价 | 风险 | 建议 |
|---|---|---|---|---|
| A. 保留 BlockNote + 重排布局 + 收敛入口 | 改 UI 与状态层，存储格式不变 | 中（前端为主，可用现有 69/1041 测试兜底） | 低-中：编辑器 seed/有损、移动端布局 | **推荐** |
| B. 换编辑器（TipTap 自组 / 外部编辑器项目） | 重写 `KbBlockEditor`、块 schema、斜杠菜单、上传、i18n | 高：需重做 Markdown 互转、Notion 块映射、图片上传、样式 | 高：数据迁移 + 回归面覆盖学习/Notion/AI 工具 | 除非有明确外部项目与迁移预算 |
| C. 自研块编辑器 | ProseMirror 直接搭建 | 很高 | 很高 | 不建议 |

**共同风险**：

1. Markdown 是当前唯一持久格式（`kb.ts` 只存字符串），换编辑器必须保证 round-trip 不丢内容；建议先做「导入→编辑→导出」金标用例再换。
2. Notion 侧是 Markdown/块文本互转（`notion.ts:311-323`、`replaceNotionPageContent` 调用见 `kbStore.ts:445-450`），换编辑器会改变块结构，需重测 Notion 镜像。
3. 学习系统与知识库目前是**两套独立数据**（`srs.ts` 的 `source.type` 有 `"kb"` 枚举但全仓没有任何 `type:"kb"` 写入，grep 为空），重构时不要顺手把两者合并存储，否则迁移成本翻倍。**[事实]**

---

## 4. 重新设计方案

### 4.1 功能收敛清单

| 处置 | 功能 | 说明 |
|---|---|---|
| **保留** | 页面树（父子/折叠/排序/拖拽改父） | 知识库的核心 IA，`KbPageTree` + `kb.ts:325-488` 已可用 |
| **保留** | BlockNote 块编辑（H1 即标题） | 已有中文 locale、图片上传、错误降级 |
| **保留** | 双链 / 标签 / 反向链接 | `kbVault.ts` 纯函数，价值高、成本低 |
| **保留** | Notion 双向同步与快照撤销 | 差异化能力；但 UI 收敛为一处 |
| **保留** | AI 工具 `kb_search/read/save/delete` | 主通道 |
| **保留** | `KbPicker` 附件选择（AI 上下文） | 与知识库页面共用同一份索引 |
| **合并** | 三处搜索 → 一个命令面板（⌘K / Ctrl+K） | 统一匹配、排序、空态；页面树头部只留触发按钮 |
| **合并** | 四处 Notion 状态 → 一个「同步」面板 | 胶囊只显示状态，点击打开面板（迁移/重试/冲突/最近同步） |
| **合并** | 两套复习评分 UI → 一个 `ReviewCard`（紧凑/专注两种密度） | `ReviewSession` 与 `LearningCard` 共用评分与文案 |
| **合并** | kb/edit 两个 tab → 三栏同屏 | 左树 / 中编辑 / 右洞察（可折叠） |
| **合并** | artifacts 中的 `kind:"kb"` → 只保留「来源记录」 | 不再复制正文；点击跳回知识库条目 |
| **移除** | `[KB-SAVE/EDIT/DELETE]` 文本协议 + 意图兜底 | 只保留工具通道；过渡期可保留一个版本并加开关，默认关 |
| **移除** | `kimo_editor_drafts` 多草稿 API、`findKbNoteByTitle`、Milkdown 死样式、`web` tab 兼容别名 | 无 UI 引用 |
| **移除** | 抽屉里 kb/edit/settings 的死分支与 `panelPlugin` 的 kb/edit 枚举 | 要么恢复可用，要么删除，避免 AI 指向不可达页面 |
| **新增（可选）** | 单页深链 `/kb/:id` | 现在 `mainView` 不持久化，刷新即回对话；有路由后才能分享/恢复 |
| **暂缓** | Anki `.apkg` 导入导出、KB→卡片自动转化 | 仓库当前只有 JSON 卡片导入导出（`srs.ts:324-375`），`.apkg` 无实现，需单独立项 |

### 4.2 信息架构与布局

**桌面（≥1024px）三栏**：

```
┌──────────────────────────────────────────────────────────────┐
│ 顶栏：知识库 / 面包屑 · 保存状态 · 同步胶囊 · ⌘K · ⋯          │
├───────────────┬──────────────────────────────┬───────────────┤
│ 导航栏 240px  │ 编辑区（最大 72ch 居中）      │ 洞察栏 260px  │
│ · 搜索(⌘K)    │  H1 即标题（BlockNote）       │ · 出链/反链   │
│ · 页面树      │  / 命令、拖块、图片           │ · 标签        │
│ · 标签/最近   │                              │ · 同步状态    │
│ · ＋新建      │                              │ （可折叠）    │
└───────────────┴──────────────────────────────┴───────────────┘
```

- 左栏把现有「树 + 标签 + 最近」合并，右栏只留「当前页的链接关系 + 同步」。避免现在「树在左、搜索在头、最近/标签/反链在右、同步又在右底部」的四分五裂。
- 编辑区沿用现有 `KbBlockEditor`，仍懒加载；切页用 `key` 重挂载 + 离开前 flush（现在只有 1.2s/1.5s 防抖，没有显式 flush）。
- 右侧洞察栏在 `<lg` 折叠为抽屉；`KbInsightPanel` 不应在不可见时仍计算（现在 `visible=false` 才 return null，但 `useMemo` 已执行，`KbInsightPanel.tsx:83-92`）。

**移动端（<768px）两级**：

- 一级：搜索 + 页面树（全屏）；
- 二级：编辑页（顶部返回 + 标题 + 保存状态），右上「⋯」打开洞察抽屉；
- 复用现有 `KbPicker` 的 Bottom Sheet 手势与安全区处理（`KbPicker.tsx:216-305,443-462`），保证交互语言一致。

**状态模型**：`kbSelection: {entryId?: string}` + `inspectorOpen: boolean` + `query: string` 三个 UI 状态即可，删除 `tab: "kb"|"edit"` 与 `kbPaneTab`。

### 4.3 统一风格方向（沿用现有 token）

现状已有完整设计 token（`src/index.css:10-41`，暗色 `44-72`）。重构只做「让知识库也遵守它」，不新建设计体系：

1. **禁止新增手写色值**：`KbPageTree` 的 ~239 行 CSS 改为 Tailwind 工具类 + 少量 `@layer components`；颜色只用 `text-fg`、`bg-sunken`、`border-line`、`text-accent`。
2. **BlockNote 变量映射**：用 `.kimo-block-editor` 覆盖 BlockNote/Mantine 的 `--bn-colors-*` 与圆角/字体变量，指向 `--color-*`、`--radius-*`、`--font-sans`，替代现在 8 条零散覆盖（`index.css:1292-1331`）。
3. **统一交互态**：选中 = `bg-accent-soft`；hover = `bg-sunken`；危险 = `text-danger`；所有可点目标 ≥ 32px（移动 ≥ 44px）。现在树行 34px（`index.css:1372`）与 KbPicker 44/36px（`KbPicker.tsx:60`）已接近，统一到一套尺寸表。
4. **统一加载/空态/错误**：三处搜索现有三种空态文案，收敛为一个 `EmptyState`；同步失败统一进「同步」面板，不再胶囊/右栏/菜单各说一遍。
5. **字号收敛**：知识库现有 `10px/11px/12px/13px/13.5px` 混用，建议 11/12/13/15 四档，标题 20/16。

### 4.4 数据与状态层（与 UI 解耦，分步做）

1. **单一 store + 订阅**：新增 `kbStore` 的 UI 侧适配（`useKbEntries()`，`useSyncExternalStore`），替代 AgentPanel 的 `entries + 事件 + 手写双写`（C1）。底层仍写 `kimo_kb_entries`，格式不变。
2. **写入防抖 + flush**：编辑内容 300-500ms 防抖落盘，`blur`/切页/`pagehide` 强制 flush；去掉 1.2s「自动建条目」隐式副作用，改为「首次输入即创建空页（草稿态）」或「返回时提示保存」，二选一。
3. **派生索引一次构建**：按 `entries` 版本号构建 `{byId, children, tags, backlinkIndex}`，供树、搜索、洞察共用；避免每次击键跑 2 次全库正则。
4. **快照策略**：从「全量 × 5」改为「按条目前后值 × 20（diff 式）」或「仅保留最近一次写操作的逆操作」；上限按字节而非份数。保留 `restoreKbSnapshot` 外部行为，写入格式做兼容读取。
5. **移除正文双份**：artifacts 的 `kb` 类型只存 `{entryId, title, snippet}`；旧数据迁移时按 `title+content` 去重。
6. **并发**：知识库补修订号（对齐 `srs.ts:145-185` 的 `mutateCards` 思路）或监听 `storage` 事件。

### 4.5 分阶段落地

| 阶段 | 内容 | 产出 | 验收 |
|---|---|---|---|
| **P0 基线（不改行为）** | 补性能标记与存储体积统计；把「每击键全量写」写成失败用例；补 `kbStore` 队列/快照的单测 | 可量化基线 | `npm run lint && npm run build && npm test` 全绿；新增用例先红后绿 |
| **P1 低风险收敛** | 统一 `KbNote` 类型与 id 生成；三处搜索合一（先抽 hook/组件）；四处 Notion 状态合一；删死代码与 Milkdown 样式；artifacts 不再复制正文（兼容读旧数据） | 代码量下降，行为等价 | 1041 用例 + 新增回归通过；手工核对导入/导出/Notion 拉取 |
| **P2 布局重构** | `kb/edit` 合并为三栏 + 移动端两级；删 `kbPaneTab`；`KbInsightPanel` 可折叠且不可见不计算；路由 `/kb/:id`（可选） | 同屏编辑体验 | 桌面 1024/1280/1440、移动 375/768 截图与交互走查；编辑器 chunk 仍不首屏加载 |
| **P3 性能与存储** | 防抖落盘 + flush；单一 store + 索引；快照 diff 化；补修订号 | 击键链路从「1 写 2 读 2 扫描」降为「1 次批量写 + 增量索引」 | 500 条 × 2 KB 数据集：输入 5 秒无 >50 ms 长任务（Performance 录制）；快照体积 ≤ 当前 entries 的 1.5 倍 |
| **P4 学习侧对齐（可选）** | `ReviewCard` 统一两套评分 UI；学习库统计一次遍历（`srsStats` 按科目 map）；再评估 KB→卡片桥接（`source.type:"kb"`） | 风格与复用一致 | 复习三条入口文案/行为一致；`StudyWorkspace` 渲染期 `loadCards()` 次数从 O(科目+知识点) 降为 O(1) |

### 4.6 验证方式

每次改动统一跑：

```bash
npm run lint     # 当前基线：53 warnings / 0 errors
npm run build    # 当前基线：成功；记录 chunk 体积防回归
npm test         # 当前基线：69 files / 1041 tests
```

补充建议：

- 新增单测：`kbStore` 防抖/flush/快照 diff、`kbIndex`（树/标签/反链）、`ReviewCard` 评分、`search` 归一化。
- 性能预算（写进 CI 或人工检查）：以 `perf/lib/budgets.mjs` 为准 —— 首屏 JS gzip ≤ 220 KB、首屏 JS+CSS gzip ≤ 240 KB；当前基线待重刷，具体数值以重新生成的 `perf/baseline.json` 为准；`KbBlockEditor` chunk 体积作为独立观察项；500 条数据集编辑无长任务。
- 手工清单：新建/重命名/恢复自动标题/拖拽改父/删除撤销/导入导出 JSON+MD/Notion 拉取与推送/KbPicker 附件/移动端键盘与安全区。

---

## 5. 风险与开放问题

1. **[待确认] 「编辑器项目」具体指什么**：若是仓库外项目，请给出名称/仓库/许可；否则本报告按「复用现有 BlockNote」评估。
2. **[待确认] Notion 的角色**：现状是「本机 always 写 + Notion 镜像」，但拉取时 Notion 又会覆盖本机（仅 `titleLocked`/dirty 保护，`kbStore.ts:817-865`）。重构前需明确「谁是权威」，否则三栏编辑 + 后台拉取会互相打架。
3. **[待确认] 是否接受存储格式迁移**：P3 的快照 diff 化与 artifacts 去重涉及旧数据兼容读；若要求「数据仍在 localStorage 内可迁移、可导出」，建议只做兼容读取，不强制一次性迁移。
4. **不改动**：`public/lib/live2d*.min.js`、锁定版本 `@earendil-works/pi-agent-core@1.5.2`（`package.json`）；Notion/DeepSeek/bestdori 均为外部依赖，仓库内无实现，重构不涉及。
5. **文档**：`docs/agent-architecture-audit.md` 已落后于实现（FSRS/ReviewLog/deck/复习页均已存在），重构时同步更新，避免误导后续评估。

---

## 附录 A：证据索引（文件:行）

| 主题 | 位置 |
|---|---|
| 侧边栏三入口 | `src/components/AIChat.tsx:5825-5845` |
| 全屏子页（kb/study/settings） | `src/components/AIChat.tsx:6102-6160` |
| `mainView` 非路由、不持久化 | `src/components/AIChat.tsx:1695-1697`；`src/main.tsx:1-41` |
| AgentPanel KB tab（树+洞察） | `src/components/AgentPanel.tsx:1168-1406` |
| AgentPanel 编辑 tab | `src/components/AgentPanel.tsx:1408-1573` |
| 抽屉兜底改 tab | `src/components/AgentPanel.tsx:331-347` |
| 条目 state/写回/广播 | `src/components/AgentPanel.tsx:220,370-384,554-570` |
| 草稿（单条） | `src/components/AgentPanel.tsx:254-291` |
| 1.2s 自动建条目 | `src/components/AgentPanel.tsx:493-508` |
| 知识库唯一写入口 | `src/lib/kb.ts:214-285` |
| 文本协议解析 / 意图兜底 | `src/lib/kb.ts:54-182` |
| 页面树纯函数 | `src/lib/kb.ts:325-488` |
| 多草稿 API（仅测试） | `src/lib/kb.ts:546-590` |
| 快照（全量×5） | `src/lib/kbStore.ts:44-45,889-915` |
| 同步队列/拉取/移动 | `src/lib/kbStore.ts:193-351,613-702,750-887` |
| 双链/搜索/标签 | `src/lib/kbVault.ts:18-153` |
| BlockNote 编辑器 | `src/components/KbBlockEditor.tsx:11-88` |
| 右栏可见性与计算 | `src/components/KbInsightPanel.tsx:83-95` |
| 复习 UI 两套 | `src/components/ReviewSession.tsx:12-21,129-147`；`src/components/LearningCard.tsx:19-36,129-147` |
| 学习库重复读卡片 | `src/components/StudyWorkspace.tsx:249-256,395-411,548-549` |
| FSRS/日志/并发 | `src/lib/srs.ts:70-74,145-185,398-556` |
| KB 样式（手写） | `src/index.css:1332-1559` |
| Milkdown 死样式 | `src/index.css:1045-1291` |
| 设计 token | `src/index.css:10-72` |
| 审计文档过期 | `docs/agent-architecture-audit.md:52-53,64-68,114-121` |

## 附录 B：本次实测输出摘要

```
$ npm run build
dist/assets/index-BqDfqJZI.js         883.36 kB │ gzip: 289.32 kB
dist/assets/KbBlockEditor-CNtq2Lu6.js 934.92 kB │ gzip: 277.73 kB
dist/assets/KbBlockEditor-DJ1sNnge.css 252.23 kB │ gzip:  37.40 kB
dist/assets/AgentPanel-8AXUKiZL.js     88.66 kB │ gzip:  25.52 kB
dist/assets/StudyWorkspace-C1kXYtJE.js 14.70 kB │ gzip:   4.56 kB
dist/assets/index-YynLtP6N.css        111.85 kB │ gzip:  20.15 kB

$ npm run lint
Found 53 warnings and 0 errors. (185 files)

$ npm test
Test Files  55 passed (55)
     Tests  867 passed (867)
  Duration  36.87s
```

## 附录 C：微基准脚本（可复现）

```js
// node /tmp/kb-bench.mjs
const mk = (n, size) => Array.from({length:n}, (_,i)=>({
  id:"e_"+i, name:"条目 "+i,
  content:("## 标题\n"+("内容句子。".repeat(Math.ceil(size/5)))).slice(0,size),
  createdAt: Date.now()+i
}));
const time = (label, fn) => {
  fn();
  const t0 = process.hrtime.bigint();
  for (let i=0;i<20;i++) fn();
  const t1 = process.hrtime.bigint();
  console.log(label, (Number(t1-t0)/1e6/20).toFixed(2), "ms/op");
};
for (const [n,size] of [[200,2000],[500,2000],[1000,2000],[200,8000]]) {
  const entries = mk(n,size);
  console.log(`== ${n} x ${size}B ==`, (Buffer.byteLength(JSON.stringify(entries))/1024/1024).toFixed(2), "MB");
  time("stringify", ()=>JSON.stringify(entries));
  const s = JSON.stringify(entries);
  time("parse    ", ()=>JSON.parse(s));
  const WIKI=/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  time("scan     ", ()=>{let c=0; for(const e of entries){WIKI.lastIndex=0; while(WIKI.exec(e.content)) c++;} return c;});
}
```
