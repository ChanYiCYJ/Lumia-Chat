# Lumia Project Core 方案 v1

> 定位：八份 core 备忘录的总收口，作为团队后续拆分的唯一基线文档。
> 范围：只做设计，不改代码、不碰生产、不部署。
> 基线：`src/lib` 151 个文件（38 个非测试文件直读 `localStorage`，12 个碰 `window/document/navigator`，5 个 import React）、`src/components/AIChat.tsx` 6295 行、`worker.js` + `wrangler.jsonc`、55 个测试文件 / 867 用例。

---

## 0. 一句话结论

**core 只放「机制 + 语义」，app 放「用户能点到的东西」，shell 放「换平台才不同的东西」。拆分的实际工作量不在搬目录，而在四件事：把浏览器全局换成端口、把三档档位换成策略、把 Vite glob 换成显式注册、把 AIChat 的编排从视图里拔出来。**

落地顺序固定为：**先端口化 → 再消档位 → 再抽 core → 最后拆壳**。原因：端口定义决定了策略能读到什么能力；策略收口决定了 core 的导出面；导出面稳定前抽包只会反复改包边界；壳在 core 稳定前落地，等于把平台分支提前焊进业务代码。

---

## 1. 最终 core / app / shell 边界与包结构

### 1.1 三条判据（有冲突时按 1→2→3 顺序裁决）

| 判据 | 问题 | 归 core | 归 app | 归 shell |
|---|---|---|---|---|
| 语义轴 | 两个产品是否同语义都要调？ | 是 | 只有当前产品用户能点到 | — |
| 状态轴 | 重启后还要存在，或另一个窗口看得见？ | 是（领域状态） | 随视图销毁 | 平台窗口状态 |
| 平台轴 | 只有换平台才不同？ | — | — | 是 |

补充硬规则：**依赖 React / DOM / Vite 构建期特性 / 平台 API 的代码一律不得进 core**，无论语义多通用。

### 1.2 三层职责

| 层 | 职责 | 禁止 |
|---|---|---|
| **core** | Agent 运行循环、模型适配、工具协议、上下文装配、知识与记忆语义、存储/网络/文件等端口定义、领域纯逻辑（复习调度、知识条目、产物、待办、会话） | 禁止 React/DOM、禁止直读 `localStorage`/`window`、禁止 `import.meta.glob`、禁止品牌名与档位名出现在导出面、禁止样式与文案 |
| **app** | 页面与交互、产品特化能力（Live2D、Notion 同步、图片搜索、语音、站点文章）、插件装配、设置项、文案 | 禁止直接依赖平台 API（必须走端口）、禁止把产品语义下沉到 core |
| **shell** | 构建入口、路由/窗口、原生能力适配（存储实现、文件、密钥、通知、生命周期）、边缘代理、分发与更新 | 禁止承载业务规则；禁止让业务代码感知平台枚举 |

### 1.3 首批四包（用户拍板）

```
lumia/
├─ apps/
│  ├─ web/          # 现有应用：React UI + Web 端口实现 + Vite 入口 + PWA
│  ├─ desktop/      # Tauri 壳：src-tauri/ + Tauri 端口实现 + 构建配置
│  ├─ edge/         # worker.js + wrangler.jsonc + proxyGuard（可选部署）
│  └─ mobile/       # P8 才落，v1 仅保留占位决策（Capacitor）
└─ packages/
   └─ core/         # @lumia/core：端口 + 合同 + 领域模块（无 React/DOM）
```

> 用户口径的「四包」= `web / desktop / edge / core`。`apps/mobile` 在 P8 加入，不占 v1 名额。

### 1.4 包职责与依赖方向

