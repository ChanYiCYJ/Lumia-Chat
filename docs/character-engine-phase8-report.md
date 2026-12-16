# Lumia Character Engine Phase 8：迁移验证、回归与性能报告

> 基线：`lumia-chat` main `02bbd43`（Merge PR #37 Character Studio）。
> 分支：`docs/character-engine-phase8`。
> 范围：旧数据迁移验证、全量回归、角色切换压力、移动端/桌面性能基线。**不改 UI、不改 Live2D 舞台渲染、不改 vendored `public/lib/live2d*.min.js`、不改 `worker.js` / `wrangler.jsonc`。**
> 本轮代码改动只有新增测试 `src/lib/__tests__/characterPhase8.test.ts`（8 个用例）与本文件；业务代码零改动。

---

## 0. 结论摘要

| 验证项 | 结果 |
| --- | --- |
| 旧 key 是否被改写/删除 | **否**。迁移只写 4 个新 key，5 类旧 key 逐字节保留（测试 + 浏览器实测） |
| 幂等 | **是**。`force` 重跑得到与首次完全相同的 collection/state（deep equal），无重复角色/模型 |
| 可回滚 | **是**。删除 4 个新 key 即回到迁移前；旧版页面立即可用，再次迁移得到相同 characterId |
| 失败是否丢数据 | **否**。旧数据损坏、配额满、部分写入失败均返回结构化状态，旧 key 不动 |
| 全量回归 | 自动化 89 文件 / 1282 用例全部通过；聊天、知识库、学习/Anki、Live2D 切换数据未被触碰 |
| 切换压力 | 同会话 20 次并发：1 次提交 + 19 次 `SUPERSEDED`；4 会话 × 5 次交错：每会话 1 提交，存储条目数不增长 |
| 性能 | 首屏、切换耗时、胶囊/舞台帧率见 §7（headless + SwiftShader 口径，绝对值不代表真机） |

---

## 1. 迁移方案

### 1.1 触发时机

| 入口 | 位置 | 行为 |
| --- | --- | --- |
| 应用启动 | `src/main.tsx:38-45` → `ensureCharacterStore()` | 只有「存在旧 Live2D 痕迹且没有迁移记录/角色集合」才写入；异常被吞掉，不阻塞启动，也不影响旧版行为 |
| 打开角色画廊 | `CharacterGallery.tsx:318` → `ensureCharacterGalleryStore()` | 懒初始化：把官方名册与自定义模型补进 CharacterStore（Phase 5 画廊/详情切换依赖）；已有记录只补缺失模型，不覆盖 Studio 修改 |
| 手动重跑 | `migrateCharacterStore({ force: true })` | 忽略迁移记录重跑；旧数据不受影响 |

### 1.2 旧 key → 新 key 边界

| 旧 key（只读，不删不改） | 新 key（迁移写入） |
| --- | --- |
| `kimo_live2d_model` | `kimo_characters_v1`（角色集合） |
| `kimo_live2d_custom_models` | `kimo_character_state_v1`（当前角色/模型/偏好） |
| `kimo_live2d_lore_<model>` | `kimo_character_migration_v1`（幂等标记 + 迁移清单） |
| `kimo_live2d_persona_mode` | `kimo_character_migration_backup_v1`（旧数据原文备份） |
| `kimo_live2d_lore_to_kb` | — |

> `kimo_live2d_lore_to_kb` 以档案前缀开头但不是档案，`readLegacySnapshot` 显式排除，避免被当成第 N 份角色档案。

### 1.3 映射规则

| 旧形态 | 新模型 | 说明 |
| --- | --- | --- |
| `kimo_live2d_lore_001_casual`（bestdori 编号命中官方名册） | `official-001` | 档案归并到角色身份；一个人物多个模型时按 `official-NNN` 合并 |
| 自定义 bestdori 模型（编号不在名册） | `custom-NNN` | 一角色一模型，来源 `bestdori` |
| 第三方模型 URL | `imported-<slug>-<hash7>` | 来源 `third-party`；`.model3.json` 推断 cubism3，其余 cubism2 |
| 裸模型名（旧版允许手输） | 无 Live2D 模型的角色 | 不伪造模型来源，`appearance.models` 为空，保留 `legacyModelNames` |
| 档案文本 `world/personality/tone/background/likes` | `persona.*` | 原样搬运，不生成新内容 |
| `notes` | `knowledge.entries[0]`（“资料笔记”） | 只在有内容时写入 |
| `searched: true` | `knowledge.verified: true` | — |
| `relations` 自由文本 | `relationships.note` | 不伪造 `targetCharacterId` / 结构化关系 |
| `kimo_live2d_model` | `state.activeCharacterId` + `activeModelId` | `auto` → `mode: "auto"` 且不指定激活角色 |
| `kimo_live2d_persona_mode` / `kimo_live2d_lore_to_kb` | `state.personaMode` / `state.loreToKb` | 全局偏好只写一次，不重复进每个角色 |

