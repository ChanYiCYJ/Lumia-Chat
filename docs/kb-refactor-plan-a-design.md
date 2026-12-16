# 方案 A 详细设计：知识库工作台（三栏 + 入口收敛）

- 上游文档：[知识库重构可行性评估](./kb-refactor-assessment.md)
- 设计基线：仓库 HEAD `cc08018`；实测环境 Node v22.23.4 / npm 10.9.9
- 本文只做设计，**不包含任何业务代码改动**；文件名、接口与任务编号可直接作为实施拆分依据
- 适用范围：知识库（KB）与 Notion 同步；学习/复习仅列「关联但不在本方案改动」的边界
- 已确认前提：Notion 方向为**双向合并，冲突逐条由用户选择**（不做静默 last-write-wins）

标注：**[现状]** 现有实现可定位；**[目标]** 本方案要达成的设计；**[约束]** 不可违反的边界。

---

## 1. 目标、非目标与验收口径

### 1.1 目标

1. 把「列表 / 编辑」两个互斥 tab 改为**同屏工作台**：桌面「页面树 240 / 编辑区 / 洞察栏 260（可折叠）」，移动端「列表 → 页面」两级 + 抽屉。
2. 入口收敛：知识库只有一个页面级入口 + 一个命令面板（⌘K）+ 一个同步面板；删除侧边栏之外的重叠入口与不可达入口。
3. 状态收敛：选中页、洞察栏开合、同步面板、冲突对比各自有唯一状态源；删除 `kbPaneTab` 与抽屉里 kb/edit 的死分支。
4. 风格收敛：BlockNote/Mantine 的 `--bn-*` 变量**全部映射**到现有 `@theme` token；知识库手写 CSS 改为 token 驱动。
5. 为 Notion 双向合并与冲突逐条处理预留稳定的 UI 位置与数据模型，冲突不静默覆盖。

### 1.2 非目标（本方案明确不做）