| 包 | 职责 | 允许依赖 | 导出面 |
|---|---|---|---|
| `packages/core` | 端口接口、6 个合同、领域模块（review / knowledge / artifacts / todos / session / context / skills / agent runtime） | 仅纯 TS 依赖（`@earendil-works/pi-agent-core` 锁 1.5.2）；无 React、无 DOM | `@lumia/core`、`@lumia/core/agent`、`@lumia/core/knowledge`、`@lumia/core/contracts`、`@lumia/core/edge` |
| `apps/web` | 界面、Web 端口实现、插件装配、Live2D 等产品能力、PWA | `@lumia/core`、React/Mantine/BlockNote/Tailwind、pixi | 不对外导出（应用） |
| `apps/desktop` | Tauri 配置、Rust 侧命令、Tauri 端口实现、更新与签名 | `@lumia/core`；UI 复用 `apps/web` 源码（过渡形态，见 1.6） | 不对外导出 |
| `apps/edge` | `/api` 代理路由、CORS、鉴权/限流、SPA 回退 | `@lumia/core/edge`（仅 `proxyGuard` 等无 DOM 子路径） | 不对外导出 |

**依赖方向铁律**：`apps/* → packages/core`，永不反向。现存反向依赖必须显式化：`worker.js:36` 直接 `import "./src/lib/proxyGuard.ts"`，改造后改为 `@lumia/core/edge`，并在 `apps/edge/package.json` 声明依赖。

### 1.5 core 内部结构与归属清单

```
packages/core/src/
├─ contracts/        # 6 个合同（见第 2 节）
├─ ports/            # storage / transport / file / secret / notification / lifecycle / host / clock / log
├─ agent/            # runTurn、model adapter、tool protocol、插件注册表（显式注册）
├─ context/          # fitMessages、turns、memory、interaction
├─ knowledge/        # 条目、分块、双链、检索接口；学习库作为视图
├─ review/           # 复习调度（FSRS-5）、卡片 = 条目引用
├─ artifacts/ todos/ sessions/ settings/ persona/
├─ skills/           # 提示词装配（纯函数）
└─ policy/           # 回合策略（自适应深度）
```

| 现状 | 去向 | 说明 |
|---|---|---|
| `src/lib/agent/*`（piRunner/piLlm/piTools/plugins/types） | core | 运行时与协议；插件注册表改为显式注册 |
| `src/lib/context*`、`src/lib/skills/*` | core | 纯函数，可直接搬 |
| `src/lib/srs.ts`、`study.ts`、`kb.ts`、`kbStore.ts`、`kbVault.ts`、`artifacts.ts`、`todos.ts`、`crossSession.ts`、`messageCards.ts` | core（改造后） | 先接端口，再搬；`kb` 与学习库合并为「知识条目 + 视图」 |
| `src/lib/live2d*.ts`、`avatar*.ts`、`imageApi.ts`、`ttsCache.ts`、`notion.ts`、`backupSync.ts`、`deepseekSearch.ts`、`search*.ts` | app | 产品特化，做成可选模块；core 不感知 |
| `src/lib/api.ts`、`mock.ts`、`site.tsx`、`Article*` | app（站点线） | 与 AI 工作台不同产品线，不进 core |
| `src/lib/theme.tsx`、`toast.tsx`、`FusionMarkdown.tsx` | 过渡期留 app，P5 进 `packages/ui` | React 依赖 |
| `AIChat.tsx` | app（拆解） | 编排下沉为 core 的 hooks/控制器，视图留 app |
| `worker.js`、`wrangler.jsonc` | `apps/edge` | 加 CORS、鉴权/限流、独立预览环境 |

### 1.6 准入清单与一票否决

**准入 8 条**：① 两个产品同语义；② 无 React/DOM；③ 无 Vite 构建期特性；④ 无平台枚举；⑤ 无品牌名/档位名；⑥ 可注入依赖；⑦ 有纯函数边界可单测；⑧ 数据可用端口表达且支持单条写。

**一票否决 3 条**：① 只有单个产品用；② 依赖 `import.meta.glob`；③ 命名带品牌（lumia/notion/anki/live2d）或档位（fast/auto/deep）。

**命名替换**：`anki` → `review`；`notion` → `external-record-store`（app 侧保留品牌名）；`deepseek` → `llm-provider`；`cloudflare` → `edge`；`fast/auto/deep` → `TurnPolicy` 数值字段（`maxTurns`、`maxToolCalls`、`searchBreadth`）。

