# 统一知识架构设计（Knowledge Layer）

- 状态：设计稿 + 已落地部分。K0/K1/K2 的只读适配、内存索引、检索/预算/埋点已实现（`src/lib/knowledge/`，默认关闭）；二期增量索引、派生缓存与生产刷新链路见 §3.8
- 基线：`docs/kb-refactor-assessment.md`、`docs/kb-refactor-plan-a-design.md`
- 方案 A 状态：P0 地基已完成并冻结在分支 `feat/kb-p0-foundation`（commit `4c22be6`），**不合并、不继续 P1**；与本文冲突处见 §10
- 标注：**[事实]** 仓库可定位；**[推断]** 由代码/容量推导；**[建议]** 设计决策；**[待确认]** 需要用户拍板

---

## 0. 结论摘要

1. 现有知识资产各自为政：知识条目（`kimo_kb_entries`）、学习科目/知识点（`kimo_study_v1`）、SRS 卡片与复习日志（`kimo_study_cards_v1` / `kimo_srs_reviews_v1`）、Anki JSON（复用卡片结构）、Notion 页面（`notionId` + 备份同步）。它们有大量同构字段，却没有统一实体与关系。**[事实]**
2. 当前 AI 注入是「全量拼接」：把所有条目各截 600 字、总长 6000 字塞进 system prompt，无排序、无查询相关性；条目一多就只覆盖前几条。**[事实]**（`src/lib/kb.ts:364-386`、`src/components/AIChat.tsx:3501-3515`、`src/lib/skills/knowledgeSkill.ts:4-13`）
3. 建议引入单一 `KnowledgeEntity`（note / concept / card / collection / source）+ `KnowledgeEdge` + `ExternalRef`，把 KB、学习、卡片、Anki、Notion 映射为同一套实体与关系，复习状态作为卡片的字段而不是另一套数据。**[建议]**
4. 检索走「关键词索引为主、标签/双链扩展为辅、向量可选但默认不启用」：CJK bigram 倒排 + BM25-lite + 字段权重；索引以内存为准，可选写入独立派生缓存（`kimo_kn_index_v1`，容量/版本校验，可随时删除，不含正文），见 §3.8；向量在 5MB localStorage 约束下只对少量高价值条目启用。**[建议 + 已实现]**
5. 对 Agent 的暴露分两层：**显式上下文**（置顶/当前页/附件）必注入；**自动检索**按三档模式给不同预算；**工具**只在 deep 或用户明确「查找/整理」时使用，避免多一轮往返。**[建议]**
6. 学习区、Anki、Notion 从「各自的数据所有者」降级为「视图 + 适配器」，唯一写入口是 knowledge store；FSRS-5 调度器保持纯函数不变。**[建议]**
7. 迁移采用「只读适配 → 双写 → 读切换 → 停旧写 → 清理」五步，保留旧 key 与回滚导出；任何一步失败都可退回旧实现。**[建议]**
8. 与方案 A 的冲突集中在「把知识库条目当作唯一实体」和「KB 专属三栏 UI」；两处都应上移为知识层的一个 provider/view，不建议继续在 KB 模型上加字段。**[建议]**

---

## 1. 现状与问题

### 1.1 现状资产

| 资产 | 存储 | 结构 | 已有能力 | 缺口 |
|---|---|---|---|---|
| 知识条目 | `kimo_kb_entries`（`src/lib/kb.ts:210-285`） | `id/name/content/createdAt` + 本地树 `parentId/order` + Notion 字段 | 页树、双链、标签、搜索、快照、Notion 镜像 | 无类型、无来源、无版本、无复习状态、与学习数据无关 |
| 学习科目/知识点 | `kimo_study_v1`（`src/lib/study.ts:12-31`） | `StudySubject{ nodes: StudyNode[] }` 嵌套 | 科目、知识点、依赖、状态、Markdown 课件 | 知识点不参与全局检索；与 KB 笔记两份内容 |
| SRS 卡片 | `kimo_study_cards_v1`（`src/lib/srs.ts:23-49`） | 强绑定 `subjectId`/`nodeId` | FSRS-5 lite 调度、评分、统计、JSON 导入导出 | 卡片不是实体，无法被检索/引用；无 Notion/Anki 标识 |
| 复习日志 | `kimo_srs_reviews_v1`（`src/lib/srs.ts:51-68`） | 只追加，含评分前后状态 | 回溯/统计 | 无保留策略，长期膨胀 |
| Anki | 无独立存储；导入导出复用上面两张卡/日志表（`src/lib/srs.ts:324-375`） | JSON `{front,back,subjectId,nodeId}` | 常见 `front/back`、`question/answer` 兼容 | **没有 .apkg**、没有 deck/note 模型、调度状态不迁移 |
| Notion | `notionId/notionSyncedAt/...` 内嵌条目 + 备份同步 key | 页面/数据库/块 | 页面镜像、冲突兜底、备份分类同步 | 卡片/学习节点无 Notion 映射；同步逻辑与 KB 强耦合 |

### 1.2 当前检索与注入链路

- 每次发送消息时重新读取**全部**条目（`src/components/AIChat.tsx:3501-3515`），调用 `formatKbEntriesForContext`：按内容去重、每条截 600 字、总长 6000 字（`src/lib/kb.ts:364-386`）。
- 再经 `knowledgeSection` 以「权威来源」段落注入（`src/lib/skills/knowledgeSkill.ts:4-13`），上限 6000 字（`src/lib/skills/util.ts:12-16`）。
- 工具通道：`kb_search/kb_read/kb_save/kb_delete`（`src/lib/agent/plugins/kbPlugin.ts`），与学习/卡片/Anki 工具（`studyPlugin.ts`、`ankiPlugin.ts`）互不认识。
- 模式差异只体现在工具预算（fast 5 轮/8 次、auto 10/20、deep 16/36，`src/lib/agent/piRunner.ts:29-31`）与联网守卫（`src/lib/agent/plugins/index.ts:125,140-150`），**知识检索没有按模式分层**。

### 1.3 结构性问题