### 1.4 幂等与备份

- 幂等：`loadMigrationRecord()` 存在即跳过（`skipped/ already-migrated`）；已有角色集合但无记录时跳过（`store-exists`，避免覆盖用户数据）。
- 稳定 id：官方按编号、自定义按编号或名字 slug、URL 按 FNV-1a 短哈希；同一份旧数据重复迁移 id 完全一致。
- 备份：迁移前把旧 key 原始字符串写入 `kimo_character_migration_backup_v1`，便于人工比对；备份写失败不影响迁移结果。

---

## 2. 迁移前后对照

### 2.1 单元级对照（`characterPhase8.test.ts` 第一组用例）

夹具：`kimo_live2d_lore_001_casual`（完整档案）、`kimo_live2d_custom_models = [026_casual, https://cdn.example.com/yuki/yuki.model3.json]`、`kimo_live2d_model = 026_casual`、`kimo_live2d_persona_mode = prompt`、`kimo_live2d_lore_to_kb = 1`。

| 迁移前 | 迁移后 | 断言 |
| --- | --- | --- |
| `kimo_live2d_lore_001_casual` | `official-001`：name 户山 香澄、series Poppin'Party、tone 明快、`knowledge.verified=true`、`knowledge.entries[0].content=喜欢在屋顶练习`、`relationships.note` 含“青梅竹马”、`metadata.migratedFrom=[旧 key]` | 逐字段断言 |
| `custom_models[0] = 026_casual` | `custom-026`：name 自定义角色、`appearance.defaultModelId=026_casual`、`source={type:bestdori}`、`origin.provider=bestdori` | 逐字段断言 |
| `custom_models[1] = yuki.model3.json` | `imported-yuki-<hash>`：`format=cubism3`、`origin={provider:third-party,url}` | 逐字段断言 |
| `kimo_live2d_model = 026_casual` | `state = {activeCharacterId: custom-026, activeModelId: 026_casual, mode: manual}` | 整体 matchObject |
| `persona_mode = prompt` / `lore_to_kb = 1` | `state.personaMode = prompt` / `state.loreToKb = true` | 逐字段断言 |
| 旧 key 原文 | 迁移后逐字节相等 | `legacyRaw()` 前后 deep equal |
| 聊天/知识库/学习/Anki sentinel key | 迁移后逐字节相等 | `sentinelRaw()` 前后 deep equal |
| — | 迁移记录：`source=legacy-live2d`、`characterCount`、`modelCount`、`legacyKeys` 覆盖全部旧 key | 字段断言 |
| — | 备份：`backup.lore[旧 key]` 等于旧档案原文 | 字段断言 |

### 2.2 真实浏览器对照（1440×900，`perf` 静态服务 + Chrome）

| 指标 | 迁移前（无旧数据） | 迁移后（种入 2 份档案 + 1 个自定义模型 + 选中 001_casual） |
| --- | --- | --- |
| `kimo_characters_v1` | 不存在 | 26 个角色（25 官方 + `custom-026`），26 个模型 |
| 迁移记录 | 无 | `characterCount=26`、`modelCount=26`、`legacyKeys=6` |
| 当前角色 | 无 | `official-001` / `001_casual` |
| 旧档案原文长度（字符数） | 0 | 228（与种入值一致） |
| 聊天/知识库/学习/Anki 原文长度 | 0 | 93 / 31 / 12 / 29（与种入值一致） |
| 首屏可交互 | 147.8 ms | 127.1 ms（本次采样更快，见 §7） |

> 浏览器实测同时确认：迁移在首屏渲染前完成，且没有产生额外长任务（0 个）。

---

## 3. 回滚步骤

迁移是**只增不改**：旧 key 从未被写入或删除，因此回滚不需要数据修复。

### 3.1 标准步骤