### 1.7 过渡形态（P5 之前）

`apps/desktop` 复用 `apps/web` 的 UI 源码，用构建期 alias 把 `@lumia/host` 指向 `apps/desktop/src/host.ts`，注入 Tauri 端口实现。**这是过渡形态，不是终态**：P5 拆出 `packages/ui` 后，桌面与 Web 各自拥有入口，UI 包与壳解耦。代价写在这里，避免后人误以为桌面要复制一份 6295 行。

---

## 2. 端口与合同清单

### 2.1 合同层（6 个，core 的骨架）

| 合同 | 最小语义 | 现状对应 | 关键约束 |
|---|---|---|---|
| C1 运行循环 | `runTurn(input) → 事件流（token/tool_start/tool_end/usage/end）`，支持中断、轮次与工具预算、收尾 | `piRunner.ts` | 预算由 `TurnPolicy` 提供，不接受档位字符串 |
| C2 模型适配 | 流式补全、工具支持探测、usage 统计、错误分类 | `piLlm.ts` | 只认 OpenAI 兼容协议；endpoint/key 由 app 注入 |
| C3 工具协议 | `Plugin { id, tools, promptLines, ui, guard, systemSection }` + 显式注册表 | `plugins/index.ts`、`types.ts` | 必须 `registerPlugins(list)`；工具名全局唯一 |
| C4 上下文装配 | 分段装配（按需注入 + 可压缩段 clamp）、消息裁剪 | `skills/registry.ts`、`contextMode.ts` | 纯函数，输出字符串，不读全局 |
| C5 知识与记忆 | `KnowledgeSource`、`Chunk{sourceId, heading, score}`、条目 CRUD、复习卡引用条目 id | `kb*`、`study`、`srs` | 检索只保留：按父、按到期、按标签/全文 |
| C6 事件与状态 | 运行事件、变更广播、存储端口 | `AIChat` 内部、`storageGuard` | 事件不带 UI 类型；跨窗口靠广播 |

补充合同 **C7 回合策略**：`decideTurnPolicy(input) → TurnPolicy`。输入为「用户消息 + 历史摘要 + 能力位（网络/本机/知识库规模）」，输出 `maxTurns / maxToolCalls / searchBreadth / allowParallelTools`。Shadow 已落地自适应深度，v1 只做两件事：把判断结果显式化为策略对象，删除对外档位名。

### 2.2 端口清单（三端实现）

| 端口 | 最小语义 | Web | Desktop (Tauri) | Mobile (Capacitor) |
|---|---|---|---|---|
| **StoragePort**（KeyValue / Document / Blob 三子口） | 单条读写、按父/到期/标签/全文查询、`rev` 乐观并发、配额错误分类；**不暴露 writeAll** | 过渡：`localStorage`（key 不变）；后续 IndexedDB | SQLite（+ FTS5），Blob 落文件 | SQLite（+ FTS5） |
| **SecretPort** | `get/set/delete/available`，密钥永不出现在导出与同步 | `localStorage`（无系统凭据，风险登记） | 系统凭据库（Keychain/凭据管理器） | Keystore / Keychain |
| **TransportPort** | `http(request)`：方法/头/体/超时/流式/`corsPolicy: direct \| proxied`；错误分级（网络/鉴权/限额/上游） | 同源 `/api/*`（现有 Worker），并暴露能力位 | 原生 HTTP 直连，代理可选 | 原生 HTTP 直连，代理可选 |
| **FilePort** | `pickOpen / save / export / share / readText / readBinary` | `<input type=file>` + Blob 下载 | 原生对话框 + fs | Filesystem + Share |
| **NotificationPort** | `notify / progress / badge / inApp` | 应用内 toast + 可选 Notification API | 系统通知 + 托盘 | 本地通知 |
| **LifecyclePort** | `suspend / resume / beforeClose / visibility / backButton / singleInstance` | `visibilitychange`、`beforeunload` | 窗口事件、关闭请求、单实例 | AppState、返回键、安全区 |
| **HostBridgePort** | `capabilities()` + `invoke(cap, payload)`：打开外链、剪贴板、系统语音、MCP stdio、窗口控制 | 仅 `openExternal`/剪贴板；其余返回 `Unsupported` | 全量；MCP stdio 桥可用 | 打开外链/分享/语音；MCP 仅 HTTP |
| **ClockPort / LogPort** | 单调时钟、可注入随机源；结构化日志（脱敏） | 浏览器实现 | 原生实现 | 原生实现 |