| # | 问题 | 证据 | 后果 |
|---|---|---|---|
| P1 | 同一知识多份存储 | KB 条目正文、学习节点 `content`、卡片 `front/back` 各自存 | 修改不同步、检索漏召回、配额翻倍 |
| P2 | 实体无类型/来源 | `KbEntryRecord` 无 `kind/source/rev`（`src/lib/kb.ts:185-208`） | 无法区分笔记/概念/卡片；AI 写入无法回溯 |
| P3 | 关系单一 | 只有 `parentId/order` + 正文 `[[ ]]`；知识点 `deps` 独立 | 卡片↔概念、笔记↔知识点无法表达，双链只覆盖 KB |
| P4 | 检索无排序 | 全量拼接 + 截断 | 相关性差，token 浪费在无关条目 |
| P5 | 注入无预算分层 | 6000 字固定 | fast 模式也可能吃满上下文；deep 无法按需扩召回 |
| P6 | 同步各自为政 | KB Notion 镜像（`kbStore.ts`）、备份同步（`backupSync.ts`）、Anki JSON | 三套冲突/队列/重试语义；用户看不到统一状态 |
| P7 | 容量无预算 | KB 快照全量×5（`kbStore.ts:44-45,905-915`）、日志只增不删 | localStorage 配额风险，无降级策略 |
| P8 | 工具重叠 | `study_practice` 生成卡、`anki_add_cards` 加卡、`kb_save` 存条目、`[KB-SAVE:]` 文本协议 | 模型选择困难，行为不可预测 |

---

## 2. 统一知识模型

### 2.1 设计原则

1. **一个实体表**：所有可被检索、引用、复习、同步的东西都是 `KnowledgeEntity`。
2. **关系显式化**：包含/双链/依赖/派生都用 `KnowledgeEdge`，不藏在各自字段里。
3. **状态与内容分离**：复习状态（`schedule`）是卡片实体的字段；复习日志独立只追加。
4. **外部系统是镜像，不是第二真相**：Notion/Anki 通过 `ExternalRef` 关联，冲突逐条处理。
5. **旧数据可原位适配**：保留原 id 作为 `localId`，迁移不重写正文。

### 2.2 实体

```ts
// 设计草案：src/lib/knowledge/types.ts
export type KnowledgeKind = "note" | "concept" | "card" | "collection" | "source";

export interface KnowledgeEntity {
  /** 全局稳定 id：kn:<kind>:<localId>，迁移时 localId 保留旧 id */
  id: string;
  schema: 1;
  kind: KnowledgeKind;
  title: string;
  /** Markdown 正文；card 用 fields.front/back，body 存渲染用拼接 */
  body: string;
  fields?: {
    front?: string;
    back?: string;
    /** Anki 笔记类型/模板名（导入时保留，导出时回写） */
    noteType?: string;
  };
  tags: string[];
  /** 所属集合：KB 父页 / 学习科目 / Anki deck；顶层为空 */
  collectionId?: string;
  order?: number;
  createdAt: number;
  /** 本地最后修改时间（冲突基线，必须有） */
  updatedAt: number;
  /** 本地单调修订号，用于并发检测 */
  rev: number;
  /** 正文/字段的规范化指纹（FNV-1a 即可，见方案 A decideMerge） */
  contentHash: string;
  source: KnowledgeProvenance;
  external: ExternalRef[];
  /** 仅 card：FSRS 状态（复用 srs.ts 字段，不改调度器） */
  schedule?: KnowledgeSchedule;
  status: "active" | "archived" | "deleted";
  meta?: Record<string, unknown>;
}

export interface KnowledgeProvenance {
  origin: "user" | "chat" | "ai" | "notion" | "anki" | "import";
  sessionId?: string;
  messageId?: string;
  tool?: string;
  url?: string;
  /** 生成/导入批次，便于整批回滚 */
  batchId?: string;
}
```

集合同样是实体，只是携带集合语义：

```ts
export interface KnowledgeCollectionMeta {
  collectionKind: "folder" | "subject" | "deck";
  goal?: string;
  /** 展示顺序；与实体 order 一致 */
  color?: string;
}
// collection 实体：kind="collection"，meta.collection = KnowledgeCollectionMeta
```

### 2.3 关系

```ts
export type KnowledgeEdgeType =
  | "contains"     // 集合/父页 → 子项（替代 parentId/order 的读取投影）
  | "wiki"         // 正文 [[链接]]
  | "requires"     // 学习依赖（替代 StudyNode.deps）
  | "derived-from" // 卡片 → 概念/笔记（替代 subjectId+nodeId 的语义）
  | "same-as";     // 人工确认的去重合并

export interface KnowledgeEdge {
  id: string;
  from: string;
  /** 未解析的 wiki 链接允许 to 为空，title 保留 */
  to?: string;
  type: KnowledgeEdgeType;
  /** wiki 的显示别名 / 未解析标题 */
  label?: string;
  weight?: number;
}
```

**[建议]** `contains` 与 `wiki` 由实体字段/正文**派生**，不单独持久化（避免双写）；`requires`/`same-as`/人工 `derived-from` 作为显式边持久化。

### 2.4 复习状态与日志

```ts
export interface KnowledgeSchedule {
  due: number;
  interval: number;
  ease: number;
  stability?: number;
  difficulty?: number;
  reps: number;
  lapses: number;
  state: "new" | "learning" | "review" | "relearning";
  lastReview?: number;
  /** 牌组 id：缺省 = collectionId */
  deckId?: string;
}

export interface KnowledgeReviewLog {
  id: string;
  entityId: string;
  at: number;
  grade: "again" | "hard" | "good" | "easy";
  prevDue: number;
  nextDue: number;
  prevInterval: number;
  nextInterval: number;
  prevEase: number;
  nextEase: number;
  prevStability?: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: KnowledgeSchedule["state"];
}
```

字段与现有 `StudyCard`/`ReviewLogEntry` 一一对应（`src/lib/srs.ts:23-68`），迁移时直接搬运；`fsrsLite`、`gradeCard`、`srsStats` 的算法不改，只改读写来源。

### 2.5 外部引用与同步状态

```ts
export interface ExternalRef {
  provider: "notion" | "anki";
  remoteId: string;
  remoteParentId?: string;
  remoteTitle?: string;
  /** 上次成功同步时间 */
  lastSyncedAt?: number;
  /** 上次看到的远端修改时间（Notion lastEdited / Anki mtime） */
  remoteEditedAt?: number;
  /** 上次同步时的内容指纹（冲突基线） */
  baseHash?: string;
  state: "linked" | "pending" | "conflict" | "detached" | "deleted";
}
```

- 一个实体可同时有 Notion 与 Anki 引用（例如 Anki 导入后镜像到 Notion）。
- 同步状态只描述**单条实体对单个 provider** 的关系；全局同步状态由聚合计算，不落盘。
- 冲突模型复用方案 A 的 `KbConflict` 思路，泛化为 `KnowledgeConflict`（kinds 增加 `card-fields`、`deck`）。

### 2.6 标签、双链、来源、版本