1. 打开 DevTools Console，执行（等价于 `rollbackCharacterMigration()`）：

```js
["kimo_characters_v1", "kimo_character_state_v1", "kimo_character_migration_v1", "kimo_character_migration_backup_v1"]
  .forEach((key) => localStorage.removeItem(key));
```

2. 刷新页面。
3. 校验：上面 4 个 key 均为 `null`；`kimo_live2d_lore_*`、`kimo_live2d_model`、`kimo_live2d_custom_models` 仍在且内容未变，旧版角色选择/资料功能恢复原状。

### 3.2 注意事项

- `rollbackCharacterMigration()` 返回是否至少删除了一个 key；没有新 key 时返回 `false`，不做任何写入。
- Phase 3/4 的会话运行态（`kimo_character_runtime_v1`、`kimo_character_session_v1`）不属于迁移 key，旧版不读取它们；若希望彻底清空 Character Engine，可一并删除。
- 回滚后再次打开角色画廊会重新执行懒初始化（`ensureCharacterGalleryStore`），角色 id 与回滚前一致（测试已覆盖）。
- 回滚不会删除旧数据，也不会改写聊天/知识库/学习/Anki。

---

## 4. 失败路径与数据保护

| 场景 | 返回值 | 新 key 状态 | 旧数据 | 覆盖用例 |
| --- | --- | --- | --- | --- |
| 旧档案 JSON 损坏 | 快照降级为空 → `no-source` | 不写入 | 保留 | `旧数据损坏…不写新 key` |
| `kimo_live2d_custom_models` 不是数组 | 忽略该项 | 不写入/正常迁移 | 保留 | 同上 + `readLegacySnapshot` 既有用例 |
| 没有任何旧痕迹（新用户） | `no-source` | 不写入 | — | 既有 `ensureCharacterStore` 用例 |
| 迁移记录已存在 | `skipped / already-migrated` | 不变 | 保留 | 既有幂等用例 |
| 已有角色集合但无记录 | `skipped / store-exists` | 不变（避免覆盖用户数据） | 保留 | 既有用例 |
| 全部写入失败（配额满/隐私模式） | `write-failed` | 未写入 | 保留 | 既有用例 |
| 部分写入失败（集合已写、state 写失败） | `write-failed` | 集合残留、无迁移记录 | 保留；可 `rollback` 清理后重试成功 | 本轮新增用例 |
| 迁移过程中刷新/关闭标签页 | 下次启动重新判定 | 同上 | 保留 | 部分写入用例的等价路径 |

关键保证：**任何失败分支都不会删除或改写任何旧 key**，因此「迁移失败」最坏结果是新功能不可用，而不是数据丢失。

---

## 5. 全量回归

### 5.1 自动化用例

命令：`npm test`（`NODE_OPTIONS=--no-experimental-webstorage vitest run`）。

**结果：89 个测试文件 / 1282 个用例全部通过**（main `02bbd43` 为 88 / 1274；本轮 +1 文件 / +8 用例）。

| 回归面 | 用例数 | 覆盖文件 | 本轮是否改动 |
| --- | ---: | --- | --- |
| 聊天 | 108 | `chatError`(9)、`chatSettings`(60)、`aichat-hooks`(3)、`crossSession`(3)、`messageCards`(3)、`contextMessages`(5)、`contextInteraction`(9)、`promptPresets`(4)、`persona`(12) | 未改动 |
| 知识库 | 193 | `kb`(37)、`kbStore`(34)、`kbVault`(5)、`knowledgeContract`(18)、`knowledgeRetrieval`(34)、`notion`(60)、`syncQueue`(5) | 未改动 |
| 学习库 | 42 | `study`(10)、`studyChat`(6)、`srs`(14)、`learningSession`(12) | 未改动 |
| Anki | 9 | `anki`(5)、`ankiLearningTools`(4) | 未改动 |
| Live2D | 141 | `live2d`(103)、`live2dLore`(20)、`live2dVram`(6)、`live2dMetrics`(8)、`live2dCharacterSwitch`(4) | 未改动 |
| 角色引擎 | 191 | `characterMigrate`(11)、`characterStore`(19)、`characterRuntime`(19)、`characterGallery`(9)、`characterKnowledge`(12)、`characterPersonaCompose`(10)、`characterInteraction`(34)、`characterExpression`(16)、`characterVoice`(13)、`characterStudio`(11)、`characterStudioDraft`(7)、`characterStudioHost`(10)、`characterAgentTools`(12)、`characterPhase8`(8) | 新增 `characterPhase8` |
| 其他 | 598 | Agent/搜索/MCP/备份/存储/组件渲染等其余文件 | 未改动 |