**设计通则**

1. **单条写**：端口只开放单条增删改；批量由 core 组合。唯一例外是 `writeAllLegacy`，只允许出现在 Web 过渡适配器，且由架构测试禁止 core 调用，P4 前清零。
2. **能力探测代替平台枚举**：端口返回 `capabilities`，业务代码只问「能否直连 / 有无系统语音 / 能否跑 stdio」，禁止 `platform === "desktop"`。
3. **错误分级**：所有端口返回结构化错误 `{kind: network|auth|quota|unsupported|conflict|upstream}`，UI 只按 `kind` 决定文案与降级，不解析字符串。
4. **Secret 与 Storage 分离**：密钥不进备份、不进同步、不进导出（现有 `backupSync` 的过滤规则上移为端口契约）。
5. **事件与状态归属**：run 级状态（进行中的回合、租约）归 core，跨窗口可见；面板展开、选中 tab、滚动位置归视图，随组件销毁。
6. **core 的 node 可运行性**：所有端口在 node 下有内存实现，867 用例中纯逻辑部分必须能在 node 环境跑，不依赖 jsdom。

### 2.3 边缘合同（`apps/edge`）

| 项 | 现状 | v1 要求 |
|---|---|---|
| 路由接管 | `run_worker_first: ["/api/*","/static/*"]` | 保持不变，写入 edge 包的部署说明与契约测试 |
| CORS | 透传响应缺 CORS 头，壳端会被拦 | 代理分支统一补 `Access-Control-Allow-Origin`/`Vary: Origin`；OPTIONS 统一处理 |
| 鉴权/限流 | 无 | 公共代理至少要求来源校验 + 速率限制；密钥走 edge Secret，不下发前端 |
| 预览环境 | 与生产共用 | 独立 Worker + 独立 Secret，禁止预览读写生产数据 |
| 契约测试 | 无 | 每个代理分支一条契约用例：方法、头、超时、上游错误到统一错误码的映射 |
| 与 core 关系 | 相对路径 import 源码 | 改为 `@lumia/core/edge` 子路径，且该子路径不得引入 DOM |

---

## 3. 分阶段路线图

### 3.1 依赖关系（不可跳步）

```
P0 边界守护 + 四包骨架
      │
      ▼
P1 StoragePort 端口化 ──► P1.5 Web 换 IndexedDB（可与 P2 并行）
      │
      ▼
P2 Transport/File/Secret/Notification/Lifecycle 端口化 + edge 加固
      │
      ▼
P3 消档位（decideTurnPolicy 收口、导出禁名）
      │
      ▼
P4 抽 @lumia/core（显式插件注册、node 测试）
      │
      ├──► P5 拆 packages/ui + AIChat 编排外提 ──► P6 产品特化插件化
      │
      └──► P7 Tauri 壳（spike 已在第一周并行启动）
                  │
                  ▼
             P8 Capacitor 壳 ──► P9 发布与 CI 收口
```

**为什么是这个顺序**：端口的 `capabilities` 是策略的输入（P3 依赖 P2）；策略的输出是运行循环的参数，也是 core 导出面的一部分（P4 依赖 P3）；AIChat 的编排依赖 core 的 hooks（P5 依赖 P4）；壳只是端口的另一套实现，端口不稳定时拆壳会把返工写进原生代码（P7 依赖 P1/P2）。

### 3.2 阶段明细