| 维度 | 表达 | 规则 |
|---|---|---|
| 标签 | 实体 `tags: string[]` 为规范值；正文 `#tag` 仅作展示/输入快捷 | 导入时合并去重；大小写：拉丁转小写，CJK 原样；长度 ≤ 32 |
| 双链 | 正文 `[[标题\|别名]]`，索引期解析为 `wiki` 边 | 未命中保留 `label`，状态 `dead`；标题变更后按 `label` 回填 |
| 来源 | `source.origin + sessionId/messageId/tool/url/batchId` | AI 写入必须带来源；导入带 `batchId`，支持整批撤销 |
| 版本 | 实体 `rev` + `contentHash`；日志只追加 | 写入前比对 `rev`（对齐 `srs.mutateCards`）；冲突用 `baseHash` 三方比较 |
| 同步状态 | `ExternalRef.state` | 状态机：`pending → linked → conflict → linked / detached / deleted` |

### 2.7 映射表

| 来源 | 目标实体 | 映射 | 丢失/注意 |
|---|---|---|---|
| KB 条目 | `note`（正文无 `#` 标题也可） | `name→title`、`content→body`、`id→localId`、`parentId→collectionId`、`order`、`notion*→ExternalRef(notion)` | `titleLocked` 进 `meta`；快照不再按条目全量 |
| KB 父页 | `collection`（folder） | `parentId` 形成树；顶层为空 | 与 Notion 父页 id 区分：本地树优先，Notion 仅镜像 |
| 学习科目 | `collection`（subject） | `name→title`、`goal→meta.collection.goal`、`nodes` 拆出 | 不再嵌套存储 |
| 学习知识点 | `concept` | `title/content→body`、`status→meta`、`deps→requires 边` | 与 KB 笔记可按 `same-as` 人工合并 |
| 学习卡片 | `card` | `front/back→fields`、`subjectId→collectionId`、`nodeId→derived-from`、`schedule` 原样 | `ease` 保留兼容；`source` 映射 provenance |
| 复习日志 | `KnowledgeReviewLog` | 字段一一对应；`cardId→entityId` | 只追加；保留策略见 §3.6 |
| Anki deck | `collection`（deck） | `deckId→localId`、名称→title | `.apkg` 未实现，见 §4.3 |
| Anki note | `card` | `front/back`、`tags`、`noteType` | 调度状态不随 JSON 导入；`.apkg` 另议 |
| Notion 页面 | `note` 或 `collection` | 页面→实体，子页面→`contains`；属性→`meta` | 数据库行若映射为 card，需显式开启（默认关） |

### 2.8 ID、去重与引用

- 迁移后 id：`kn:note:kb_<oldId>`、`kn:collection:study_<subjectId>`、`kn:concept:study_<subjectId>_<nodeId>`、`kn:card:<cardId>`、`kn:collection:anki_<deckId>`。
- 外部唯一键：`provider + remoteId` 唯一；同一 Notion 页面只能指向一个实体。
- 去重：**不自动合并**。索引给出候选（标题归一化相等或 `contentHash` 相同/相似），UI 显示「可能重复」，用户确认后建 `same-as` 边并合并展示。
- 引用格式：AI 输出与 UI 统一用 `[k:<entityId>]`；工具返回 `cite` 字段。

### 2.9 存储布局与容量预算

分片写入，避免每次改一张卡就重写全部数据：

| key | 内容 | 说明 |
|---|---|---|
| `kimo_kn_meta_v1` | `{schema, rev, migratedAt, counts}` | schema 版本与统计 |
| `kimo_kn_entities_note_v1` | note 实体数组 | KB 笔记 |
| `kimo_kn_entities_concept_v1` | concept 数组 | 学习知识点 |
| `kimo_kn_entities_card_v1` | card 数组（含 schedule） | 卡片 |
| `kimo_kn_entities_collection_v1` | collection 数组 | 科目/deck/文件夹 |
| `kimo_kn_edges_v1` | 显式边（requires/same-as/derived-from） | 派生边不入库 |
| `kimo_kn_reviews_v1` | 复习日志（环形/按时间裁剪） | 只追加 |
| `kimo_kn_index_meta_v1` | `{rev, builtAt, entityCount}` | 索引元数据（设计目标态） |
| `kimo_kn_index_v1` | `{v, docs:[id,hash,len], tokens}` | **已实现**的派生倒排缓存：不含正文，版本/哈希/容量任一不匹配即失效；≤1000 条且 ≤320k 字符才落盘，删除后自动重建 |
| 旧 key | `kimo_kb_*`、`kimo_study_*` | 迁移期只读 + 双写，清理前保留 |

**[建议] 容量预算（按 5MB / 约 2.5M 字符配额，UTF-16 计）**：总量 ≤ 2.3M 字符，其中实体 ≤ 1.6M、日志 ≤ 0.33M、边 ≤ 0.12M。推荐上限：约 500 条笔记/概念、1200 张卡、1500 条日志、1000 条显式边（见附录 C）。**[推断，需实测校准]**

降级顺序：停快照 → 裁日志 → 提示导出 → 拒写新条目（保留读/检索）。任何一步都写 `kimo_kn_meta_v1.degraded` 供 UI 提示。

---

## 3. 检索与注入

### 3.1 索引分层

| 层 | 内容 | 持久化 | 构建成本 | 用途 |
|---|---|---|---|---|
| L0 元数据 | `byId`、`collection→children`、`tag→ids`、`title→id` | 否 | O(n) | 跳转、过滤、双链解析 |
| L1 关键词倒排 | CJK bigram + 拉丁词 + 数字；posting 带字段掩码 | 派生缓存 `kimo_kn_index_v1`（可删；容量/版本校验，见 §3.8） | O(总字符)，增量 O(变化条目) | 主检索 |
| L2 向量（可选） | 384 维 int8 量化，仅高价值条目 | 是（独立 key） | 模型推理，需 worker | 语义重排 |
| L3 图扩展 | `wiki/requires/derived-from` 邻接 | 否 | O(边) | 一跳扩召回 |

**默认只启用 L0+L1+L3**；L2 需要模型与容量评估，默认关闭。

### 3.2 分词与评分

- 拉丁/数字：按 `/[a-z0-9_]+/i` 切词并小写；中文：连续 CJK 串取 **bigram**（`机器学习` → `机器`、`器学`、`学习`），同时保留整串用于短语加权。
- 字段权重：`title ×3`、`tags ×2`、`body ×1`；卡片用 `front ×3 / back ×1`。
- BM25-lite：`score = Σ_f w_f * IDF(t) * tf*(k1+1)/(tf + k1*(1-b+b*len/avgLen))`，`k1=1.2, b=0.75`。
- 过滤优先于评分：`kind`、`collectionId`、`tags`、`updatedAt` 区间。
- 排序：`score desc → updatedAt desc → id asc`（稳定，便于测试）。
- 片段：首个命中位置前后各 120 字符，超出加省略号；`snippet` 不超过 300 字符。
- **[建议]** 查询意图门控：命中「查/找/上次/关于/整理/引用」或显式 `@知识` 才自动检索；闲聊不检索，避免 token 抖动。