> 上表按文件归类统计 41 个直接相关文件共 684 个用例；全仓 89 个文件 / 1282 个用例全部通过。

本轮新增 `src/lib/__tests__/characterPhase8.test.ts` 的 8 个用例：

1. 旧 key → Character Engine 映射逐项可核对，旧 key 与既有业务数据零改动
2. `force` 重跑结果与首次完全一致（幂等），无重复角色/模型
3. 回滚删除新 key、保留旧 key；再次迁移得到相同角色 id
4. 部分写入失败返回 `write-failed`：旧数据完好，回滚后重试成功
5. 旧数据损坏或存储不可读时降级为空快照，不抛异常且不写新 key
6. 同一会话连续 20 次快速切换：只有最后一次收敛，其余 `SUPERSEDED`
7. 多会话并行（4 × 5）：各自收敛，存储条目有界
8. 20 次切换后聊天/知识库/学习/Anki 逐字节未变

### 5.2 手工验证项

| 项目 | 视口 | 结果 |
| --- | --- | --- |
| 首屏渲染、输入框可用、无控制台异常 | 1440×900 / 390×844 | 通过 |
| 种入旧数据后启动：迁移记录写入、26 个角色可见、`custom-026` 在列 | 1440×900 | 通过 |
| 旧档案/聊天/知识库/学习/Anki 原文长度与种入值一致 | 1440×900 | 通过 |
| 打开 Agent 面板 → Live2D → 角色画廊，卡片为真实头像/名称/乐队 | 1440×900 / 390×844 | 通过 |
| 画廊 → 详情 → 开始交流：事务成功后模型与“使用中”同步 | 1440×900 / 390×844 | 见 §6、§7 |
| 切换失败（网络异常）回滚到原角色并提示 | 1440×900 | `live2dCharacterSwitch` 自动化覆盖（`MODEL_LOAD_FAILED` + `modelRolledBack`） |
| 快速连续切换后刷新：回到最后提交的角色，无“切换中”残留 | 1440×900 | 见 §6.2 |

---

## 6. 角色切换压力

### 6.1 事务层（`characterPhase8.test.ts`）

| 场景 | 发起 | 结果 | 收敛状态 |
| --- | --- | --- | --- |
| 同会话 20 次快速切换 | 20 个 `runCharacterSwitchTransaction` 同步发起 | 1 次成功 + 19 次 `SUPERSEDED`（全部停在 `COMMIT_SESSION_STATE`） | `activeCharacterId=c19`、`revision=1`、`runtimeStatus=ready` |
| 模型资源 | 同上 | `prepareModel` 20 次、`updateLive2D` 1 次、`rollbackModel` 19 次 | 无实例泄漏，舞台只更新一次 |
| 多会话并行 | 4 会话 × 5 次交错发起 | 每会话 1 次成功 + 4 次 `SUPERSEDED` | 4 条 runtime，各自 = 本会话最后一次请求；无 `switching` 残留 |
| 存储 | 上述全部 | 1 个 runtime 集合 + 1 个 session 集合 | 条目数不随切换次数增长 |
| 既有数据 | 20 次切换后 | 聊天/知识库/学习/Anki sentinel 原文不变 | 无副作用 |

### 6.2 浏览器层（真实模型）

**连点（不等待结果，计划 20 次）**：真实 UI 在切换成功后会关闭 Agent 面板回到聊天，因此连续点击会在第一次提交完成时被打断。页面内连点实测：

| 视口 | 实际发出 | 成功发起 | 被打断方式 | 最终状态 |
| --- | ---: | ---: | --- | --- |
| 1440×900 | 10 | 7 | 面板关闭（2 组）、按钮禁用（1 次） | `active=official-025`（最后一次请求），revision 5→12，无“切换中” |
| 390×844 | 20 | 13 | 面板关闭（5 组）、画廊关闭（1 次） | `active=official-013`（最后一次请求），revision 5→18，无“切换中” |

> 真正的 20 并发（全部事务同时发起）由 §6.1 的单测覆盖，因为 UI 每次成功都会关闭面板，浏览器里无法维持 20 个在途请求。