| 阶段 | 目标 | 改动范围 | 验收门槛 | 回滚方式 |
|---|---|---|---|---|
| **P0** 边界守护 | 让边界可被机器检查；四包骨架落地 | 根 `package.json` 改 workspaces；新增 `apps/{web,desktop,edge}`、`packages/core` 骨架；lint 规则 + 架构测试；CI 分层触发 | `npm run check` 全绿；故意违规样例被拦截（失败注入自检通过）；`apps/web` 功能零变化 | 纯新增目录 + 配置，revert 单提交 |
| **P1** Storage 端口化 | 38 个直读文件的存储收口 | `packages/core/src/ports/storage`；`apps/web/src/adapters/storage`；改造 `srs/kb/kbStore/study/chatSettings/mcp/store/backupSync/notion` 等调用点；补 JSON 导出/导入 | 867 用例全绿；`kimo_*` key 与结构不变；单条写、rev 冲突、配额错误各有测试；导出→导入往返一致 | 适配器内保留旧直读实现开关，按模块灰度切回 |
| **P1.5** Web 换 IndexedDB | 解决 5MB 配额与会话全量写 | 仅 Web 适配器；双写观察期；旧 key 保留 30 天 | 首启迁移成功率、双写一致性、回滚后旧数据仍可读 | 关闭迁移开关，回读 localStorage |
| **P2** 其余端口 + edge 加固 | 网络/文件/密钥/通知/生命周期收口 | 五个端口接口与 Web 实现；`worker.js` 迁 `apps/edge`；CORS、鉴权/限流、预览环境、契约测试 | `/api` 契约用例全绿；壳端跨域请求通过；密钥不出现在导出；文件导入导出往返一致 | 端口双实现并存，配置切回旧路径 |
| **P3** 消档位 | 删除对外的 fast/auto/deep | `plugins/types.ts:24`、`plugins/index.ts:125/146`、`plugins/shared.ts:52`、`forgePlugin.ts:33`、`webPlugin.ts:180-181`、`piRunner.ts:28/153`、`searchAgent.ts:680/712`、设置文案 | 导出面 grep 无档位名；策略决策有快照测试；Shadow 行为回归一致；联网无手动开关后工具仍可被模型调用 | 保留策略映射表，可临时回退到旧预算 |
| **P4** 抽 core | `src/lib` 平台无关部分物理迁入 `packages/core` | 目录搬迁；`import.meta.glob` → `registerPlugins`；node 环境测试；子路径导出 | core 测试在 node 环境通过；core 零 React/DOM/localStorage（架构测试）；`apps/web` 零回归；包体积无显著增长 | 保留 `apps/web/src/lib` re-export 一层，逐步切 import |
| **P5** 拆 ui + AIChat | 视图与编排分离 | `packages/ui`；AIChat 先抽 hooks（会话/流式/面板/持久化），再拆视图；token 分层（L0→L3） | E2E 冒烟通过；多窗口/多标签无状态串台；视觉基线截图通过 | 每步单独提交，AIChat 始终可运行 |
| **P6** 特化插件化 | Live2D/Notion/图片/语音变成可选模块 | app 侧模块目录 + 装配清单；静态降级与 WebGL 上下文丢失恢复 | 不装 Live2D 时正常构建与运行；关闭模块后无残留依赖 | 装配开关切回内置 |
| **P7** Tauri 壳 | 桌面可用的第一个真实壳 | `apps/desktop`：Rust 命令、存储/文件/密钥/通知/生命周期实现、打包与更新 | 启动、对话、导入旧数据、Live2D 实测、Keychain 读写、崩溃恢复各一条冒烟 | 直接回 Web PWA，数据靠导出/导入 |
| **P8** Capacitor 壳 | Android 可用 | 端口实现、返回键导航栈、安全区、低端机降级 | 真机首屏、长会话、复习流程、Live2D 降级路径 | 回 Web 移动端 |
| **P9** 发布收口 | 可重复构建与发布 | CI 矩阵（core 单测 / web 构建 / desktop 冒烟 / edge 契约）、changesets、产物哈希 | 门禁只认 run id + version id + 产物哈希 + 截图/录像；三端产物可重复构建 | 发布走回滚 tag |

### 3.3 验收体系（四层，随阶段逐步建立）