### 3.3 向量可行性与容量门槛

- 384 维 × 1 字节（int8）≈ 384B，经 base64 与元数据后约 0.5–1KB/条；800 条约 0.4–0.8MB，占配额 8%–16%。**[推断]**
- 但向量模型本身（Transformers.js/WASM）会带来数十 MB 资源与首次加载延迟，且离线包体积不可控；**v1 不引入**。**[建议]**
- 若必须语义能力，优先「云端 embedding + 本地只存向量」，仍受配额与隐私约束；或改用 IndexedDB（当前约束不允许，列为后续评估）。**[待确认]**
- 混合排序：`RRF = Σ 1/(60 + rank_i)`，仅在 L2 存在时启用；否则纯 L1。

### 3.4 查询接口

```ts
// 设计草案：src/lib/knowledge/retrieval.ts
export interface KnowledgeQuery {
  text: string;
  kinds?: KnowledgeKind[];
  tags?: string[];
  collectionId?: string;
  /** 显式指定的实体（置顶/当前页/附件），不参与评分直接入选 */
  explicitIds?: string[];
  /** 排除项：当前正在编辑的页面可排除，避免自我引用 */
  excludeIds?: string[];
  limit?: number;
}

export interface KnowledgeHit {
  id: string;
  kind: KnowledgeKind;
  title: string;
  snippet: string;
  score: number;
  /** 稳定引用标记：k:<id> */
  cite: string;
  updatedAt: number;
  /** 命中原因：title/tag/body/link/explicit */
  why: ("title" | "tag" | "body" | "link" | "explicit")[];
}

export interface KnowledgeSearchResult {
  hits: KnowledgeHit[];
  total: number;
  /** 索引版本，便于排查「为什么没搜到」 */
  indexRev: number;
  /** 是否因预算/容量降级 */
  degraded?: "no-index" | "body-scan" | "quota";
}
```

### 3.5 对 Agent 的暴露：注入 vs 工具

**显式上下文**（用户选中附件、当前打开页、置顶知识）→ 直接注入，不走向量、不截断到无意义长度（按模式给上限）。
**自动检索**（按 query 打分）→ 注入片段，不注入全文。
**工具**（`knowledge_search/read/related`）→ 只在 deep、或用户明确要求「找/整理/引用」、或注入预算不足时调用；工具多一轮往返，默认不用。

| 模式 | 自动检索 | 注入预算（字符） | 单条上限 | topK | 链接扩展 | 工具 |
|---|---|---:|---:|---:|---|---|
| fast | 否（仅显式） | 1200 | 400 | 2 | 0 | 禁检索，仅 `knowledge_read` 显式 id |
| auto | 意图命中或 top score ≥ 阈值 | 2400 | 500 | 4 | 0 | `search/read/related` |
| deep | 是 | 4800 | 700 | 8 | 1 跳 | 全部 + `upsert/card_create`（受权限） |

**卡片注入规则**：只注入 `front` 与概念链接，不注入 `back`，避免剧透；用户说「考我」时改为复习流程。

### 3.6 Token 与延迟优化

- 注入结构固定：`【知识片段】` + 每条 `- [k:id] 标题：snippet`，末尾 `---`；不重复标题与正文。
- 去重：与对话附件、上一轮已注入片段做 `contentHash` 去重；同一 `collection` 超过 2 条时只保留最高分。
- 预算打包：按分数降序装入，装不下即停，标记 `truncated`；不做「平均分配」。
- 索引常驻内存：首次检索时懒构建（未做 idle 预构建）；写入后由 store 变更信号驱动增量重建（内容哈希未变的条目复用分词结果）；`indexRev` 与 store rev 对齐。
- 目标（需实测）：1000 实体索引构建 ≤ 120ms；单次查询 ≤ 15ms；每次注入格式化 ≤ 2ms。**[推断目标]**
- 检索失败降级：索引未就绪 → 仅标题/标签匹配；仍失败 → 不注入并返回 `degraded:"no-index"`，不阻塞对话。

### 3.7 离线与容量边界

| 场景 | 行为 |
|---|---|
| 完全离线 | 检索、学习、复习、Anki JSON 导入导出全部可用；Notion 同步进入 `pending` 队列 |
| 配额 < 15% | 停快照、裁日志、提示导出；检索照常 |
| 配额耗尽 | 拒写新实体并给出「导出/清理」入口；保留读与复习（复习写日志失败则只更新内存并提示） |
| 索引内存超限 | 丢弃 body posting，只索引标题/标签；搜索时对候选集做正文扫描（≤30ms 预算） |
| 日志超限 | 按时间裁剪最旧 20%，保留每卡最近 20 条 |

### 3.8 已实现契约与刷新链路（二期）

> 本节对齐当前代码，是评审与验收口径；与上文设计目标不一致处以此为准。

**文件与职责**

| 文件 | 职责 |
|---|---|
| `src/lib/knowledge/view.ts` | 只读装配四类数据（KB / 学习节点 / 卡片 / 记忆），不写 key |
| `src/lib/knowledge/store.ts` | 内存快照 + 单调 `rev`；数据变更后自动刷新，`refreshKnowledgeStore()` 强制刷新并通知订阅者 |
| `src/lib/knowledge/invalidate.ts` | `markKnowledgeDataChanged()` 变更信号，独立模块，避免数据层与 store 循环依赖 |
| `src/lib/knowledge/index.ts` | 增量索引、派生缓存、BM25-lite 检索与 `stats` |
| `src/lib/knowledge/retrieval.ts` | 模式预算、显式置顶、裁剪与埋点，默认关闭 |

**索引与缓存**

- 内容哈希：`title + tags + text` 做 FNV-1a；哈希未变的条目直接复用上次 `DocRecord`，只对新增/修改条目分词。
- 缓存 key `kimo_kn_index_v1`，结构版本 `KNOWLEDGE_INDEX_CACHE_VERSION`（当前 3）；只存 `docs:[id,hash,len]` 与倒排表，不含正文，与用户数据 key 隔离，可随时删除。
- 失效条件：版本不符、JSON 损坏、条目 id/数量/哈希与当前快照不一致、缓存超限、`localStorage` 不可用；条目 > 1000 或序列化 > 320k 字符时不读不写。
- 内容未变化且缓存有效时跳过重写；配额写失败降级为纯内存，不影响检索。
- 关闭开关（`kimo_knowledge_contract_v1`）时不建索引、不读写缓存、不返回内容。

**生产刷新链路（本次补齐）**