**连续 20 次完整切换**（每次等就绪再切，桌面 1440×900，同一组 10 个官方角色）：

| 轮次 | 成功 | 中位数 | 最小 | 最大 | 说明 |
| --- | ---: | ---: | ---: | ---: | --- |
| 第 1 轮（10 个模型首次加载） | 20/20 | 592 ms | 263 ms | 2749 ms | 冷模型约 2.5–2.7s，缓存后约 0.45s |
| 第 2 轮（同 10 个模型已缓存） | 20/20 | 449 ms | 265 ms | 559 ms | 模型缓存命中 |

**资源与泄漏检查**（每轮前后强制 GC 后采样）：

| 指标 | 起始 | 20 次后 | 再 20 次后 |
| --- | ---: | ---: | ---: |
| JS 堆 | 6.37 MB | 8.29 MB | 8.45 MB |
| JS 事件监听总数 | 284 | 291 | 291 |
| `window` 监听 | 19 | 19 | 19 |
| canvas 数量 | 1 | 1 | 1 |
| DOM 节点 | 735 | 784 | 784 |
| runtime revision | 0 | 20 | 40 |

结论：
- 第一轮 +1.92 MB 对应 10 个不同模型的纹理/几何进入 Live2D 缓存；第二轮同样的 20 次切换只增加 0.16 MB（约 8 KB/次，GC 噪声级），**没有随切换次数线性增长**。
- 监听器只在画廊/详情挂载时一次性增加 7 个，之后两轮不变；`window` 监听不变；canvas 始终 1 个，**没有重复创建舞台实例**。
- 40 次切换后 runtime 为 `ready`、revision=40、`active` 等于最后一次请求，**事务全部收敛**。

---

## 7. 性能基线

### 7.1 环境与口径

```text
OS        linux x64（云沙箱）
CPU       INTEL(R) XEON(R) PLATINUM 8582C · 5 cores
Memory    9.8 GB
Node      v22.23.4
Chrome    157.0.8103.38（headless=new，SwiftShader 软件渲染）
DPR       1 · locale zh-CN · timezone Asia/Shanghai
视口      1440×900（桌面） / 390×844（移动 CSS 视口，未启用移动 UA）
构建      main 02bbd43 + 本轮文档/测试（业务代码零改动）
```

- 静态服务使用 `perf/lib/server.mjs`（dist + gzip + `/api/live2d` 本地反代 + 内存缓存），每个场景独立浏览器上下文。
- 首屏：`perf/lib/measure.mjs` 的 `INIT_SCRIPT` 注入 `rootMounted / composerReady / interactive` 标记，FCP/LCP 来自 PerformanceObserver。
- 切换：页面内 `performance.now()`，从点击“开始交流”到 runtime `activeCharacterId` 等于目标角色且不再显示“正在切换”（包含真实模型加载）。
- 帧率：`requestAnimationFrame` 采样 1.5–3s。
- 内存：`HeapProfiler.collectGarbage` 后读 `Performance.getMetrics`。

### 7.2 首屏（空会话，Live2D 关闭）

| 视口 | 旧数据 | 可交互 | FCP | LCP | 长任务 | DOM 节点 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1440×900 | 无 | 147.8 ms | 152 ms | 172 ms | 0 | 170 |
| 1440×900 | 有（执行迁移） | 127.1 ms | 136 ms | 136 ms | 0 | 162 |
| 390×844 | 无 | 112.2 ms | 112 ms | 128 ms | 0 | 170 |
| 390×844 | 有（执行迁移） | 119.9 ms | 128 ms | 128 ms | 0 | 162 |

迁移数据量为 2 份档案 + 1 个自定义模型 + 全局偏好，在首屏渲染前同步完成；四种组合均为 0 长任务，差异在采样噪声内。

### 7.3 切换耗时

| 场景 | 视口 | 次数 | 中位数 | 最小 | 最大 |
| --- | --- | ---: | ---: | ---: | ---: |
| 5 个不同角色（模型冷/温混合） | 1440×900 | 5 | 1914 ms | 1865 ms | 1941 ms |
| 连续 20 次，第 1 轮（含 10 个模型首次加载） | 1440×900 | 20 | 592 ms | 263 ms | 2749 ms |
| 连续 20 次，第 2 轮（同 10 个模型已缓存） | 1440×900 | 20 | 449 ms | 265 ms | 559 ms |
| 5 个不同角色（模型已被桌面测量预热） | 390×844 | 5 | 417 ms | 379 ms | 551 ms |