| 层 | 环境 | 覆盖 | 何时建立 |
|---|---|---|---|
| core 单测 | node（无 jsdom） | 合同、策略、领域纯逻辑、端口契约（含内存实现） | P1 |
| 应用集成 | jsdom | 组件、hooks、端口 Web 实现 | P4 |
| Web E2E | 独立预览 Worker + 独立 Secret | 主链路：对话、工具卡、知识库、复习、导入导出 | P5（现无基础设施，需先补） |
| 壳冒烟 | 真机/真桌 | 启动、存储、文件、密钥、通知、更新 | P7/P8 |

---

## 4. 决策记录

### 4.1 已拍板（不再讨论，作为约束）

| # | 决策 | 对方案的影响 |
|---|---|---|
| D1 | 三端「同一家族」而非同一张脸 | 视觉分层 L0 原始值 → L1 语义 → L2 平台 profile → L3 皮肤 → L4 组件；差异进 profile，不进 core，也不做三套 UI |
| D2 | 联网完全交给 AI 判断，不设手动开关 | 删除 `webEnabled` 与档位门控；工具常驻声明，由模型决定是否调用；`guard` 只保留“缺凭据/缺能力”类前提 |
| D3 | 用户可见三档删除，改为编排自适应深度（Shadow 已落地） | P3 只做收口与禁名：策略对外只暴露数值字段；设置页档位文案删除 |
| D4 | 学习库作为知识库视图；卡片改为引用条目 id | C5 知识合同统一；`review` 卡片存 `entryId` + 快照字段，避免条目删除后卡片失效（删除条目时卡片转“孤立”态） |
| D5 | 桌面倾向 Tauri | 端口实现按 Tauri 设计；Tauri 能力（SQLite/Keychain/sidecar）成为桌面侧基准 |
| D6 | Android 倾向 Capacitor | 移动端以 WebView 能力为上限；Live2D 默认静态降级 |
| D7 | 单仓 monorepo，先落 web / desktop / edge / core 四包 | P0 即建四包骨架；`packages/ui`、`apps/mobile` 后置，不占 v1 名额 |

### 4.2 仍需团队确认（附建议默认值）

| # | 待确认 | 建议默认 | 责任方 | 需要在哪个阶段前定 |
|---|---|---|---|---|
| Q1 | Web 端是否在 v1 就换 IndexedDB | 是，但拆成 P1.5，与端口化解耦 | 知识层 + 工程交付 | P1.5 启动前 |
| Q2 | 桌面/移动是否默认仍走边缘代理 | 否，默认直连；代理作为可配置兜底 | 工程交付 | P2 |
| Q3 | 公共 `/api` 代理的鉴权形式（来源校验 / 签名 / 限流额度） | 来源校验 + 每 IP 限流，密钥留 edge | 工程交付 | P2 |
| Q4 | `packages/ui` 是否脱离 Mantine/BlockNote | v1 不脱离，先 token 分层；换皮成本单独立项 | 视觉 + UI | P5 |
| Q5 | 学习/复习是否算 Lumia Project 通用底座 | 算，进 core（`review` + `knowledge`），但 UI 视图留 app | 功能设计 | P4 前 |
| Q6 | Web 端密钥无系统凭据库是否接受 | 接受并登记风险；导出/同步严格过滤 | 安全 + 工程交付 | P2 |
| Q7 | 多窗口/多实例是否 v1 支持 | 桌面支持单实例 + 广播；多窗口后置 | UI + 工程交付 | P7 |
| Q8 | E2E 工具选型 | Playwright；先补基础设施再谈覆盖率 | 测试 | P5 前 |
| Q9 | 桌面代码签名/公证的时间与预算 | 作为长周期前置，P7 前 4 周启动 | 工程交付 | P7 前 |

### 4.3 八份备忘录的分歧与裁决