1. 生产写入口调用 `markKnowledgeDataChanged()`：`kb.ts#writeKbEntries` / 旧数据迁移、`study.ts#saveSubjects`、`srs.ts#saveCards`、`context/memory.ts#save`、`backupSync.ts` 恢复/合并写回。
2. 下一次 `getKnowledgeSnapshot()` 发现 revision 变化 → 重新读取数据并递增 `rev`（无需整页刷新，也不改动任何 localStorage 用户数据）。
3. `getKnowledgeIndex()` 发现 `rev` 变化 → 基于上一版 core 增量重建，只重算变化条目，并按需重写派生缓存。
4. 设置页「统一知识」面板的「刷新」按钮改走 `refreshKnowledgeStore()`，与索引失效同一路径。

> 边界：直接 `localStorage.setItem` 绕过上述写入口时不会触发自动刷新，需显式调用 `refreshKnowledgeStore()`；这是有意保留的可预期语义（不在存储层做隐式全量比对）。

**检索返回值（已实现）**

- `KnowledgeSearchOptions`：`sourceIds / kinds / tags / collectionId / limit`。
- `KnowledgeHit`：`id / sourceId / kind / title / snippet / score / cite / updatedAt / why / matchedTokens`。
- `KnowledgeBundle`：`policyVersion / mode / enabled / reason / items / citations / chars / truncated / indexRev / latencyMs / stats`。
- `stats`：`queryTokens`、`hitReasons{explicit,title,tag,body}`、`truncation{matched,candidates,returned,droppedByLimit,droppedByBudget,trimmedItems,trimmedChars,budgetChars,usedChars,maxItemChars}`、`searchMs/latencyMs`、`index{rev,docs,tokens,source,reused,added,updated,removed,tokenizeMs,buildMs,cache{read,write,chars}}`。

**验收**

- `npm run lint / build / test` 全绿；`knowledgeRetrieval.test.ts` 覆盖增量复用、删除+新增、缓存命中/失效/容量/降级、显式 id 过滤、预算与埋点。
- 同会话内 `saveKbEntry / createSubject / addCards / ingestUserMemory` 后直接检索即可命中，`stats.index.added/updated/removed` 反映增量，无需刷新页面。

---

## 4. 功能设计

### 4.1 职责边界

| 层 | 负责 | 不负责 |
|---|---|---|
| Knowledge Layer（`src/lib/knowledge/`） | 实体/边/日志读写、索引、检索、冲突判定、容量与迁移 | UI、网络请求细节、模型调用 |
| 同步适配器（`src/lib/knowledge/providers/notion|anki`） | 字段映射、拉取/推送、ExternalRef 维护 | 决定合并策略（由 conflicts 纯函数决定） |
| 学习视图（`components/study/`） | 科目/知识点/卡片/复习交互、统计展示 | 自建存储、复制卡片数据 |
| 笔记视图（`components/kb/`，方案 A 目标态） | 页树/编辑/双链/标签 | 卡片调度、Anki 字段 |
| Agent 编排（`piRunner`/`AIChat`） | 按模式调用 `retrieveKnowledge` / 工具 | 了解实体存储格式 |

### 4.2 学习区流程（新模型）

1. 创建科目 → `collection(kind=subject)`；添加知识点 → `concept` + `contains` 边。
2. `study_teach` 生成课件 → 写 `concept.body`（带 source=ai, sessionId）。
3. `study_practice` 生成题 → `card` 实体 + `derived-from` 边指向 concept。
4. 复习 → `gradeCard` 更新 `schedule` + 追加 `KnowledgeReviewLog`；统计从日志聚合。
5. 知识点状态（todo/doing/done）放 `meta.status`，进度由 concept 状态计算，不再依赖嵌套结构。
6. 既有 UI 可保留，只是把 `loadSubjects/loadCards` 换成 knowledge 查询。

### 4.3 Anki 互通流程

现状：只有 JSON 导入导出，导出仅 `front/back/subjectId/nodeId`，不携带调度状态（`src/lib/srs.ts:324-375`）；**`.apkg` 无实现**。[事实]

新模型：

| 操作 | 映射 | 行为 |
|---|---|---|
| 导入 JSON | `[{front,back}]` → `card`；可选 `deck` 字段 → `collection(deck)` | 按 `frontKey` 去重；重复项进入「可能重复」而非直接覆盖 |
| 导入 `.apkg`（后续） | zip + sqlite 解析，note/card/deck/revlog | 需 worker + 解析库；调度状态可迁移；**本轮不做**，列为 K5 可选项 |
| 导出 JSON | `card` → `{front,back,tags,deck}` | 新增 tags/deck 字段（**现状导出不含**，只有 front/back/subjectId/nodeId）；不导出 FSRS 状态（Anki JSON 无标准字段） |
| 导出 `.apkg`（后续） | 同上 + 调度 | 与导入同一适配器；需版本兼容测试 |
| 同步状态 | `ExternalRef(provider=anki, remoteId=noteId?)` | 仅 `.apkg` 导入后有稳定 id；JSON 导入标记 `detached` |

### 4.4 Notion 同步流程

- 统一为「知识同步中心」，不再是 KB 专属：
  - collection（folder/subject）↔ Notion 页面（可映射到数据库或子页面）；
  - note/concept ↔ Notion 页面；
  - card ↔ Notion 数据库行（**默认关闭**，避免卡片爆炸与限流）；
  - 复习日志**不同步**（本地隐私 + 体积）。
- 拉取：按 `ExternalRef.remoteId` 批量获取 `lastEdited` 与正文；只对 `linked` 实体做三方比较。
- 合并：复用 `decideMerge`（方案 A P0），输入改为实体 + `ExternalRef`；双边变更 → `conflict`。
- 冲突入口：同步中心列表 + 单条对比（本地/远端/基线），逐条选择；与方案 A §9.4-9.5 相同。
- 队列：沿用 `kbStore` 的「防抖合并 + 串行 + latest-wins」，抽成 provider 无关队列；失败保留 `pending`。
- 备份同步（记忆/人格/设置/会话）保持不变，不与知识实体混用（`src/lib/backupSync.ts:1-30`）。

### 4.5 复用 / 废弃清单