- 不更换编辑器（不引入外部编辑器项目），不迁移到 IndexedDB，不做多端实时协同。
- 不做 Anki `.apkg`、不做知识库→复习卡自动桥接（`source.type:"kb"` 当前无写入，见评估文档 §3.3）。
- 不改 `worker.js` / `wrangler.jsonc` 的 `/api` 代理协议；Notion 请求仍走 `notionRequest`（[notion.ts](file:///workspace/LumiaChat-td19y9db/src/lib/notion.ts#L104)）。
- 不改 vendored 的 `public/lib/live2d*.min.js` 与锁定的 `@earendil-works/pi-agent-core@1.5.2`。

### 1.3 完成定义（DoD）

- `npm run lint` 0 errors（当前基线 53 warnings，允许不新增 warning）
- `npm run build` 成功，且体积预算满足 §9.3
- `npm test` 全绿（当前 55 文件 / 867 用例），新增用例覆盖 store、索引、冲突合并
- §9.2 手工矩阵全部通过（桌面 3 档宽度 + 移动 2 档 + Notion 冲突场景）

---

## 2. 信息架构

### 2.1 导航路径（目标态）

```
侧边栏「知识库」
  └─ 全屏工作台 /kb（mainView="kb"）
       ├─ 顶栏：面包屑 · 保存状态 · 同步胶囊 · ⌘K · 洞察栏开合 · ⋯
       ├─ 左：页面树（搜索入口 → 命令面板；新建；拖拽/折叠/⋯）
       ├─ 中：编辑区（BlockNote）
       └─ 右：洞察栏（链接 / 标签 / 同步）
             └─ 同步 tab → 同步面板（冲突列表）→ 冲突对比（逐条选择）

其它入口（收敛后）：
  AI 保存成功 / 产物「打开知识库」/ panelPlugin
      └─ 打开工作台并定位到 entryId（不再切 tab，不再进编辑器 tab）
  对话输入区「知识库」按钮
      └─ KbPicker（附件选择，复用同一索引与搜索）
  ⌘K（工作台内）
      └─ 命令面板：跳页 / 新建 / 导入导出 / 打开同步面板
```

**[现状]** 全屏页由 `mainView` 本地 state 控制（[AIChat.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AIChat.tsx#L1695-L1697)），知识库内容是 `AgentPanel fullscreen` 的 `kb`/`edit` 两 tab（[AgentPanel.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AgentPanel.tsx#L1168-L1573)），右栏在 `<lg` 直接 CSS 隐藏（[KbInsightPanel.tsx](file:///workspace/LumiaChat-td19y9db/src/components/KbInsightPanel.tsx#L95)）。

### 2.2 状态模型

工作台只有一个状态容器 `KbWorkspace`，状态分三层：

```ts
// 设计草案：src/components/kb/types.ts
export interface KbWorkspaceUiState {
  /** 当前选中页；undefined = 未选中（中栏显示最近/空态） */
  selectedEntryId?: string;
  /** 洞察栏（桌面可折叠；移动端为抽屉） */
  inspector: {
    open: boolean;
    tab: "links" | "tags" | "sync";
  };
  /** 移动端两级：列表 / 页面 */
  mobilePane: "list" | "page";
  /** 命令面板 */
  paletteOpen: boolean;
  /** 页面树过滤（来自命令面板或标签点击；不落盘） */
  filter: { query: string; tag?: string };
  /** 同步面板（全局） */
  syncPanelOpen: boolean;
  /** 冲突对比（逐条） */
  compare?: { entryId: string };
}
```

| 状态 | 归属 | 是否持久化 | 说明 |
|---|---|---|---|
| `selectedEntryId` | `KbWorkspace` | 是（`kimo_kb_ui_${pageId}`） | 刷新后回到上次页面；条目被删则清空 |
| `inspector.open/tab` | `KbWorkspace` | 是（同上） | 桌面折叠态、移动端抽屉 tab 记忆 |
| `mobilePane` | `KbWorkspace` | 否 | 默认 `list`；从 AI 定位进入时为 `page` |
| `paletteOpen` / `syncPanelOpen` / `compare` | `KbWorkspace` | 否 | 关闭即清空 |
| `filter` | `KbWorkspace` | 否 | 关闭命令面板/清除标签即恢复全量 |
| `entries` | **store**（新 `kbEntries`） | 是（沿用 `kimo_kb_entries`） | 见 §4.3 |
| 编辑器草稿 | `KbEditorPane` 内存 | 否（防抖后进 store） | 见 §6.2 |

删除的状态：

| 状态 | 现状证据 | 处置 |
|---|---|---|
| `AgentTab` 里的 `"kb"` / `"edit"` / `"settings"` | [AgentPanel.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AgentPanel.tsx#L110-L120)、[AIChat.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AIChat.tsx#L1880-L1901) | 收敛为 `"artifacts" \| "live2d"`；旧持久值迁移映射到 `artifacts` |
| `kbPaneTab` | `AIChat.tsx:1897`、`4325/4358/4408/4424/4562` | 删除；AI 定位改用 `openEntryRequest` |
| 抽屉模式兜底改 tab 的 effect | `AgentPanel.tsx:341-347` | 随 kb/edit/settings 分支一起删除 |
| `KbPicker` 内的 `KbNote` 类型 | [KbPicker.tsx](file:///workspace/LumiaChat-td19y9db/src/components/KbPicker.tsx#L15-L22) | 改为从 `src/lib/kb.ts` 导入统一类型 |
| 多草稿 `kimo_editor_drafts` | [kb.ts](file:///workspace/LumiaChat-td19y9db/src/lib/kb.ts#L546-L590) | 删除（仅测试引用） |
| 单草稿 `kimo_editor_draft` | [AgentPanel.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AgentPanel.tsx#L254-L291) | 改为「恢复未保存草稿」一次性提示，不再作为第二存储 |

### 2.3 打开与定位协议

`AIChat` 仍是导航壳，工作台通过 props 接收「定位请求」：

```ts
// 设计草案：AIChat → KbWorkspace
interface KbOpenRequest {
  nonce: number;
  entryId?: string;          // 已有条目
  draft?: { title: string; content: string }; // AI 新保存后直接进入
  /** 进入后是否聚焦编辑区 */
  focus?: "editor" | "tree";
}
```

- 现有 `agentKbOpen` 结构（`AIChat.tsx:2004-2010`）保留，仅把 `entry` 换成 `entryId` 或 `draft`。
- `KbWorkspace` 消费后调用 `onOpenConsumed()`，与现有 `onKbOpenConsumed` 语义一致（`AgentPanel.tsx:349-366`）。
- 若 `entryId` 不存在（并发删除），落到列表并 toast「页面已被删除」。

### 2.4 深链与返回

- **P2 不引入路由**，保持 `mainView`；刷新仍回对话页（与现状一致）。
- **P3 可选**：`/kb/:entryId`。若做，必须同时处理 `BrowserRouter` 下 Worker SPA 回退（已有 `worker.js` 回退），并保留 `mainView` 兼容旧路径。此项独立验收，不与布局改造耦合。
- 移动端返回：`mobilePane==="page"` 时，顶部返回按钮优先；若 P2 未接路由，用一次性 `history.pushState` + `popstate` 拦截 Android 返回键，返回后 `replaceState` 清理。

---

## 3. 组件收敛清单

### 3.1 总表（现有文件 → 处置 → 承载者）

| 现有文件 | 现状职责 | 处置 | 承载者 / 去向 |
|---|---|---|---|
| `src/components/AgentPanel.tsx` (1601) | 产物 + KB 列表/编辑 + 设置 + Live2D 的容器 | **拆分**：只保留产物与 Live2D | `AgentPanel` 保留 `artifacts`/`live2d`；KB 全部移出 |
| `src/components/KbPageTree.tsx` (423) | 页面树、拖拽、重命名、折叠 | **保留 + 改造** | `src/components/kb/KbSidebar.tsx` 内部使用（保留文件名，props 收敛） |
| `src/components/KbInsightPanel.tsx` (255) | 搜索 + 反链/出链 + 最近 + 标签 + 同步卡 | **拆分合并** | 搜索 → `KbCommandPalette`；链接/标签 → `KbInspector`；同步卡 → `KbSyncPanel` |
| `src/components/KbBlockEditor.tsx` (88) | BlockNote 封装 | **保留 + 扩展** | `src/components/kb/KbEditorPane.tsx` 内部使用；新增 imperative flush / ready |
| `src/components/KbPicker.tsx` (467) | 对话附件选择（树形+搜索+多选） | **保留 + 复用** | 复用 `useKbIndex` 与共享 `KbSearchField`/`KbRow`；仍为独立 Bottom Sheet/浮层 |
| `src/components/ArticleComposerModal.tsx` (122) | 「写文章」纯文本弹窗 | **保留，不在范围** | 与 KB 无关（后端文章 API） |
| `src/components/ui.tsx` | `NotionIcon` 等 | **保留** | 同步面板/胶囊继续用 |
| `src/components/AIChat.tsx` (6295) | 导航壳、全屏页、KB 上下文、AI 写入 | **修改** | 全屏 `kb` 分支改为渲染 `KbWorkspace`；删除 `kbPaneTab` 与 AgentPanel KB props |
| `src/lib/kb.ts` (590) | 模型/读写/树/协议/草稿 | **拆分** | 见 §3.2；对外 API 由 `kb.ts` 继续 re-export，避免一次性改所有调用点 |
| `src/lib/kbStore.ts` (934) | 策略 + 队列 + Notion 编排 + 快照 | **拆分** | `kbSyncQueue` / `kbNotionRepo` / `kbSnapshots`；`kbStore` 保留组合入口 |
| `src/lib/kbVault.ts` (153) | 双链/标签/搜索纯函数 | **保留 + 扩展** | 新 `kbIndex` 基于它批量构建索引 |
| `src/lib/notion.ts` (1331) | Notion 请求与解析 | **保留** | 不改协议；补充冲突检测所需字段（`lastEdited` 已有） |
| `src/index.css` (1571) | 全局样式 | **删减** | KB 树样式迁到 `src/components/kb/kb.css`；Milkdown 段删除 |
| `docs/agent-architecture-audit.md` | 架构审计 | **更新** | 修正已过期的 FSRS/ReviewLog/deck/复习页描述 |

### 3.2 目标文件树（新增 / 迁移）

```
src/components/kb/
  KbWorkspace.tsx        // 容器：三栏/两级、状态、快捷键、定位请求消费
  KbToolbar.tsx          // 面包屑、保存状态、同步胶囊、⌘K、洞察开合、⋯ 菜单
  KbSidebar.tsx          // 左栏：搜索触发、页面树、标签/最近入口、新建
  KbPageTree.tsx         // 由 components/KbPageTree.tsx 迁移，样式改 Tailwind
  KbEditorPane.tsx       // 中栏：页头（只读标题/父页）、BlockNote、底部状态
  KbInspector.tsx        // 右栏：链接 / 标签 / 同步 三个 tab
  KbCommandPalette.tsx   // 命令面板：跳页、标签、新建、导入导出、打开同步
  KbSyncPanel.tsx        // 同步面板：状态、冲突列表、待推送、最近日志
  KbConflictView.tsx     // 冲突对比：并排/统一 diff + 逐条选择
  KbSearchField.tsx      // 共享搜索输入（palette/picker/sidebar 用）
  KbRow.tsx              // 共享条目行（树形/扁平，选中态）
  kb.css                 // KB 专属样式（token 驱动，替代 index.css 两段）

src/lib/kb/
  entriesStore.ts        // 单一 store：getSnapshot/subscribe/mutate/flush（沿用 kimo_kb_entries）
  index.ts               // 派生索引：树行、标签、正/反向链接、搜索（按 rev 记忆化）
  conflicts.ts           // 冲突检测/合并纯函数（可注入 base，便于单测）
  types.ts               // KbEntryRecord、KbConflict、KbOpenRequest 等共享类型
```

> 拆分原则：`src/lib/kb.ts` 保持**公共导出不变**（`loadKbEntries/writeKbEntries/deriveEntryTitle/...`），内部转调新模块；这样 P1/P2 可分批改调用点，避免大爆炸式提交。

### 3.3 合并后的承载关系

| 被合并能力 | 旧承载 | 新承载 | 交互差异 |
|---|---|---|---|
| 页面树搜索 | `AgentPanel` 头部输入框 | `KbCommandPalette`（⌘K）+ 左栏搜索按钮 | 输入即出结果，分组「页面/标签/操作」 |
| 全文搜索 | `KbInsightPanel` 顶部输入 | 同上（复用 `kbIndex.search`） | 结果点击→选中页；片段高亮 |
| 附件搜索 | `KbPicker` 内部过滤 | `KbPicker` + `kbIndex.search` + `KbRow` | 保持多选/树形展示 |
| Notion 状态 | 头部胶囊 + 右栏同步卡 + ⋯ 迁移 | `KbToolbar` 胶囊（只显示状态）+ `KbSyncPanel`（全部动作） | 胶囊点击打开面板 |
| 撤销 | ⋯ 菜单「撤销」 | `KbToolbar ⋯` 保留一项「撤销上次修改」 | 与快照策略一起改（P4） |
| 导入/导出 | ⋯ 菜单四个入口 | `KbToolbar ⋯` + 命令面板「导入/导出」 | 行为不变，入口两处但同一 handler |
| 新建页面 | 悬浮＋、树 ⋯、编辑页父页选择 | 左栏顶部「新建页面」+ 树 ⋯「新建子页」 | 新建即建空页并聚焦；父页在新建后可从 ⋯ 移动 |
| 复习评分 UI | `ReviewSession` + `LearningCard` | （P5 可选）`components/study/ReviewCard.tsx` | 紧凑/专注两档密度，同一文案 |

### 3.4 明确移除的代码

1. `AgentPanel` 中 KB 相关 state/handler/JSX（约 700 行）：`entries`、`entrySearch`、`searchOpen`、`kbMenuOpen`、`activeEntry`、`mdContent`、`draftParentId`、`movingId`、`collapsedPages`、`syncStatus`、`createEntryFromContent`、`updateEntry`、`handleRename/RestoreAutoTitle/DeleteEntry/Reorder/Move`、`export*/import*`、KB 两个 tab 的 JSX。
2. `AIChat`：`kbPaneTab` 及其所有写入点；全屏 KB 标题区（`AIChat.tsx:6121-6130`）改为工作台顶栏。
3. `src/lib/kb.ts`：`loadEditorDrafts/addEditorDraft/removeEditorDraft`、`KbDraft`、`findKbNoteByTitle`（均仅测试引用）。
4. `src/index.css`：Milkdown 段（1045-1291）；KB 树段（1332-1559）迁出；BlockNote 覆盖段（1292-1331）迁到 `kb.css` 并替换为变量映射。
5. `AgentPanel` 的 `AGENT_TABS` 中 `"kb" | "edit" | "settings"` 与 `normalizeTab("web")` 的兼容分支：统一迁移映射后删除。
6. `panelPlugin` 的 `kb`/`edit` 枚举：若保留「打开知识库」语义，改为 `openKb`（定位工作台），不再暴露不可达 tab；见 §3.5。

### 3.5 AI 工具与文本协议的收敛（与 UI 相关部分）

- `kb_search / kb_read / kb_save / kb_delete`（[kbPlugin.ts](file:///workspace/LumiaChat-td19y9db/src/lib/agent/plugins/kbPlugin.ts#L28-L159)）保留为唯一写通道。
- `[KB-SAVE/EDIT/DELETE]` 文本协议与 `detectKbSaveIntent` 兜底（[kb.ts](file:///workspace/LumiaChat-td19y9db/src/lib/kb.ts#L54-L182)、[AIChat.tsx](file:///workspace/LumiaChat-td19y9db/src/components/AIChat.tsx#L4316-L4386)）：
  - P1 先删「意图兜底」分支（误触发面最大）；
  - P2 再删文本协议解析与 `tagGate.kb` 分支，保留 `kbPlugin` 工具；
  - 验收：删后 `AIChat` 的 KB 保存只走工具结果 → `openEntryRequest`。
- `panelPlugin`：`tab:"kb"` 改为 `target:"kb", entryId?`，由 `AIChat` 转成 `openEntryRequest`；不再允许指向 `edit`。

---

## 4. 数据与状态层（支撑三栏的最小重构）

### 4.1 单一 store

```ts
// 设计草案：src/lib/kb/entriesStore.ts
export interface KbSnapshot {
  entries: KbEntryRecord[];
  rev: number;
}

export function getKbSnapshot(): KbSnapshot;               // useSyncExternalStore 用，引用稳定
export function subscribeKb(fn: () => void): () => void;
export function mutateKbEntries(
  fn: (entries: KbEntryRecord[]) => KbEntryRecord[] | null,
): KbEntryRecord[] | null;                                 // 读-改-写 + 修订号重试（对齐 srs.mutateCards）
export function flushKbEntries(): void;                    // 立即落盘（离开/隐藏/切换页）
export function setKbDraft(entryId: string, markdown: string): void; // 仅内存
export function flushKbDraft(entryId?: string): void;      // 草稿 → store → localStorage
```

**[约束]** 存储格式不变：仍写 `kimo_kb_entries` 全量数组（`kb.ts:270-275`），新增 `kimo_kb_entries_rev` 只用于并发检测；旧数据无需迁移。**[目标]**

### 4.2 派生索引

```ts
// 设计草案：src/lib/kb/index.ts
export interface KbIndex {
  byId: Map<string, KbEntryRecord>;
  treeRows: KbTreeRowItem[];                 // 复用 kb.ts buildKbTreeRows
  childrenOf: (parentKey: string) => KbEntryRecord[];
  tags: { tag: string; count: number }[];    // 复用 kbVault.allTags
  linksOf: (id: string) => KbGraph;          // 复用 kbVault.buildKbGraph
  search: (q: string, limit?: number) => KbSearchHit[]; // 复用 kbVault.searchKb
}
export function buildKbIndex(entries: KbEntryRecord[]): KbIndex;
export function useKbIndex(): KbIndex;       // 按 snapshot.rev 记忆化
```

**[目标]** 左栏树、洞察栏、命令面板、KbPicker 共用一份索引；击键时不再各自跑全库正则（对应评估 §2.2 的重复扫描）。

### 4.3 编辑器写入链路（P4 生效，P2 可先沿用旧链路）

```text
BlockNote onChange
  → KbEditorPane.onChange(markdown)
  → setKbDraft(entryId, markdown)         // 内存，O(1)
  → 400ms 防抖 / blur / 切页 / pagehide
  → flushKbDraft(entryId)                 // 1 次 JSON.stringify + 1 次自定义事件
  → store.rev++ → 订阅者（左栏标题、索引、保存状态）更新
```

对比现状：每击键 1 次 stringify + 2 次 parse + 2 次全库扫描（评估 §2.2）。**[约束]** 采用防抖后必须保证「离开页面前 flush」，否则会丢最后一次输入；列出四个 flush 触发点：切页、失焦、`visibilitychange=hidden`、`pagehide`。

### 4.4 草稿与旧数据兼容

- 读取一次旧的 `kimo_editor_draft`：若非空且当前没有选中页，工作台顶部显示一次性横幅「发现未保存草稿 · 恢复 / 丢弃」；恢复 = 新建页写入，随后删除旧 key。
- `kimo_editor_drafts`（多草稿）直接删除，不迁移（仅测试使用，无真实数据来源）。

---

## 5. 三栏布局与响应式

### 5.1 关键前提：应用侧边栏仍占 280px

**[现状]** 全屏子页从顶栏下方开始，保留侧边栏（`AIChat.tsx:6102-6107`），桌面侧边栏宽 280px（`AIChat.tsx:5961-5967`），可折叠为 0。因此「视口宽度」不等于「工作台宽度」。

**结论**：断点不能用视口 `lg:` 判断，必须用**容器查询**。实现上优先用原生 CSS：工作台根节点 `container-type: inline-size`，内部用 `@container (min-width: 1024px)` / `(min-width: 720px)`；若团队希望统一走 Tailwind，再评估其 `@container` 变体语法（不把具体变体写法写死，避免与工具链版本绑定）。

### 5.2 桌面结构（容器 ≥ 1024px）

```text
┌──────────────────────────────────────────────────────────────────────┐
│ KbToolbar  h=44                                                      │
│ 面包屑（知识库 / 父页 / 当前页）  保存状态  同步胶囊  ⌘K  洞察  ⋯      │
├──────────────┬───────────────────────────────────┬───────────────────┤
│ KbSidebar    │ KbEditorPane                      │ KbInspector       │
│ w=240        │ flex-1（内容 max-w 72ch 居中）     │ w=260             │
│ border-r     │ overflow-y-auto                   │ border-l          │
│              │                                   │ 链接 / 标签 / 同步 │
│ 搜索触发      │ 页头：父页路径 + 保存指示（40）    │                   │
│ 页面树(滚动)  │ BlockNote（内部滚动）             │ 反链/出链/死链      │
│ ＋新建        │ 底部：字数 · 更新时间（28）        │ 标签云             │
└──────────────┴───────────────────────────────────┴───────────────────┘
```

尺寸与滚动：

| 区域 | 宽度 | 滚动 | 备注 |
|---|---|---|---|
| `KbToolbar` | 100% | 无 | `h-11`，`border-b border-line` |
| `KbSidebar` | 240px 固定 | 树区域 `overflow-y-auto` | 顶部 40px 新建/搜索、底部 12px 留白 |
| `KbEditorPane` | `flex-1 min-w-0` | 外层滚动 + 内容 `max-w-[72ch]` | 与 `--max-article-width: 72ch` 一致（`index.css:76`） |
| `KbInspector` | 260px 固定 | 自身 `overflow-y-auto` | 折叠时宽度 0 + `opacity-0`，200ms `--ease-soft` |

折叠交互：

- `KbToolbar` 右侧按钮切换；`aria-expanded` / `aria-controls`；状态写入 `kimo_kb_ui_${pageId}`。
- 折叠动画只动 `width` 与 `opacity`，内部内容 `pointer-events-none`，避免布局抖动；折叠后中栏内容宽度变化用 `transition-[width]` 同步。
- 折叠时若 `inspector.tab==="sync"` 且有冲突，工具栏同步胶囊显示冲突数（不依赖右栏可见）。

### 5.3 断点行为表

| 工作台容器宽度 | 布局 | 页面树 | 洞察栏 | 工具栏 |
|---|---|---|---|---|
| ≥ 1024px | 三栏 | 固定 240 | 固定 260，可折叠 | 全量 |
| 720–1023px | 两栏 | 220，可通过按钮收起为 0 | **抽屉**（右侧 280，遮罩） | 洞察按钮变抽屉 |
| < 720px | 单栏两级 | 列表页（全屏） | 底部抽屉 85vh | 返回 + 标题 + 保存点 + ⋯ |

换算参考（应用侧边栏 280、视口 1440/1280/1024/768）：

| 视口 | 侧边栏 | 工作台容器 | 命中布局 |
|---:|---:|---:|---|
| 1440 | 280 | 1160 | 三栏 |
| 1280 | 280 | 1000 | 两栏（1024 阈值差 24px） |
| 1024 | 280 | 744 | 两栏 |
| 768 | 0（移动端侧边栏为覆盖层） | 768 | 两栏 |
| 375 | 0 | 375 | 单栏两级 |

> 若希望 1280 也进三栏，可把三栏阈值降到 960；建议先用 1024 并留出中栏最小 520px 的保险。**[推断]**

### 5.4 空态与边界

| 场景 | 中栏 | 洞察栏 |
|---|---|---|
| 无任何页面 | 居中：说明 + 「新建页面」主按钮（复用现有文案风格） | 隐藏内容，显示「暂无页面」 |
| 有页面但未选中 | 最近 5 页列表（复用 `recentKb`）+ 新建入口 | 显示全局标签与同步状态 |
| 选中的页被删除 | 回到未选中态 + toast | 清空链接区 |
| 编辑器加载中 | 骨架（`编辑器加载中…` 保留现有文案，`AgentPanel.tsx:1462-1467`） | 正常 |
| 编辑器异常 | `KbEditorBoundary` 降级 textarea（保留，`AgentPanel.tsx:55-88`） | 正常 |

### 5.5 键盘与焦点

| 快捷键 | 行为 | 作用域 |
|---|---|---|
| `⌘K` / `Ctrl+K` | 打开命令面板 | 工作台 |
| `Esc` | 关闭最上层浮层（对比 > 面板 > 抽屉 > 面板） | 工作台 |
| `⌘\` | 切换洞察栏（桌面） | 工作台 |
| `Alt+↑ / Alt+↓` | 上一页 / 下一页（按树顺序） | 工作台（编辑器未聚焦时） |
| `Enter` | 树行打开 | 树 |

**[约束]** 不与 BlockNote 的 `⌘B/⌘I/⌘Z` 冲突；焦点进入编辑器后，除 `⌘K`/`Esc` 外不再劫持。命令面板打开时 `focus trap`，关闭后焦点回到触发按钮。

---

## 6. 移动端两级页面 + 抽屉

### 6.1 结构

```text
mobilePane = "list"                     mobilePane = "page"
┌────────────────────────┐              ┌────────────────────────┐
│ 顶栏：知识库 · ⌘K · ＋  │              │ ← 返回  标题   ●保存  ⋯ │
│ 搜索/标签快捷            │  点击页面 →  │ BlockNote（全屏滚动）   │
│ 页面树（44px 行）        │  ← 返回      │                        │
│ ...                    │              │                        │
└────────────────────────┘              └────────────────────────┘
                                           ⋯ → 底部抽屉（链接/标签/同步）
```

### 6.2 交互细节

1. **列表页**：行高 44px，缩进 `12 + depth*16`（与 `KbPicker` 现有 44px/16px 规格一致，`KbPicker.tsx:60`）；行右侧 `⋯` 菜单（新建子页/重命名/删除/移动）；长按不启用（与对话会话列表的长按菜单区分）。
2. **进入页面**：点击行 → `mobilePane="page"`；若 P3 接了路由则 `pushState`，否则压入一条历史记录用于返回键。
3. **返回**：
   - 顶部 `←`：`flushKbDraft()` → `mobilePane="list"`；
   - 系统返回键/手势：`popstate` → 同上；若 `paletteOpen/compare/syncPanel` 打开，先关最上层。
4. **抽屉**：底部 sheet，`maxHeight: min(85vh, visualViewport.height - 24)`，顶部 1px 把手 + 下拉关闭（阈值 90px 或速度 >0.55px/ms，复用 `KbPicker.tsx:260-282` 的手势参数）；打开时 `document.body.style.overflow="hidden"`（`KbPicker.tsx:242-250`）。
5. **键盘与安全区**：监听 `visualViewport` 调整抽屉底边与高度（`KbPicker.tsx:216-240`）；底部操作区 `padding-bottom: max(12px, env(safe-area-inset-bottom))`。
6. **保存状态**：页头右侧一个 4px 圆点（灰=已保存、琥珀=保存中、红=失败），失败点击打开重试；不在移动端显示字数（省空间）。
7. **AI 定位进入**：`openEntryRequest` 到达时直接 `mobilePane="page"` + 聚焦编辑器；返回后回到列表并高亮该行。
8. **输入法**：编辑器为 `contenteditable`，键盘弹起时页头保持 sticky，编辑器滚动容器用 `min-h-0`，避免输入框被顶出（沿用全屏页 `viewportH` 处理思路，`AIChat.tsx:6092-6097`）。

### 6.3 移动端删减项

- 不做左右滑动切换页面（与块缩进手势冲突）。
- 不做多选/批量移动（当前树也无多选）。
- 洞察栏不使用 `hidden lg:flex` 的隐式隐藏；直接条件渲染，避免不可见仍计算（修正 `KbInsightPanel.tsx:83-92` 的问题）。

---

## 7. BlockNote 嵌入约束的处理

### 7.1 只 seed 一次

**[现状]** `KbBlockEditor` 用 `seeded.current` 保证首帧 seed 一次，之后不回灌（`KbBlockEditor.tsx:61-73`）；切换页靠 `key={activeEntry.id}` 重挂载（`AgentPanel.tsx:1470-1482`）。

**[目标]** 明确「编辑器拥有当前页的草稿」：

```ts
// 设计草案：KbEditorPane 关键契约
interface KbEditorPaneProps {
  entry: KbEntryRecord;
  /** 内容版本：外部变更（Notion 拉取/冲突解决）时递增，用于强制重挂载 */
  contentRev: number;
  onChange: (markdown: string) => void;   // 只进内存草稿
  onReady?: () => void;
  onFlushRequest?: () => void;
}
// 重挂载键：`${entry.id}:${contentRev}`，而不是仅 entry.id
```

外部变更处理矩阵：

| 场景 | 编辑器有未保存草稿 | 处理 |
|---|---|---|
| 同页外部更新（Notion 拉取） | 否 | `contentRev++` → 重挂载 seed 新内容 |
| 同上 | 是 | **不重挂载**；顶部横幅「该页面在 Notion 已更新 · 对比 / 保留本地 / 采用 Notion」，进入冲突对比 |
| 切换页面 | 是 | 先 `flushKbDraft()`，再切 |
| 冲突解决选择「采用 Notion」 | 任意 | `flush` 丢弃本地草稿 → 写 store → `contentRev++` |

**[约束]** 禁止在 `onChange` 里回写编辑器 value（现有实现已避免）；禁止用 `initialContent` 传空数组（BlockNote 0.53 会抛错，`KbBlockEditor.tsx:39-41`）。

### 7.2 Markdown 有损转换

**[现状]** 存储格式是 Markdown；输出用 `blocksToMarkdownLossy`（`KbBlockEditor.tsx:76`）。

**[目标]** 把「有损」变成可管理的契约：

1. **定义支持块白名单**：段落、H1–H3、无序/有序列表、引用、代码块、分割线、图片、表格（若 round-trip 稳定）。其余块（自定义 callout、折叠块、嵌套列）在导入时降级为引用块并提示。
2. **版本字段**：`KbEntryRecord` 新增可选 `contentFormat?: "markdown"`；缺省视为 markdown，无需迁移。
3. **金标用例**：新增 `src/lib/__tests__/kbMarkdown.test.ts`，固定 10 份样例（中英混排、表格、代码块、图片、嵌套列表、链接、行内样式、emoji、超长单行、空文档），断言「Markdown → blocks → Markdown」稳定（允许已知归一化，如 `*`→`-`）。
4. **导入提示**：不支持的块在保存时给出一次性提示「部分块已按 Markdown 简化」，不静默丢内容。
5. **标题仍由正文推导**：保留 `deriveEntryTitle` 与 `titleLocked`；编辑器不再提供独立标题框，页头面包屑只读。

### 7.3 chunk 体积

**[现状 实测]** `KbBlockEditor` 934.92 kB（gzip 277.73）+ CSS 252.23 kB（gzip 37.40），已懒加载且不在首屏（`dist/index.html`）。

**[目标]** 保持并加预算：

| 约束 | 做法 |
|---|---|
| 编辑器不进首屏 | `KbWorkspace` 本身 `lazy`，`KbBlockEditor` 在 `KbEditorPane` 内再 `lazy`；不 `preload`、不 `modulepreload` |
| 三栏不同时拉编辑器 | 未选中页时不挂载 `KbEditorPane`，只渲染空态 |
| 面板按需 | `KbSyncPanel` / `KbConflictView` 仅在打开时动态 import（冲突 diff 组件独立 chunk） |
| 样式 | `@blocknote/core/fonts/inter.css` 已引入；检查是否需要（项目用 Manrope + 系统字体），若不需要则移除，直接减少字体 CSS |
| 预算 | 首屏主包 gzip ≤ 300 kB（当前 289.32）；编辑器 chunk gzip ≤ 300 kB；`KbWorkspace`（不含编辑器）gzip ≤ 60 kB |
| 防回归 | 构建后脚本比对 `dist/assets` 体积，超预算即失败（P5 落地） |

### 7.4 Mantine 与 Tailwind token 不互通

**[现状]** `src/` 无 `@mantine/*` 直接 import；Mantine 仅由 `@blocknote/mantine` 引入；现有覆盖只有 8 条 `.kimo-block-editor` 规则（`index.css:1292-1331`），主题只传 `theme="light|dark"`（`KbBlockEditor.tsx:80-86`）。

**[目标]** 用 BlockNote 自身的主题变量做「一次映射」，见 §8。要点：

- 变量定义在 `.bn-root` 与 `.bn-root[data-color-scheme="dark"]`（`@blocknote/react/src/editor/styles.css:4-72`）。
- 覆盖选择器用 `.kimo-block-editor .bn-root[data-color-scheme]`（特异性 0,3,0），**一份规则同时覆盖亮/暗**，因为我们的 token 已在 `.dark` 下翻转（`index.css:44-72`），不需要写第二套暗色。
- 不用 `!important`；若个别 Mantine 组件（Menu/Tooltip）不在 `.bn-root` 内，检查其 portal 挂载点，再补 `.kimo-block-editor` 作用域或 `classNames` 属性。

### 7.5 块拖拽与页面树拖拽手势冲突

**[现状]** 页面树用 HTML5 DnD，只有抓柄 `draggable`（`KbPageTree.tsx:268-274`），行上 `onDragOver/drop`（`KbPageTree.tsx:263-265`）；BlockNote 自带块手柄拖拽（ProseMirror）。同屏后两者可能互相误触发。

**[目标]** 用「拖拽来源标记 + 接收方校验」隔离：

```ts
// 页面树
e.dataTransfer.setData("application/x-kb-entry", entry.id);
e.dataTransfer.effectAllowed = "move";

// 页面树 drop 处理器（唯一入口）
const draggedId = e.dataTransfer.getData("application/x-kb-entry");
if (!draggedId) return; // 不是页面树拖拽 → 忽略（编辑器块拖拽）
```

- 页面树容器 `onDragOver` 只在 `dataTransfer.types.includes("application/x-kb-entry")` 时 `preventDefault`，否则让事件穿透给编辑器。
- 编辑器块拖拽不设置上述 MIME，因此不会被树误接收。
- 树行的 `⋯/折叠/名称` 均 `draggable=false`；抓柄仍是唯一拖拽起点。
- 移动端统一禁用树拖拽（HTML5 DnD 在触屏不可靠），改为 `⋯` 菜单「移动到…」的选择器（复用现有 `onMove`）。

---

## 8. 统一风格：token 与 BlockNote 变量映射

### 8.1 现有 token（唯一设计源）

来自 `src/index.css:10-41`（暗色覆盖 44-72）：

| 类别 | token |
|---|---|
| 背景 | `--color-bg` `--color-surface` `--color-surface-raised` `--color-sunken` |
| 描边 | `--color-line` `--color-line-strong` |
| 文字 | `--color-fg` `--color-fg-muted` |
| 强调 | `--color-accent` `--color-accent-soft` `--color-lavender` `--color-sand` `--color-brand` `--color-on-brand` |
| 状态 | `--color-success` `--color-warning` `--color-danger` |
| 圆角 | `--radius-sm` 8 / `--radius-control` 12 / `--radius-card` 20 / `--radius-sheet` 26 |
| 阴影 | `--shadow-soft` `--shadow-card` `--shadow-float` |
| 字体 | `--font-sans`（Manrope + 中文系统栈，`index.css:89-92`） |
| 动效 | `--ease-soft` `--ease-standard` `--dur-quick/base/slow` |

### 8.2 BlockNote 变量映射表（完整）

实现位置：`src/components/kb/kb.css`，选择器 `.kimo-block-editor .bn-root[data-color-scheme]`。

| BlockNote 变量 | 映射值 | 说明 |
|---|---|---|
| `--bn-colors-editor-text` | `var(--color-fg)` | 正文 |
| `--bn-colors-editor-background` | `var(--color-surface)` | 编辑区底 |
| `--bn-colors-menu-text` | `var(--color-fg)` | 斜杠菜单/下拉 |
| `--bn-colors-menu-background` | `var(--color-surface)` | 菜单底（配合 `--shadow-float`） |
| `--bn-colors-tooltip-text` | `var(--color-fg)` | |
| `--bn-colors-tooltip-background` | `var(--color-sunken)` | |
| `--bn-colors-hovered-text` | `var(--color-fg)` | |
| `--bn-colors-hovered-background` | `var(--color-sunken)` | 与树行 hover 一致 |
| `--bn-colors-selected-text` | `var(--color-on-brand)` | |
| `--bn-colors-selected-background` | `var(--color-accent)` | 文本选区/选中项 |
| `--bn-colors-disabled-text` | `var(--color-fg-muted)` | |
| `--bn-colors-disabled-background` | `var(--color-sunken)` | |
| `--bn-colors-shadow` | `var(--color-line-strong)` | 供 BlockNote 派生阴影 |
| `--bn-colors-border` | `var(--color-line)` | |
| `--bn-colors-side-menu` | `var(--color-fg-muted)` | 块手柄/加号 |
| `--bn-font-family` | `var(--font-sans)` | |
| `--bn-border-radius` | `var(--radius-sm)` | 派生 small/medium/large |
| `--bn-shadow-medium` | `var(--shadow-soft)` | 菜单/浮层 |
| `--bn-shadow-light` | `var(--shadow-soft)` | |
| `--bn-border` | `1px solid var(--color-line)` | |

高亮色（9 组，18 个变量）映射到现有调色板；背景用 `color-mix` 生成同色系浅底，避免新增色值：

| 高亮 | text | background |
|---|---|---|
| gray | `var(--color-fg-muted)` | `var(--color-sunken)` |
| brown | `var(--color-warning)` | `color-mix(in oklab, var(--color-sand) 70%, var(--color-surface))` |
| red | `var(--color-danger)` | `color-mix(in oklab, var(--color-danger) 16%, var(--color-surface))` |
| orange | `var(--color-warning)` | `color-mix(in oklab, var(--color-warning) 18%, var(--color-surface))` |
| yellow | `var(--color-warning)` | `color-mix(in oklab, var(--color-warning) 12%, var(--color-surface))` |
| green | `var(--color-success)` | `color-mix(in oklab, var(--color-success) 16%, var(--color-surface))` |
| blue | `var(--color-accent)` | `var(--color-accent-soft)` |
| purple | `var(--color-accent)` | `var(--color-lavender)` |
| pink | `var(--color-danger)` | `color-mix(in oklab, var(--color-danger) 12%, var(--color-surface))` |

### 8.3 其它风格对齐

| 项 | 现状 | 目标 |
|---|---|---|
| 知识库树样式 | `index.css:1332-1559` 约 239 行手写类 | 迁到 `kb.css`，改用 token；行高 34（桌面）/44（移动），选中共用 `bg-accent-soft` |
| 字号 | `10/11/12/13/13.5px` 混用 | 11/12/13/15 四档；页面标题 20/16 |
| 空态 | 多处各自实现 | 统一 `KbEmptyState`（图标 + 一句说明 + 主操作） |
| 加载 | 文案不一 | 统一骨架条 + 「加载中」文案 |
| 危险操作 | 各自红色 | 统一 `text-danger` + `hover:bg-danger/10`（与现有删除按钮一致） |
| 代码块 | Milkdown 遗留高亮 | 删除 Milkdown 段，沿用 BlockNote 代码块 + `--color-code` token |
| 焦点环 | 不统一 | `outline: 2px solid var(--color-accent)` + `outline-offset: 2px` |

---

## 9. Notion 双向合并与冲突（含 UI 位置）

### 9.1 现状与缺口

**[现状]** 拉取时以 `notionSyncedAt < lastEdited` 判断远端更新，dirty 条目跳过覆盖（[kbStore.ts](file:///workspace/LumiaChat-td19y9db/src/lib/kbStore.ts#L817-L865)）；推送时直接镜像覆盖（`kbStore.ts:413-453`）。问题：

1. 没有「本地最后修改时间」字段，无法判定「本地也改过」；`KbEntryRecord` 只有 `createdAt` 与 `notionSyncedAt`（`kb.ts:185-208`）。
2. 冲突没有入口，dirty 只是「暂不覆盖」，用户看不到差异。
3. 删除没有 tombstone，拉取会把已删页面重新导入。

### 9.2 数据模型（新增字段全部可选，旧数据兼容）

```ts
// 设计草案：src/lib/kb/types.ts
export interface KbEntryRecord {
  // ...现有字段不变
  /** 本地内容最后修改时间（新） */
  localUpdatedAt?: number;
  /** 上次成功同步时的内容指纹（新，短哈希即可） */
  notionSyncedHash?: string;
  /** 上次拉取到的远端 lastEdited（新） */
  notionRemoteEditedAt?: number;
}

export interface KbConflict {
  id: string;                 // `${entryId}:${notionId}:${kind}`
  entryId: string;
  notionId?: string;
  title: string;
  kind: "content" | "title" | "parent" | "remote-deleted" | "local-deleted";
  local: { name: string; content: string; updatedAt?: number };
  remote: { name: string; content: string; lastEdited?: number };
  /** 三方合并基线（上次同步时的内容），用于 diff */
  base?: { content: string; syncedAt?: number };
  detectedAt: number;
}
```

### 9.3 检测规则（纯函数，可单测）

```ts
// 设计草案：src/lib/kb/conflicts.ts
export interface MergeInput {
  local?: KbEntryRecord;
  remote?: { id: string; title: string; lastEdited: number; content: string; parentId?: string };
  base?: { content: string; syncedAt?: number; hash?: string };
  /** 本地删除墓碑（T3.5）：有值时只做删除对账，不参与内容合并 */
  localTombstone?: { deletedAt: number };
}
export type MergeDecision =
  | { type: "fast-forward-local" }        // 仅远端变
  | { type: "push-local" }                // 仅本地变
  | { type: "create-remote" }             // 本地新增
  | { type: "import-remote" }             // 远端新增
  | { type: "delete-local" }              // 远端已删且本地未改
  | { type: "delete-remote" }             // 本地墓碑且远端未改
  | { type: "in-sync" }
  | { type: "conflict"; kinds: KbConflict["kind"][] };

export function decideMerge(input: MergeInput): MergeDecision;
```

判定顺序（逐条、确定性）：

1. 两边都没有 → `in-sync`。
2. 本地无 `notionId`、远端同标题存在 → `conflict: title`（由用户选择「关联」或「新建同名」），不自动合并。
3. `localUpdatedAt > notionSyncedAt` 且 `remote.lastEdited > (notionRemoteEditedAt ?? notionSyncedAt)` → `conflict: content`。
4. 仅本地新 → `push-local`；仅远端新 → `fast-forward-local`（写 `notionRemoteEditedAt`）。
5. `titleLocked` 且远端标题不同 → 至少一个 `conflict: title`（即使正文未变）。
6. 远端页面不存在且本地 `localUpdatedAt > notionSyncedAt` → `conflict: remote-deleted`；否则按 tombstone 规则删除本地。
7. 本地 tombstone（`kimo_kb_tombstones_v1`）且远端 `lastEdited <= deletedAt` → 删远端；否则 `conflict: local-deleted`。

**[约束]** 自动路径只允许「单边变更」；任何双边变更一律 `conflict`，由用户逐条处理（符合已确认前提）。

### 9.4 UI 入口与位置

| 位置 | 内容 | 交互 |
|---|---|---|
| `KbToolbar` 同步胶囊 | `已同步 N/M` / `同步中` / `N 条待处理` / `N 条冲突` | 点击打开 `KbSyncPanel`；冲突时用 `--color-warning` |
| `KbInspector` → 同步 tab | 当前页同步状态、上次同步时间、冲突入口 | 「对比处理」按钮打开 `KbConflictView` |
| `KbSyncPanel`（工作台右侧抽屉 / 移动端全屏 sheet） | 状态头、冲突列表、待推送、最近日志（环形 20 条）、操作（立即同步/重试/打开 Notion） | 冲突行 → 对比 |
| `KbConflictView`（全屏覆盖层，保留 diff 空间） | 见 §9.5 | 逐条选择后回列表 |
| 编辑器顶部横幅 | 当前页被远端更新且本地有草稿 | 「对比 / 保留本地 / 采用 Notion」 |

**[目标]** 删除现有 `KbInsightPanel` 底部的同步卡与 `AgentPanel ⋯` 里的迁移项，统一进 `KbSyncPanel`；撤销仍在 `⋯`（与同步无关）。

### 9.5 冲突对比视图（为对比留好位置）

```text
┌──────────────────────────────────────────────────────────────────────┐
│ 冲突处理 · 「页面标题」                          1 / 3      [关闭]    │
│ 本地修改：2026-12-16 14:02    Notion 修改：2026-12-16 14:05          │
│ 差异：正文 · 标题                                                     │
├───────────────────────────────┬──────────────────────────────────────┤
│ 本地（可编辑）                 │ Notion（只读）                        │
│ 行级 diff：+ / - 标记          │ 行级 diff                            │
│ 统一 diff / 并排 切换          │                                      │
├───────────────────────────────┴──────────────────────────────────────┤
│ [保留本地并覆盖 Notion] [采用 Notion 覆盖本地] [手动合并] [稍后]       │
└──────────────────────────────────────────────────────────────────────┘
```

- 对比区固定两列（桌面 `grid-cols-2`，移动端纵向堆叠「本地 / Notion」两段，可折叠）。
- diff 只做**行级**（Markdown 行），不引入 diff 库依赖前先实现 LCS（≤200 行）；超长内容按段落折叠（每段默认 12 行）。
- 「手动合并」= 把远端内容作为附件插入编辑器（或替换草稿）并聚焦，用户保存后走正常推送；保存前不写 store。
- 每个冲突处理后立即更新列表计数；全部处理完自动关闭面板。
- 冲突状态不阻断其它页面编辑；只阻断该条的自动推送。

### 9.6 同步状态机

```text
idle → pulling → (conflicts? conflict : pushing) → idle
                 ↘ error（可重试）
conflict → resolving（逐条）→ pushing(单条) → idle
```

- 拉取与推送串行（沿用现有 `syncChain` 思路，`kbStore.ts:209-297`），冲突解决按条入队。
- 网络失败：保留本地，`error` 显示可重试；不静默转成本地模式（现有 `syncEntryNotion` 失败返回 error，可沿用）。

### 9.7 测试样例（实施时新增）

`src/lib/__tests__/kbConflicts.test.ts`，表驱动覆盖：

1. 仅本地变 → push；
2. 仅远端变 → fast-forward；
3. 双边改正文 → conflict content；
4. 双边只改标题 + `titleLocked` → conflict title；
5. 远端删除 + 本地改 → conflict remote-deleted；
6. 本地 tombstone + 远端未改 → 删远端；
7. 远端新增同名 → conflict title；
8. 内容 hash 相同但时间不同 → in-sync（避免误报）。

`KbConflictView` 交互用 `KbPicker.test.tsx` 同款 RTL 测试（现有测试基建：`src/components/__tests__/KbPicker.test.tsx`）。

---

## 10. 分阶段任务拆分

> 每个任务可独立提交、独立回滚；依赖列写明前置任务。验收统一包含 `npm run lint && npm run build && npm test`，下表只列**额外**验收。

### P0 地基（不改 UI，先让后续改动可测）

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T0.1 | 抽 `entriesStore`：`getSnapshot/subscribe/mutate/flush`，内部仍读写 `kimo_kb_entries`，加 `kimo_kb_entries_rev` | `src/lib/kb/entriesStore.ts`（新）、`src/lib/kb.ts`（转调） | — | 新增 `kbEntriesStore.test.ts`：并发修订号、flush、订阅通知；现有 `kb.test.ts` 不改仍绿 |
| T0.2 | 抽 `kbIndex`：树行/标签/链接/搜索一次构建 | `src/lib/kb/index.ts`（新） | T0.1 | 与 `kbVault`/`buildKbTreeRows` 结果一致的对照测试 |
| T0.3 | 统一类型：`KbEntryRecord` 单一来源，`KbPicker` 的 `KbNote` 改为导入 | `src/lib/kb/types.ts`（新）、`KbPicker.tsx` | — | 类型检查通过；`KbPicker.test.tsx` 绿 |
| T0.4 | 删除死代码：多草稿 API、`findKbNoteByTitle`、Milkdown CSS | `kb.ts`、`index.css`、`kb.test.ts`（删对应用例） | T0.3 | 包体 CSS 减小；测试数变化需在提交说明记录 |
| T0.5 | Notion 冲突纯函数 `decideMerge` + 单测（先不接 UI） | `src/lib/kb/conflicts.ts`（新） | T0.3 | `kbConflicts.test.ts` 8 个场景全绿 |

### P1 组件搬迁与入口收敛（视觉仍可先保持两 tab）

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T1.1 | 新建 `src/components/kb/` 骨架：`KbWorkspace`（先渲染现有两 tab 结构）、`KbToolbar`、`KbSidebar`、`KbEditorPane`、`KbInspector` | `components/kb/*`（新）、`components/KbPageTree.tsx` 迁移 | T0.1-T0.3 | 手工：列表/编辑/新建/重命名/删除/拖拽与现状一致 |
| T1.2 | 把 AgentPanel 的 KB state/handler/JSX 迁到 `KbWorkspace`；AgentPanel 只留 artifacts/live2d | `AgentPanel.tsx`、`AIChat.tsx` | T1.1 | AgentPanel 行数下降；抽屉打开/关闭正常；`AGENT_TABS` 归一化用例 |
| T1.3 | `AIChat` 全屏 `kb` 分支渲染 `KbWorkspace`；删除 `kbPaneTab`；`openEntryRequest` 取代 `agentKbOpen + initTab` | `AIChat.tsx` | T1.2 | AI 保存后能定位到页；刷新回对话；无 tab 残留 |
| T1.4 | 删除文本协议与意图兜底；`panelPlugin` 改为 `openKb(entryId?)` | `AIChat.tsx`、`kb.ts`、`panelPlugin.ts` | T1.3 | 手动：AI「保存到知识库」只走工具；工具卡正常 |
| T1.5 | 收敛导入/导出/撤销到 `KbToolbar ⋯`；删除悬浮＋重复入口 | `KbToolbar.tsx` | T1.1 | 导入 JSON/MD、导出 JSON/MD、撤销各一次 |
| T1.6 | `KbPicker` 复用 `KbIndex` 与共享行组件 | `KbPicker.tsx`、`KbRow.tsx` | T0.2 | `KbPicker.test.tsx` 绿；大量条目下搜索一致 |

### P2 三栏与移动端

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T2.1 | 三栏布局（容器查询）：240/auto/260，折叠动画与持久化 | `KbWorkspace.tsx`、`KbInspector.tsx`、`kb.css` | T1.2 | 视口 1440/1280/1024 截图；折叠后刷新保持 |
| T2.2 | 两栏档（720–1023）：树 220 + 编辑，洞察抽屉 | 同上 | T2.1 | 1024 视口下不出现横向滚动；抽屉 Esc 关闭 |
| T2.3 | 移动端两级 + 抽屉 + 返回键 + 安全区 | 同上 | T2.2 | 375/768 截图；键盘弹起不遮挡；Android 返回有效 |
| T2.4 | 命令面板：跳页/标签/新建/导入导出/打开同步 | `KbCommandPalette.tsx` | T0.2、T2.1 | ⌘K 打开；键盘上下选择；Esc 关闭；焦点返回 |
| T2.5 | 空态/加载/错误统一组件 | `KbEmptyState`、`KbEditorPane` | T2.1 | 无页面、未选中、被删除、编辑器异常四种状态 |
| T2.6 | 删除旧右栏的搜索与同步卡；`KbInspector` 只保留链接/标签/同步入口 | `KbInspector.tsx`、`index.css` | T2.1 | 三处搜索只剩命令面板 + Picker |
| T2.7（可选） | `/kb/:entryId` 深链 + SPA 回退验证 | `AIChat.tsx`、路由 | T2.1 | 直接访问、刷新、前进后退；Worker 回退不 404 |

### P3 Notion 冲突 UI 与合并接线

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T3.1 | 冲突数据落地：新增 `localUpdatedAt/notionSyncedHash/notionRemoteEditedAt`；推送/拉取时维护 | `kb.ts`、`kbStore.ts`、`conflicts.ts` | T0.5 | 旧数据缺省不报错；单测覆盖字段维护 |
| T3.2 | `KbSyncPanel`：状态、冲突列表、待推送、最近日志 | `KbSyncPanel.tsx` | T3.1、T2.1 | 用注入 fetch 的 mock 跑通三类状态 |
| T3.3 | `KbConflictView`：行级 diff、并排/统一、逐条选择、手动合并 | `KbConflictView.tsx` | T3.2 | 8 个冲突场景逐一手工验证；选择后计数与状态正确 |
| T3.4 | 编辑器横幅：远端更新 + 本地草稿时提示，不静默重挂载 | `KbEditorPane.tsx` | T3.3 | 双侧修改时编辑器内容不被覆盖 |
| T3.5 | tombstone：`kimo_kb_tombstones_v1` + 删除/对账逻辑 | `kbStore.ts`、`conflicts.ts` | T3.1 | 删除后拉取不再复活；冲突可恢复 |
| T3.6 | 冲突状态接入工具栏胶囊与洞察 tab 徽标 | `KbToolbar.tsx`、`KbInspector.tsx` | T3.2 | 冲突数实时更新；折叠右栏仍可见 |

### P4 性能与存储

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T4.1 | 编辑器防抖写入 + 四个 flush 触发点 | `KbEditorPane.tsx`、`entriesStore.ts` | T0.1、T3.4 | 输入 5 秒仅 1-2 次写；切页/刷新不丢字 |
| T4.2 | 索引替换：树/标签/链接/搜索统一走 `kbIndex` | `KbSidebar`、`KbInspector`、`KbCommandPalette` | T0.2 | 击键时无全库重复扫描（Performance 火焰图对比） |
| T4.3 | 快照策略改为增量（按条目前后值，上限按字节） | `kbStore.ts`、`kbSnapshots.test.ts` | T0.1 | 1 MB 库快照 ≤1.5 倍；撤销行为不变 |
| T4.4 | artifacts 的 `kb` 类型只存引用（`entryId/title/snippet`） | `artifacts.ts`、`kbPlugin.ts`、`AIChat.tsx` | T1.4 | 旧数据兼容读；删除 KB 条目后产物显示「已删除」而非空卡 |
| T4.5 | 修订号并发保护（对齐 `srs.mutateCards`）与 `storage` 事件刷新 | `entriesStore.ts` | T0.1 | 双标签页同时编辑不静默丢更新（手工） |
| T4.6 | 移除 `@blocknote/core/fonts/inter.css`（若与项目字体冲突/冗余） | `KbBlockEditor.tsx` | — | 编辑器字体仍为 `--font-sans`；CSS 体积下降 |

### P5 风格收口、清理与预算

| ID | 任务 | 涉及文件 | 依赖 | 额外验收 |
|---|---|---|---|---|
| T5.1 | `kb.css` + `--bn-*` 全量映射（§8.2） | `kb.css`、`KbBlockEditor.tsx` | T2.1 | 亮/暗双主题截图；菜单/提示/选区/高亮无默认色 |
| T5.2 | 知识库树 Tailwind 化，删除 `index.css` 两段 | `KbPageTree.tsx`、`index.css` | T2.1 | 视觉走查；CSS 体积对比 |
| T5.3 | 字号/空态/加载/危险态统一 | 各 KB 组件 | T2.5 | 设计走查清单 |
| T5.4 | 构建体积预算脚本（首屏/编辑器/工作台） | `scripts/check-bundle-size.mjs`（新）、`package.json` | T2.3 | 超预算构建失败；当前值写入基线 |
| T5.5 | 文档更新：架构审计过期段落、README 知识库章节 | `docs/agent-architecture-audit.md`、`README.md` | 全部 | 与实现一致（FSRS/日志/deck/复习页） |
| T5.6（可选） | 学习侧 `ReviewCard` 统一两套评分 UI | `components/study/ReviewCard.tsx` | T5.1 | 对话/学习库文案一致；现有 srs 测试绿 |

### 10.1 依赖关系图（实施顺序）

```text
T0.1 ─┬─> T0.2 ─┬─> T1.1 ─> T1.2 ─> T1.3 ─┬─> T2.1 ─┬─> T2.2 ─> T2.3
      │        │                        │        ├─> T2.4
T0.3 ─┴─> T0.5 ┘                        │        └─> T2.6 ─> T2.7(?)
                                        ├─> T1.4 ─> T4.4
                                        └─> T1.5 / T1.6
T0.5 ─> T3.1 ─> T3.2 ─> T3.3 ─> T3.4 ─> T3.6
                 └─> T3.5
T2.1/T3.3 ─> T5.1 ─> T5.2 ─> T5.3 ─> T5.4
T4.1/T4.2 依赖 T0.1/T0.2，可与 T2/T3 并行
```

### 10.2 可并行的工作流

- 流 A（UI）：T1.1 → T1.2 → T2.x
- 流 B（Notion）：T0.5 → T3.1 → T3.2 → T3.3
- 流 C（性能）：T0.1 → T0.2 → T4.x
- 流 D（清理/文档）：T0.4 → T5.x

三条流都改 `AIChat.tsx`/`AgentPanel.tsx` 的交界处在 T1.2/T1.3，需串行合并；其余文件基本不重叠。

---

## 11. 验收与回归

### 11.1 命令

```bash
npm ci
npm run lint     # 0 errors（当前 53 warnings 基线，不新增）
npm run build    # 成功；记录 dist 体积
npm test         # 当前 55 files / 867 tests
```

### 11.2 手工矩阵

| 维度 | 用例 |
|---|---|
| 布局 | 视口 1440 / 1280 / 1024 / 768 / 375；侧边栏展开+折叠各一次；洞察栏开合；刷新恢复 |
| 编辑 | 新建页 → 输入 → 切换页 → 返回（内容不丢）；连续输入 5 秒；撤销/重做；粘贴图片 |
| 树 | 新建子页、重命名、恢复自动标题、拖拽同级排序、拖拽改父、删除后撤销 |
| 搜索 | ⌘K 跳页、标签过滤、无结果空态、Esc 关闭 |
| 导入导出 | JSON 多文件、Markdown 单文件、导出后重新导入 |
| Notion | 仅本地改、仅远端改、双侧改（标题/正文）、远端删除、本地删除、手动合并；断网重试 |
| AI | kb_save/kb_delete/kb_search/kb_read；保存后定位；panelPlugin 打开知识库 |
| 移动端 | 列表→页面→返回；抽屉手势与 Esc；键盘弹起；安全区 |
| 可访问性 | Tab 顺序、焦点环、aria-expanded/aria-controls、`prefers-reduced-motion` |

### 11.3 体积与性能预算

| 指标 | 基线 | 预算 |
|---|---|---|
| 首屏主包 gzip | 289.32 kB | ≤ 300 kB（不得因工作台增加） |
| `KbBlockEditor` gzip | 277.73 kB | ≤ 300 kB |
| `KbBlockEditor` CSS gzip | 37.40 kB | ≤ 40 kB |
| `KbWorkspace`（不含编辑器）gzip | 新增 | ≤ 60 kB |
| 500 条 × 2 KB 数据集输入 5 秒 | 未测 | 无 >50ms 长任务；写入 ≤ 2 次/秒 |
| 1 MB 知识库快照占用 | 约 6 倍（评估 §2.3） | ≤ 1.5 倍 |

### 11.4 回滚

- 按阶段提交，每阶段可独立 revert；T1.2/T1.3 必须同一个 PR（AgentPanel 与 AIChat 的 props 契约同时切换），其余任务尽量独立 PR。
- 存储格式始终向后兼容：只新增可选字段与 key，不做破坏性迁移；回滚旧版本代码时可忽略新字段。

---

## 12. 风险与待确认

| 风险 | 影响 | 缓解 |
|---|---|---|
| 容器查询与现有 `lg:` 断点混用 | 1024 视口出现拥挤/横滚 | 只在 `KbWorkspace` 内用 `@container`；应用壳继续用视口断点；111 的验收覆盖 1024 |
| BlockNote 样式加载顺序不稳定（懒加载 CSS） | token 映射被默认主题覆盖 | 覆盖选择器用 `.kimo-block-editor .bn-root[data-color-scheme]`（0,3,0）；构建后目检亮/暗 |
| Markdown 有损导致用户内容变化 | 数据信任问题 | 金标用例 + 不支持块提示 + 冲突对比兜底 |
| 防抖写入丢最后一次输入 | 数据丢失 | 四个 flush 触发点 + 测试断言（切页/刷新） |
| Notion 移动页面会重建页面 id | 外部引用失效 | 冲突视图明确提示「移动将重建 Notion 页面」；默认不自动移动 |
| `localUpdatedAt` 历史缺失 | 首次升级冲突误判 | 迁移时用 `notionSyncedAt ?? createdAt` 初始化；首次同步走单边判定，不产生冲突 |
| `KbPicker` 与工作台共用索引但生命周期不同 | 内存中两份索引 | 索引按 entries rev 记忆化；Picker 关闭即释放 |

**待确认**（不影响开工，但影响 T2.7/T3.5 的范围）：

1. 是否接受新增 `localUpdatedAt` 等可选字段（只写不迁移，旧版本可忽略）。
2. 三栏阈值用 1024 还是 960（影响 1280 视口是否三栏）。
3. 是否需要 `/kb/:id` 深链（P2.7）；若需要，是否接受刷新后仍停留知识库（当前刷新回对话）。
4. 删除策略：本地删除是否立即删 Notion 页面，还是进入 tombstone 待确认（当前 `deleteKbEntrySmart` 立即删，`kbStore.ts:511-536`）。

---

## 附录 A：目标文件与现状文件对照

| 现状 | 目标 | 动作 |
|---|---|---|
| `components/AgentPanel.tsx`（KB 部分约 700 行） | `components/kb/KbWorkspace.tsx` 等 | 迁移 |
| `components/KbPageTree.tsx` | `components/kb/KbPageTree.tsx` | 迁移 + 样式改造 |
| `components/KbInsightPanel.tsx` | `components/kb/KbInspector.tsx` | 拆分 |
| `components/KbBlockEditor.tsx` | `components/kb/KbEditorPane.tsx` 内使用 | 保留 + 扩展 |
| `components/KbPicker.tsx` | 原位 | 复用索引/行组件 |
| `index.css` KB 两段 | `components/kb/kb.css` | 迁出 |
| `lib/kb.ts` | `lib/kb/{entriesStore,index,types,conflicts}.ts` | 拆分，`kb.ts` 保留导出 |
| `lib/kbStore.ts` | `lib/kb/{syncQueue,snapshots,notionRepo}.ts`（P3/P4） | 拆分 |

## 附录 B：新增 / 变更的 localStorage key

| key | 状态 | 用途 |
|---|---|---|
| `kimo_kb_entries` | 不变 | 条目唯一源 |
| `kimo_kb_entries_rev` | 新增 | 并发修订号 |
| `kimo_kb_ui_${pageId}` | 新增 | 选中页、洞察栏开合/tab |
| `kimo_kb_tombstones_v1` | 新增（P3） | 删除对账 |
| `kimo_kb_snapshots` | 格式兼容（P4 改增量） | 撤销 |
| `kimo_editor_draft` | 删除（一次性读取兼容） | 旧草稿恢复提示 |
| `kimo_editor_drafts` | 删除 | 无真实数据来源 |

## 附录 C：文案规范（避免同义多写）

| 场景 | 统一文案 |
|---|---|
| 空知识库 | 还没有页面 · 新建页面 |
| 未选中 | 选择左侧页面开始编辑 |
| 保存中 | 保存中… |
| 已保存 | 已保存 |
| 保存失败 | 保存失败 · 重试 |
| 同步中 | 同步中… |
| 有待推送 | N 条待同步 |
| 有冲突 | N 条冲突待处理 |
| 远端已更新 | Notion 已更新此页面 |
| 删除确认 | 删除「X」？该操作可在撤销中恢复（Notion 侧不可恢复） |