| 分歧 | 各方立场 | 裁决 | 理由 |
|---|---|---|---|
| Web 存储引擎 | 知识层要 IndexedDB；架构初稿主张先不动引擎 | 端口化不改引擎（P1），换引擎独立为 P1.5 | 端口化与换引擎同时做，回归面不可控 |
| `writeAll` | 知识层要求不暴露；现状 `srs/kb` 全量写 | 端口只暴露单条写；`writeAllLegacy` 仅存在于 Web 过渡适配器，P4 前清零 | 兼容现状但不把坏模式固化进端口 |
| `packages/ui` 时间点 | UI/视觉希望早拆；用户拍板先四包 | P5 再物理拆包，此前用 token + 端口清单约束 | 避免过早引入第二个版本面 |
| 存储端口粒度 | 一份存 KeyValue，一份要 Document/Blob | 三子口同一门面，按需实现 | 会话/卡片是文档，TTS 与图片是 Blob |
| Live2D 归属 | 视觉希望纳入统一降级；功能设计判为单产品 | 归 app 模块，core 不感知；降级能力做成 app 内能力位 | 一票否决第 1 条 |

---

## 5. 前两周最小行动清单（可并行）

> 原则：每个工作流都能独立交付、互不阻塞；第一周产出「可检查的约束」，第二周产出「可合并的最小实现」。

### W1 边界守护与骨架（工程交付，第 1 周）

- 根 `package.json` 切 npm workspaces，建 `apps/{web,desktop,edge}` 与 `packages/core` 骨架，`apps/web` 现有功能零改动。
- 三条 lint/架构测试：core 禁 React/Mantine/pixi；禁 `localStorage`/`window`/`document`；禁 `import.meta.glob`。
- 失败注入自检：故意写一条违规 import，确认规则能拦住。
- 完成标准：`npm run check` 全绿，违规样例必红。

### W2 StoragePort 最小闭环（知识层，第 1–2 周）

- 端口定义（KeyValue/Document/Blob + rev + 错误分级），Web 适配器仍用 `localStorage`，key 不变。
- 先改两个调用面：`srs.ts`（卡片 + 复习日志）与 `kb.ts`（条目），验证单条写可行。
- 补 JSON 整包导出/导入（先于 IndexedDB 迁移），作为所有平台的数据迁移通道。
- 完成标准：两模块 867 用例中的相关用例全绿；新增 rev 冲突与配额错误用例；导出→导入往返一致。

### W3 边缘契约加固（工程交付 + 测试，第 1–2 周）

- `/api` 所有分支补 CORS 头与 OPTIONS；统一上游错误到错误码。
- 预览环境：独立 Worker + 独立 Secret，禁止触碰生产。
- 每个代理分支一条契约用例（方法、头、超时、错误映射）。
- 完成标准：契约用例可本地跑；预览部署不依赖生产 Secret。

### W4 Tauri spike（工程交付 + 视觉，第 1–2 周）

- 用现有 `dist` 直接打包 Tauri，实测：WebView2 / WKWebView 下 Live2D 渲染、长会话滚动、流式渲染帧率。
- 验证 SQLite 与 Keychain 两个端点是否满足端口草案；记录签名/公证流程与周期。
- 完成标准：一份实测结论（含降级建议），决定 Live2D 在桌面的默认开关；签名排期写入 P7 前置。

### W5 消档位收口清单（编排，第 1–2 周）

- 逐条核对 7 处档位直读（`plugins/types.ts:24`、`plugins/index.ts:125/146`、`plugins/shared.ts:52`、`forgePlugin.ts:33`、`webPlugin.ts:180-181`、`piRunner.ts:28/153`、`searchAgent.ts:680/712`）与设置文案。
- 定义 `decideTurnPolicy` 输入/输出；Shadow 决策结果与旧档位的映射表；导出禁名清单。
- 完成标准：设计评审通过；每条污染点标注“删除/替换/保留及理由”；策略契约有快照测试草案。

### W6 AIChat 拆解与 UI 端口（UI，第 1–2 周，只出设计）

- 6295 行按「状态 / 副作用 / 视图」三列盘点，产出 hooks 切分顺序（会话 → 流式 → 面板 → 持久化 → 工具卡）。
- 定义 Menu/Sheet/File/Dnd/Layout/Shortcut 六个 UI 端口的语义（属于 ui/app，不进 core）。
- 状态归属复查：重启后仍在或跨窗口可见的迁 core，其余留视图。
- 完成标准：切分清单可被逐条指派；每步都标注“可独立回滚”。