| 现有实现 | 处置 | 说明 |
|---|---|---|
| `kbVault` 双链/标签/搜索纯函数 | **复用** | 改为接受 `KnowledgeEntity[]` 的适配层 |
| `buildKbTreeRows` / `reorderKbEntries` / `reparentKbEntry` | **复用** | 改为 collection/contains 投影 |
| `fsrsLite` / `gradeCard` / `normalizeCard` / `srsStats` | **复用** | 只换读写来源，算法与单测保留 |
| `notion.ts` 请求/解析 | **复用** | provider 适配器底层 |
| `kbStore` 同步队列思路 | **复用** | 抽成通用队列，KB 专属逻辑删除 |
| 方案 A P0 `entriesStore/index/conflicts` | **复用并泛化** | 命名从 kb 上移为 knowledge；`decideMerge` 保留 |
| `StudySubject.nodes` 嵌套结构 | **废弃（读兼容）** | 迁移后拆为 collection + concept |
| `StudyCard.subjectId/nodeId` 强绑定 | **降级为兼容字段** | 新关系走 `collectionId` + `derived-from` 边 |
| `kimo_study_v1` / `kimo_study_cards_v1` / `kimo_srs_reviews_v1` | **迁移后停写** | 旧 key 保留只读，回滚用 |
| `[KB-SAVE/EDIT/DELETE]` 文本协议 | **废弃** | 统一走 `knowledge_upsert` 工具 |
| `study_practice` 与 `anki_add_cards` 重叠 | **合并** | 生成与写入拆成两个工具：`knowledge_card_generate`、`knowledge_card_create` |
| `kb_save` 写产物副本 | **废弃双份** | artifacts 只存引用或归档快照 |
| KB Notion 字段（`notionParentId/Name`） | **迁移为 ExternalRef** | 本地树用 collection，不再双语义 |
| `formatKbEntriesForContext` 全量拼接 | **废弃** | 由 `retrieveKnowledge + formatBundle` 替代 |

### 4.6 关键用户流程

1. **聊天中记一条** → AI 调 `knowledge_upsert(kind=note)` → 实体入库（source=chat）→ 索引增量 → 工具卡「已保存 [k:id]」→ 可在笔记视图打开。
2. **学习一个知识点** → 生成课件写 concept.body → 生成 5 张卡（derived-from）→ 复习页按 FSRS 排队。
3. **导入 Anki** → 选择 JSON → 预览映射（deck/卡片数/重复）→ 确认 → 批量写入（batchId）→ 失败可整批撤销。
4. **连接 Notion** → 选择根页面/数据库 → 首次拉取生成映射与冲突列表 → 逐条处理 → 之后增量同步。
5. **向 AI 提问** → 按模式检索 → 注入片段（带 `[k:id]`）→ 回答中引用 → 点击引用跳到实体。

---

## 5. 与三档模式的接口（只设计接口）

```ts
// 设计草案：src/lib/knowledge/policy.ts
export type AgentMode = "fast" | "auto" | "deep"; // 与 ToolContext.mode 一致

export interface KnowledgePolicy {
  /** 总开关：对应现有「AI 读取知识库」设置 */
  enabled: boolean;
  autoSearch: boolean;
  /** 显式上下文仍然注入（置顶/附件/当前页） */
  alwaysInjectExplicit: boolean;
  maxChars: number;
  maxItemChars: number;
  topK: number;
  /** 0 = 不扩展；1 = 一跳 */
  linkHops: 0 | 1;
  tools: {
    search: boolean;
    read: boolean;
    related: boolean;
    write: boolean;
  };
  /** 低于该分数不注入（0 = 不过滤） */
  minScore: number;
}

export const KNOWLEDGE_POLICY: Record<AgentMode, KnowledgePolicy> = {
  fast: { enabled: true, autoSearch: false, alwaysInjectExplicit: true, maxChars: 1200, maxItemChars: 400, topK: 2, linkHops: 0, minScore: 0, tools: { search: false, read: true, related: false, write: false } },
  auto: { enabled: true, autoSearch: true, alwaysInjectExplicit: true, maxChars: 2400, maxItemChars: 500, topK: 4, linkHops: 0, minScore: 0.35, tools: { search: true, read: true, related: true, write: true } },
  deep: { enabled: true, autoSearch: true, alwaysInjectExplicit: true, maxChars: 4800, maxItemChars: 700, topK: 8, linkHops: 1, minScore: 0.2, tools: { search: true, read: true, related: true, write: true } },
};

export interface KnowledgeBundle {
  policyVersion: "kn-policy-1";
  mode: AgentMode;
  enabled: boolean;
  reason: "off" | "explicit" | "auto" | "none";
  items: KnowledgeHit[];
  citations: { id: string; title: string; kind: KnowledgeKind }[];
  chars: number;
  truncated: boolean;
  indexRev: number;
  latencyMs: number;
}

/** 纯函数：读内存索引 + 实体，不发起网络、不写库 */
export function retrieveKnowledge(input: {
  mode: AgentMode;
  query: string;
  explicitIds?: string[];
  excludeIds?: string[];
  filters?: { kinds?: KnowledgeKind[]; tags?: string[]; collectionId?: string };
  now?: number;
}): KnowledgeBundle;

/** 把 bundle 格式化为 system 段（复用 skills 的 clamp） */
export function formatKnowledgeBundle(bundle: KnowledgeBundle): string;

/** 编排侧据此决定注入哪些工具（本轮不接线） */
export function knowledgeToolNames(mode: AgentMode): string[];
```

要点：

- `minScore` 的 0.35/0.2 是初始值，K2 需用固定查询集校准；不要把它当成最终阈值。
- `enabled=false`（用户关闭 AI 读取）时，`retrieveKnowledge` 返回 `{enabled:false, reason:"off"}`，显式附件仍可通过 `explicitIds` 注入（与现有 `kimo_kb_ai_read_all` 行为对齐）。
- 返回值不包含全文；全文只通过 `knowledge_read` 获取，避免一次注入整篇。
- 模式差异不改变**排序算法**，只改变预算、扩展跳数与工具可见性，保证三档结果一致可解释。
- `latencyMs` 由调用方填或内部测量；接口不承诺耗时。
- 不实现 `piRunner` 的调用、不实现 system prompt 拼装、不改 AIChat。

---

## 6. 迁移路径

### 6.1 原则

1. 旧 key 不删、不改格式，直到新链路稳定一个版本。
2. 迁移是**纯函数 + 可 dry-run**：输入旧数据，输出实体/边/日志与差异报告。
3. 保留旧 id（作为 localId），外部引用原样搬运，避免 Notion 重连。
4. 任何阶段可回滚：导出新库 → 旧代码仍可读旧 key。

### 6.2 步骤

| 阶段 | 写 | 读 | 验收 |
|---|---|---|---|
| M0 适配 | 不写 | 旧 | 只读适配器把四类数据转成实体；输出 counts/hash/未映射字段报告；单测覆盖字段映射 |
| M1 双写 | 新 + 旧（同一操作写两处） | 旧 | 新库与旧库逐条比对一致（hash）；旧 UI 行为不变 |
| M2 读切换 | 新 + 旧 | 新（失败回退旧） | 关闭「回退」开关后跑全量手工矩阵；索引结果与旧搜索一致或更优 |
| M3 停旧写 | 新 | 新 | 旧 key 只读；保留 30 天导出 |
| M4 清理 | 新 | 新 | 删除适配器与旧 key（需用户确认）；文档更新 |