模型加载是主要成本：首次加载单个 bestdori 模型约 1.9–2.7s，命中 `live2dCore`/代理缓存后 0.26–0.56s；事务本身（解析→校验→人格→准备→提交）在上述数字中占比很小。

### 7.4 舞台与胶囊帧率

| 视口 | Canvas | 舞台空闲 | 切换中（胶囊） | p95 帧间隔（空闲/切换） | 最大帧间隔（切换） |
| --- | --- | ---: | ---: | ---: | ---: |
| 1440×900 | 396×812 @1x | 24.1 fps | 22.0 fps | 50.0 / 50.1 ms | 50.1 ms |
| 390×844 | 354×705 @1x | 26.4 fps | 18.7 fps | 50.0 / 116.6 ms | 166.6 ms |

- 与既有 `docs/perf-baseline.md` 的 Live2D 基线（21.5 fps @ 396×812）同量级，说明本轮没有引入新的渲染开销。
- 移动视口切换中掉到 18.7 fps、p95 116.6 ms：该窗口同时发生全屏详情/画廊重排与模型加载，属于渲染管线抖动；SwiftShader 下不代表真机 GPU 表现，建议 Windows/移动真机复核。

---

## 8. 剩余风险

1. **部分写入失败无自动修复**：集合已写、state 写失败时，下次启动因 `store-exists` 跳过迁移，用户会看到角色但没有当前角色；需要 `rollback` 后重试（测试覆盖恢复路径，但没有自动修复逻辑）。建议后续把「集合存在 + 无迁移记录 + 无 state」视为可重试状态。
2. **`SUPERSEDED` 发生在 COMMIT 阶段**：前 19 次切换仍会执行 `prepareModel`，弱网下会产生无效模型请求；虽然 `rollbackModel` 会还原且无泄漏，但会浪费流量与时间。若要更早短路，需要在每个 await 后检查 ticket。
3. **多标签页并发迁移**：两个标签页同时首次启动会各写一次；因为内容确定且幂等，最后写入者胜，不会产生重复角色，但迁移记录时间戳以最后写入为准。
4. **数据分叉**：迁移不删除旧 key。回滚后旧版继续写 `kimo_live2d_*`，新版读自己的集合，两边不再同步；重新迁移不会合并回滚后旧版新增的档案（除非 `force` 重跑，且会覆盖新库）。
5. **性能口径限制**：本报告数字来自 Linux headless + SwiftShader 软件渲染、资源走 localhost 代理，绝对值不能代表 Windows/移动真机；只适合同机同口径回归对比。
6. **移动视口未启用移动 UA**：性能与交互实测使用 390×844 CSS 视口（`Emulation.setDeviceMetricsOverride`），未模拟触摸事件与移动 UA；移动端手势/滚动行为仍建议真机复核。

---

## 9. 复现方式

```bash
npm run build                                  # 生成 dist，供 perf 静态服务使用
npm test                                       # 89 文件 / 1282 用例
npx vitest run src/lib/__tests__/characterPhase8.test.ts   # 本轮迁移/压力用例
```

性能实测复用仓库现有 `perf/lib`（不引入 playwright/puppeteer）：

```bash
node perf/lib/server.mjs   # 通过 createPerfServer({ distDir }) 静态托管 + /api/live2d 反代
node perf/lib/browser.mjs  # launchBrowser / newPage，CDP 驱动
```

测量口径：

- 首屏：`perf/lib/measure.mjs` 的 `INIT_SCRIPT` 注入 `rootMounted / composerReady / interactive` 标记，取 `performance.now()`；FCP/LCP 来自 Paint/LCP PerformanceObserver。
- 切换耗时：页面内 `performance.now()` 从点击“开始交流”到 runtime state 的 `activeCharacterId` 等于目标角色、且页面不再显示“正在切换”。
- 帧率：页面内 `requestAnimationFrame` 采样 1.5–3s，按帧间隔统计 fps / p95 / 最大间隔 / 掉帧。
- 内存与监听器：`HeapProfiler.collectGarbage` 后读 `Performance.getMetrics`（`JSHeapUsedSize`、`Nodes`、`JSEventListeners`）+ `getEventListeners(window)` + canvas 数量。