### W7 测试四层骨架（测试，第 1–2 周）

- 建 node 环境测试配置（与 jsdom 并存），先跑通一个纯逻辑模块。
- 建立门禁规范：run id + version id + 产物哈希 + 截图/录像；失败注入自检。
- 完成标准：core 单测可在 node 跑；门禁规则文档化并有样例流水线。

**并行关系**：W1 先行 3 天后，W2/W3/W4/W5/W6/W7 全部可并行；W2 是唯一会改业务数据的流，需与 W3 的预览环境约定互不写生产。

---

## 6. 主要风险与缓解

| # | 风险 | 触发条件 | 影响 | 缓解 | 责任方 |
|---|---|---|---|---|---|
| R1 | 大爆炸式搬迁 | 直接按目录搬 `src/lib` | 全量回归、无法定位退化 | 先端口化、re-export 过渡、按模块灰度 | 架构 |
| R2 | 存储迁移丢数据 | 换 IndexedDB/SQLite | 用户数据不可恢复 | key 不变、双写观察、JSON 导出前置、旧 key 保留 30 天 | 知识层 |
| R3 | 端口化改变语义 | 全量写改单条写 | 并发覆盖、复习进度异常 | rev 乐观并发 + 冲突重读用例 | 知识层 |
| R4 | 代理静默失效 | CORS 头缺失 / `run_worker_first` 被改 | Notion、搜索、图片、语音全挂且难排查 | 契约用例 + 部署检查清单 | 工程交付 |
| R5 | 边缘密钥与滥用 | 公共代理无鉴权 | 密钥被刷、费用外溢 | 来源校验 + 限流 + 独立预览 Secret | 工程交付 |
| R6 | Live2D 平台差异 | WKWebView / 低端 Android | 黑屏、掉帧、内存涨 | app 模块化 + 静态降级 + 上下文丢失恢复 + W4 实测 | 视觉 + 前端 |
| R7 | 插件发现跨包失效 | `import.meta.glob` 无法跨包 | 工具静默消失 | 显式 `registerPlugins`，glob 仅存于 Web 壳 | 编排 |
| R8 | 消档位引入行为回退 | 策略替换预算 | 长任务被截断或成本飙升 | 策略快照 + 长任务回归集 + 映射表可回退 | 编排 |
| R9 | AIChat 拆分回归 | 视图与编排同时动 | 主流程不可用 | 先 hooks 后视图，每步可回滚，E2E 兜底 | UI |
| R10 | 测试只验 mock | 端口全用内存实现 | 真实适配器无覆盖 | 每端口至少一条真实实现冒烟 | 测试 |
| R11 | 包体与启动退化 | Mantine + BlockNote + pixi + 字体 | 桌面/移动首屏变慢 | 依赖分层、懒加载、字体本地化、optional peer | 前端 + 视觉 |
| R12 | 上游同步冲突 | 拆分期上游持续提交 | 合并成本上升 | 上游先进 `apps/web`、迁移 PR 化、短冻结窗口 | 架构 |
| R13 | 签名/商店长周期 | 未提前启动 | P7/P8 交付延期 | 第一周启动调研，写入前置里程碑 | 工程交付 |
| R14 | 视觉债务扩散 | 无 token 先拆组件 | 三端各写一套样式 | P5 前先立 token 分层与平台 profile 约束 | 视觉 |

---

## 附录 A：v1 不做什么

- 不拆 `packages/ui`、不落 `apps/mobile`（P5/P8 再谈）。
- 不做跨仓多包发布，core 不进 npm。
- 不重写运行循环，不升级 `pi-agent-core`。
- 不做云同步/多端实时协作；跨端只走导出/导入。
- 不把 Notion 从 PAT 升级为 OAuth（作为 app 模块独立评估）。
- 不改品牌命名、不改 `kimo_*` 数据 key。