### 6.3 字段映射细则

| 旧字段 | 新字段 | 处理 |
|---|---|---|
| `KbEntryRecord.notionSyncedAt` | `ExternalRef.lastSyncedAt` | 同时写 `updatedAt = max(createdAt, notionSyncedAt)` 作为初始值 |
| `notionRemoteEditedAt` / `notionSyncedHash`（P0 新增） | `ExternalRef.remoteEditedAt/baseHash` | 缺省时置空，首次同步走保守判定 |
| `titleLocked` | `meta.titleLocked` | 保留行为：锁定后不自动改标题 |
| `parentId/order` | `collectionId/order` | `parentId` 指向 note 时，提升为 collection（folder）或保持 note 并建 `contains` 边；需一次性决策（见 §11） |
| `StudyNode.deps` | `requires` 边 | 直接映射；缺失节点保留 `label` |
| `StudyCard.subjectId` | `collectionId` | 同时保留旧字段一版，便于回滚 |
| `StudyCard.nodeId` | `derived-from` 边 | 节点不存在则边 `to` 为空并标记 |
| `CardSource` | `source` | `type` 映射 origin；`sessionId` 保留 |
| `deckId` | `collectionId`（deck） | 若 deck 不存在则创建 collection |
| `ReviewLogEntry.cardId` | `entityId` | `kn:card:<cardId>` |

### 6.4 校验与回滚

- 校验：实体计数（KB 条目 + 知识点 + 卡片）、正文总字符数、每类 `contentHash` 聚合、抽样 20 条人工对照。
- 回滚：
  1. 新库导出 `knowledge-export-<timestamp>.json`；
  2. 旧 key 始终保留，切换读开关即可回退；
  3. 提供「从新库重建旧 key」的纯函数（反向映射），在 M2 前完成并测试；
  4. 迁移批次带 `batchId`，可按批撤销。
- 幂等：以 `source.localId` + `contentHash` 判重，重复导入不产生新实体。

---

## 7. 分阶段计划

> 进度：K0/K1/K2 的只读适配、内存索引与检索/埋点已落地（见 §3.8）；K3 起未开始。

| 阶段 | 目标 | 交付物 | 依赖 | 验收 |
|---|---|---|---|---|
| K0 模型与适配 | 类型、纯函数映射、dry-run 报告，不写库 | `src/lib/knowledge/types.ts`、`adapters/kb.ts|study.ts|cards.ts`、`migrate.ts`、报告脚本 | — | `npm run lint/build/test`；新增映射单测；报告计数与源一致 |
| K1 存储与索引 | 分片 store、修订号、内存索引、容量守卫 | `knowledgeStore.ts`、`index.ts`、`capacity.ts` | K0 | 单测：并发、分片写、索引结果、配额降级；1000 实体构建/查询基准 |
| K2 检索与模式接口 | `retrieveKnowledge/formatBundle/policy` + 工具 schema 草案 | `retrieval.ts`、`policy.ts`、`tools.ts`（仅 schema） | K1 | 三档策略单测；token 预算断言；不做 piRunner 接线 |
| K3 双写与切换 | 双写、读切换、回滚函数 | `dualWrite.ts`、`rollback.ts`、内部迁移开关 | K1、K2 | 双库 hash 一致；开关切换回归；回滚演练通过 |
| K4 学习区/Anki 接入 | 学习 UI 读新库；Anki JSON 导入导出适配 | `components/study/*` 改造、`providers/anki.ts` | K3 | 复习/统计/导入导出回归；卡片关系正确 |
| K5 Notion 统一同步 | ExternalRef、通用队列、冲突中心 | `providers/notion.ts`、`syncCenter`、冲突 UI | K3 | 双向合并矩阵；冲突逐条处理；限流重试 |
| K6 清理与统一 | 删旧 key/适配器/重复工具，文档更新 | 清理 PR | K4、K5 | 全量测试 + 手工矩阵 + 体积预算 |

依赖图：`K0 → K1 → K2 → K3 → {K4, K5} → K6`；K4/K5 可并行；K2 的接口评审必须先于 K3 的读切换。

---

## 8. 风险清单

| # | 风险 | 影响 | 可能性 | 缓解 | 检测 |
|---|---|---|---|---|---|
| R1 | 迁移丢字段/正文 | 高 | 中 | dry-run + 计数/hash + 抽样；旧 key 保留 | 迁移报告差异 > 0 即失败 |
| R2 | 双写分叉 | 高 | 中 | 同一 mutator 产生两份；定期比对；回退开关 | `kimo_kn_meta_v1` 与旧库 hash 对比 |
| R3 | localStorage 配额耗尽 | 高 | 中高 | 容量预算、分片、日志裁剪、导出提示 | 写入异常 + 配额探测 |
| R4 | 索引内存/CPU 超标（移动端） | 中 | 中 | bigram posting 上限、标题/标签降级、idle 构建 | 构建耗时埋点、内存预算 |
| R5 | CJK 分词召回差 | 中 | 中 | bigram + 短语加权 + 标签/双链扩展；测试集回归 | 固定查询集命中率 |
| R6 | 向量方案不可行 | 中 | 高 | 默认不做；只留接口与容量门槛 | 体积/首载评估 |
| R7 | 注入 token 反弹 | 中 | 中 | 按模式预算、片段、去重、意图门控 | 每次注入字符数与命中数埋点 |
| R8 | Notion 限流/冲突放大 | 中 | 中 | 串行队列 + 退避 + 只对 linked 比较 + 逐条处理 | 同步日志失败率 |
| R9 | Anki 字段/调度丢失 | 中 | 高（.apkg 未实现） | 明确 JSON 不含调度；.apkg 单独立项 | 导入前后计数/字段对照 |
| R10 | 卡片剧透（注入 back） | 低 | 中 | 注入只给 front；复习走复习流程 | 注入内容快照测试 |
| R11 | 过度抽象导致学习曲线 | 中 | 中 | 先适配器后统一；保留旧模块一版；文档与类型即契约 | 代码评审 |
| R12 | 三档行为不一致 | 中 | 中 | 排序算法唯一，仅预算/工具不同 | 同一 query 三档对比测试 |
| R13 | 方案 A 与统一模型返工 | 中 | 高 | 冻结 P1；P0 仅作适配原型 | 评审门禁 |

---

## 9. 与方案 A 的冲突与处置

| 方案 A 位置 | 冲突 | 处置 |
|---|---|---|
| P0 `kbEntriesStore` / `kb/types.ts` | 把 `KbEntryRecord` 当唯一实体，缺 kind/source/rev/schedule | 保留为实现参考；K1 上移为 `knowledgeStore`，KB 作为 note provider；**不再扩字段** |
| P0 `kb/index.ts` | 只索引 KB | 复用思路，索引改为实体级；KB 适配器只提供 note 数据 |
| P0 `conflicts.decideMerge` | 输入是 KB 条目 + Notion | 保留算法；K5 泛化为实体 + `ExternalRef`，增加 `card-fields` |
| P1 AgentPanel 拆分 / `KbWorkspace` | 以 KB 为中心的 IA | 暂缓；改为「知识工作台」时把学习/卡片作为同一导航下的集合视图 |
| P2 三栏布局 | 240/编辑/洞察 | 布局可复用，但右栏需容纳「关系/复习/同步」而不只是 KB 链接 |
| P3 Notion 同步面板 | KB 专属 | 升级为 provider 无关的同步中心（KB + 学习 + 卡片映射） |
| P4 防抖/快照/artifacts 去重 | 快照按 KB 全量 | 改为按实体分片；artifacts 的 `kb` 类型改为引用实体 id |
| P5 风格映射 | 无冲突 | 可直接沿用；统一工作台时覆盖学习卡片样式 |
| 方案 A 已交付物 | 分支 `feat/kb-p0-foundation` | 冻结、不合并；作为 K0/K1 的适配器原型与测试参考 |

---

## 10. 待确认问题

1. **卡片是否作为一等实体**：本文建议是（`kind:"card"` + `schedule`）。若坚持独立表，关系与检索接口需改写。**[待确认]**
2. **向量检索是否允许引入模型资源**：默认不做；若允许，需接受包体/首载与离线成本。**[待确认]**
3. **Anki `.apkg` 优先级**：当前无实现；是否在 K4/K5 前单独立项。**[待确认]**
4. **Notion 卡片同步**：默认关闭（只同步 note/concept/collection）；是否允许 card 落 Notion 数据库。**[待确认]**
5. **复习日志保留**：建议每卡最近 20 条 + 总量上限；是否接受裁剪。**[待确认]**
6. **artifacts 是否并入知识实体**：当前产物与 KB 双份；并入后检索可覆盖 AI 产出，但需迁移 `kimo_ai_artifacts_1`。**[待确认]**
7. **KB 父页语义**：`parentId` 既指父页又指文件夹；迁移时统一提升为 collection 还是保留 note 父子。**[待确认]**

---

## 附录 A：现状证据索引

| 主题 | 位置 |
|---|---|
| KB 条目模型与存储 | `src/lib/kb.ts:185-285` |
| KB 上下文全量拼接 | `src/lib/kb.ts:364-386`；`src/components/AIChat.tsx:3501-3515` |
| 知识段注入上限 | `src/lib/skills/knowledgeSkill.ts:4-13`；`src/lib/skills/util.ts:12-16` |
| 学习科目/知识点嵌套 | `src/lib/study.ts:12-31` |
| 卡片/日志/FSRS | `src/lib/srs.ts:23-68,399-556` |
| 卡片导入导出（无调度） | `src/lib/srs.ts:324-375` |
| KB 快照与同步模式 | `src/lib/kbStore.ts:41-46,209-297,817-865` |
| Notion 备份同步 | `src/lib/backupSync.ts:1-30` |
| 模式预算 | `src/lib/agent/piRunner.ts:29-31,153` |
| 工具上下文与模式 | `src/lib/agent/plugins/types.ts:20-31` |
| 联网守卫 | `src/lib/agent/plugins/index.ts:125,140-150` |
| 知识/学习/Anki 工具 | `src/lib/agent/plugins/{kbPlugin,studyPlugin,ankiPlugin}.ts` |
| 方案 A 设计 | `docs/kb-refactor-plan-a-design.md` |

## 附录 B：实体示例

```json
{
  "id": "kn:card:c_9f2a",
  "schema": 1,
  "kind": "card",
  "title": "FSRS 的 stability 含义",
  "body": "问题：stability 表示什么？\n\n答案：记忆稳定度，单位天。",
  "fields": {
    "front": "FSRS 的 stability 表示什么？",
    "back": "记忆稳定度，单位天；越大遗忘越慢。"
  },
  "tags": ["fsrs", "间隔重复"],
  "collectionId": "kn:collection:study_sub_linear",
  "createdAt": 1766000000000,
  "updatedAt": 1766000000000,
  "rev": 3,
  "contentHash": "8a1f0c3d",
  "source": { "origin": "ai", "sessionId": "s_1", "messageId": "m_42", "tool": "study_practice" },
  "external": [
    { "provider": "anki", "remoteId": "1740000000000", "state": "linked", "lastSyncedAt": 1766000000000 }
  ],
  "schedule": {
    "due": 1766086400000,
    "interval": 1,
    "ease": 2.3,
    "stability": 1.2,
    "difficulty": 4.8,
    "reps": 1,
    "lapses": 0,
    "state": "review",
    "lastReview": 1766000000000
  },
  "status": "active"
}
```

## 附录 C：容量计算

| 项 | 单条估算 | 上限 | 占用（字符） |
|---|---|---|---:|
| note/concept（2KB 正文） | 2,000 | 500 条 | 1,000,000 |
| card（front/back 300 字 + 调度） | 450 | 1,200 张 | 540,000 |
| review log | 220 | 1,500 条 | 330,000 |
| edge | 120 | 1,000 条 | 120,000 |
| collection | 200 | 100 个 | 20,000 |
| 合计 | — | — | ≈ 2.01M 字符 ≈ 4.0MB 配额 |

> 若放宽到 700 条笔记 / 2,000 张卡 / 2,000 条日志，合计约 3.0M 字符 ≈ 6MB 配额，超过常见 5MB 上限，不可取。以上为设计预算，最终需在 K1 用真实数据校准。**[推断]**

## 附录 D：工具 schema 草案（只定义，不实现）

```ts
// knowledge_search
{ query: string; kinds?: KnowledgeKind[]; tags?: string[]; collectionId?: string; limit?: number; cursor?: string }
// → { hits: KnowledgeHit[]; total: number; nextCursor?: string; indexRev: number }

// knowledge_read
{ id: string; section?: "body" | "fields" | "links" }
// → { id: string; title: string; body: string; truncated: boolean; chars: number }

// knowledge_related
{ id: string; rel?: "wiki" | "backlink" | "requires" | "derived-from"; limit?: number }
// → { items: { id: string; title: string; kind: KnowledgeKind; rel: string }[] }

// knowledge_upsert（受权限控制；source 由编排注入）
{ kind: "note" | "concept"; title: string; body: string; tags?: string[]; collectionId?: string }

// knowledge_card_create
{ conceptId?: string; cards: { front: string; back: string }[]; deckId?: string }
// → { created: number; duplicates: number; ids: string[] }
```
