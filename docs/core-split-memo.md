# Lumia Core 拆分备忘录（架构第一块思考）

> 范围：只做设计判断，不改代码、不部署。
> 代码基线：`src/lib`（Agent 运行时 + 领域层）、`src/components`（AIChat 6295 行 / AgentPanel 1601 行）、`worker.js` + `wrangler.jsonc`（边缘层）；55 个测试文件，`npm run check` 为验收闸门。

## 一、结论（先给判断）

1. **可复用的是「两层半」，不是整个应用**：Agent 运行时（`src/lib/agent`）+ 领域纯逻辑（`srs/kb/study/context/skills/artifacts/todos`）+ 一层不含产品特化的通用 UI。Live2D、Notion、图片/Pixiv、TTS、站点文章属于产品特化，不进 core。
2. **切分标准用「依赖」而不是「目录」**：core 的硬约束是零 React / 零 DOM / 零 Vite 构建期特性 / 零 `localStorage` 直连 / 零同源 `/api` 假设。现有代码在这 5 条上都有明确越界点（见第三节），这是拆分的真实工作量所在。
3. **壳的倾向：桌面 Tauri、Android Capacitor、Web 保持现状 + PWA 增强；Electron 作为备选而非首选**。三条壳线不要同时开，先桌面后移动。
4. **仓库形态：单仓 monorepo（npm workspaces）+ 同仓多入口**，`apps/web` 继续作为上游入口以保住合并路径；core 先不发布 npm，用 workspace 协议锁版本，稳定后再考虑私有 registry（多仓）。
5. **迁移主线是「端口倒置」而不是「搬目录」**：先收 Storage / Transport / File 三个端口（Web 实现不变、行为不变），再抽包，最后拆壳。AIChat 是最大风险项，放在中后段。

## 二、core / app 边界

### 2.1 四层归属

| 层 | 现状位置 | 归属 | 判定依据 |
|---|---|---|---|
| L0 core 机制 | `src/lib/agent/*`、`src/lib/context*`、`src/lib/skills/*`、`src/lib/storageGuard`、`src/lib/types.ts` | 平台无关，可复用 | 纯 TS + 注入端口；不认 DOM/存储/网络实现 |
| L1 领域模块 | `src/lib/srs.ts`(FSRS-5)、`kb*`、`study*`、`learning/*`、`artifacts`、`todos`、`crossSession`、`messageCards`、`chatSettings`、`persona` | 平台无关，**可裁剪**（按产品选装） | 纯函数 + 数据结构；当前唯一越界是直接读写 `localStorage` 与 `window` 事件 |
| L2 通用 UI | `FusionMarkdown`、消息卡、`ConfirmDialog`、`Toast`、`theme`、`AgentPanel` 骨架 | 可复用但有框架锁定（React 19 + Mantine 9 + BlockNote 0.53） | 无产品语义；允许依赖 React，不允许依赖 Live2D/Notion |
| L3 产品特化 | `live2d*`(≈5k 行)、`notion.ts`+`backupSync`、`imageApi`、`deepseekSearch/search*`、`ttsCache`、`avatar*`、`api.ts/mock.ts/site.tsx`（站点文章线） | **不进 core**，做成可插拔 app 模块 | 依赖外部资源/第三方服务/Canvas/WebGL/IndexedDB |
| L4 壳 | `src/main.tsx`、`index.html`、`AIChat.tsx` 装配层、`worker.js`、`wrangler.jsonc` | 每平台一份 | 部署、CORS、文件、原生能力、窗口/路由 |

### 2.2 建议的依赖方向（单向，禁止反向）

```
apps/web | apps/desktop | apps/mobile | apps/edge
        ↓ 只依赖
packages/ui  →  packages/core（ports + agent runtime + 领域模块）
        ↓
packages/adapters-web | adapters-tauri | adapters-capacitor（实现 ports）
```

- core 不 import 任何 `src/components` 与 `worker.js`；反之壳可以 import core。
- 注意**现存反向依赖**：`worker.js` 第 36 行 `import { isProxyableUrl, proxyHeaders } from "./src/lib/proxyGuard.ts"`。边缘壳依赖 core 是允许的，但必须在 monorepo 里显式声明为 `@lumia/core` 的依赖，不能靠相对路径穿目录。
- `apps/edge` 是**可选壳**：桌面/移动可以直连（无 CORS），不必强绑 Cloudflare；但 Notion / bestdori Live2D / TTS 这些能力要保留降级路径。

### 2.3 core 对外只暴露「端口 + 纯函数」

建议第一版只定义 4 个端口，避免过度抽象：

| 端口 | 职责 | Web 实现 | 桌面/移动实现 |
|---|---|---|---|
| `StoragePort` | key-value + 修订号 + 配额事件 | `localStorage`（key 保持 `kimo_*` 不变） | SQLite / 文件，首次启动导入 |
| `TransportPort` | 外部 HTTP（模型、Notion、搜索、图片、TTS） | 同源 `/api/*`（现有 `worker.js`） | 原生 HTTP 直连或内置代理 |
| `FilePort` | 导入导出、附件、下载 | Blob + `<a download>` + FileReader | 原生对话框 / 分享 / 文件系统 |
| `LocalCapabilityPort` | 需要本机进程或系统能力的能力位探测 | 关闭（MCP 只能 HTTP/SSE） | MCP stdio 桥、系统 TTS、通知 |

## 三、现状中的硬边界（拆分必须处理的点）

| 边界 | 证据 | 处理方向 |
|---|---|---|
| 存储直连 | 约 20 个模块直接 `localStorage`；`AIChat.tsx` 36 处、`backupSync.ts` 26 处、`notion.ts` 12 处、`kb.ts` 11 处、`srs.ts` 7 处；共约 89 个 `kimo_*` key | 收口到 `StoragePort`；key 与 JSON 结构不变，保证旧数据可读 |
| DOM / 浏览器 API 混入领域层 | `kb.ts:32` 的 `downloadText`、`api.ts:159` 改 favicon、`avatar.ts:95` canvas、`site.tsx:126` `document.title`、`perf.ts:30` navigator、`live2dCore.ts` 大量 `window` | 分别迁到 `FilePort` / UI 壳 / 能力探测；core 只保留纯计算 |
| Vite 构建期特性 | `plugins/index.ts:19` `import.meta.glob("./*Plugin.ts", { eager: true })` | **跨包后失效**：改为 `registerPlugins(list)` 由 app 显式注入，glob 只保留在 web 壳作为便利糖 |
| 同源 `/api` 契约 | `notion`、`search`、`imageApi`、`tts`、`live2d` 全部依赖 `worker.js` 的分支路由与 `run_worker_first` | 收敛为 `TransportPort.request(kind, …)`；按**能力探测**（能不能直连）选择实现，禁止业务里写 `platform === "desktop"` |
| 包体与框架 | pixi 6 + `public/lib/live2d*.min.js`、BlockNote、Mantine、Tailwind、Google Fonts 外链 | pixi/Live2D 与字体资源从 core 依赖中剥离；桌面离线需本地字体 |
| 外部服务 | `bestdori`（无 CORS）、Notion、DeepSeek、`API_BACKEND`（lumia-fastapi） | 明确「无网/无代理时的降级表现」，作为验收项而非事故 |

## 四、平台封装方案评估

### 4.1 评估维度（按对本项目的影响排序）

1. WebGL / Canvas 表现（Live2D 是 pixi 6 + 运行时脚本 + bestdori 资源）
2. CORS 与代理能力（现在 5 类能力全靠 Worker 代理）
3. 本地持久化上限（localStorage ~5MB，会话全量写，已是真实痛点）
4. 本地进程能力（MCP 现在只有 HTTP/SSE，stdio 桥是桌面独有增量）
5. 引擎一致性（Win WebView2 是 Chromium， macOS WKWebView 是 Safari，Android 是系统 WebView）
6. 包体积 / 启动时间 / 内存
7. 分发签名、自动更新、商店审核
8. 团队成本：是否复用现有 Vite 产物与 55 个测试

### 4.2 结论表

| 方案 | 适配度 | 强项 | 主要风险 | 定位 |
|---|---|---|---|---|
| PWA（现状增强） | 高 | 零增量、CI 不变、CF Workers 部署已通 | 无真正离线存储升级、无本地文件/进程、无系统 TTS | **始终保留的能力基线** |
| Tauri v2 | 桌面首选 | 体积小（约几 MB～10MB 级）、原生 fs/SQLite/sidecar（可跑 MCP stdio）、无 CORS、updater 成熟 | Win/macOS 双 WebView 引擎差异（Live2D 需实测）、移动端生态弱 | Windows / macOS |
| Capacitor | Android 首选 | 直接吃 web 构建、原生插件成熟（文件/分享/通知/后台）、系统 WebView 复用 | 低端机 WebGL 与 Live2D 性能、WebView 版本碎片、后台被杀 | Android |
| Electron | 备选 | 单一 Chromium、Node 全能力、更新/签名体系最成熟 | 包体 100MB+、内存高、与现有纯前端收益不匹配 | 需要渲染一致或重度 Node 集成时 |
| Tauri 移动 / RN / Flutter | 暂不选 | — | 要么生态不成熟，要么需要重写 L2/L3 全部 UI | 排除 |

**倾向**：一条 Web 基线 + 桌面 Tauri + 移动 Capacitor；Live2D 在移动端默认降级（静态立绘/关闭），在 `perf.ts` 现有低性能判定上扩展。

### 4.3 平台差异必须收敛到壳的 bootstrap

- 现在 `AIChat.tsx` 有十余处 `window.innerWidth`，那属于**响应式**，应留在 UI，不要当成平台判断。
- 真正平台相关只有：存储实现、网络路径、文件能力、原生能力探测、路由/窗口、更新。这些在启动时注入端口即可，业务代码零分支。
- 边缘层差异（`run_worker_first`、`/api` 路由）属于 `apps/edge` 的配置，不进 core，也不应被业务代码感知。

## 五、仓库形态与发布

### 5.1 三种形态对比

| 形态 | 成本 | 上游同步 | 适用阶段 |
|---|---|---|---|
| 独立分支 / fork per 产品 | 低起步、高长期（drift 快、测试分裂、修复要 N 次） | 差 | 仅在接近重写时 |
| **单仓多入口（推荐）** | 中；`apps/web` 保持上游结构，新增 `apps/desktop`、`apps/mobile`、`apps/edge` | 好；上游 commit 先落 `apps/web`，再按端口迁移 | 现在 → core 稳定 |
| 多仓 + 版本化包 | 高；跨仓调试与版本对齐成本 | 靠发版，滞后 | core 稳定、对外复用后 |

### 5.2 目标目录（先落 4 个，不一次拆满）

```
apps/web/          # 现有应用（上游入口，保持 src/ 结构不动）
apps/desktop/      # Tauri 壳：src-tauri/ + 复用 web 构建产物
apps/mobile/       # Capacitor 壳：android/ + 复用 web 构建产物
apps/edge/         # worker.js + wrangler.jsonc + proxyGuard（可选部署）
packages/core/     # agent 运行时 + ports + 领域模块（先 .ts 直接引用，稳定后再拆子包）
packages/ui/       # 通用聊天 UI（React/Mantine/BlockNote）
packages/adapters-web/  # 第一版只做 web 适配器；tauri/capacitor 适配器随壳落地
```

早期**不要**把 12 个领域模块各自拆成包：先 `packages/core/src/modules/*` 分层，端口与边界稳定后再按需拆包，避免 10 个包的版本噪音。

### 5.3 版本与兼容策略

- **版本**：core 用 `0.x` semver + changesets；workspace 内锁 `workspace:*`，壳的构建以 lockfile 为准。暂不 publish。
- **数据兼容（最硬）**：`kimo_*` key 与 JSON 结构不改名、不改形状；新增 `kimo_schema_ver` 做迁移登记；桌面/移动首启只支持「导入 Web 导出的整包」，不做隐式跨端同步。
- **协议兼容**：`AgentPlugin` 协议加 `protocolVersion`；`@earendil-works/pi-agent-core` 锁 1.5.2，升级必须是 core 内独立 PR + 全量回归，不允许壳自行升级。
- **端口兼容**：core 的 breaking change 只发生在 minor→major；适配器实现必须通过同一套端口契约测试（内存实现 + 真实实现各跑一遍）。

### 5.4 上游同步策略

1. 上游改动一律先进入 `apps/web`（保持与 `ChanYiCYJ/LumiaChat` 同构），避免"先在包里改、再回灌上游"的双向冲突。
2. 需要复用到 core 的改动，单独一个「迁移 PR」：先加端口调用，再删旧直连，保持行为不变。
3. 冲突热点是 `AIChat.tsx` 与 `plugins/*`，这恰好是拆分要解决的对象；同步期设短冻结窗口，避免边拆边合。

## 六、迁移阶段（先做什么、后做什么）

| 阶段 | 内容 | 是否改行为 | 验收 | 风险 |
|---|---|---|---|---|
| P0 | 边界守护：lint 规则/架构测试（core 禁 import React/Mantine/pixi，禁 `localStorage`/`window`/裸 `fetch`） | 否 | `npm run check` 全绿 + 规则能拦住一次故意违规 | 低 |
| P1 | `StoragePort` 收口 20 个模块的直连；web 实现仍是 localStorage，key 不变 | 否 | 867 用例全绿；多标签 rev 合并、写失败横幅行为保留 | 中：语义易走样 |
| P2 | `TransportPort` 收口 `/api` 契约（notion / deepseek / image / live2d / tts） | 否 | 五类能力在 Web 上表现不变；`run_worker_first` 仍生效 | 中：静默失效难排查 |
| P3 | `FilePort` 收口 5 处导入导出（`AgentPanel`、`AIChat` 会话导出、`StudyWorkspace`、`kb`） | 否 | 导出文件可被新实现原样导入 | 低 |
| P4 | 抽 `packages/core`（纯搬迁）+ 显式插件注册 | 否 | core 单测独立可跑；`apps/web` 行为不变 | 中：`import.meta.glob` 改造 |
| P5 | 抽 `packages/ui`，拆 `AIChat`（先 hook：会话/流式/面板/持久化，再视图） | 局部 | 每步可单独回滚，AIChat 始终可运行 | **高**：6295 行 + 36 处存储 |
| P6 | 产品特化下沉为可选模块（live2d / notion / media / tts），core 只认 `AgentPlugin` | 否 | 不装 Live2D 时 core 与 UI 可正常构建 | 中：UI 与插件耦合 |
| P7 | 第一个壳：Tauri 直接打包现有 `dist`，再逐端口替换（storage→SQLite、file、transport） | 分步 | 桌面版能对话、能导入旧数据、Live2D 实测通过 | 中高：WebView 差异 |
| P8 | Capacitor Android + 低端设备降级（Live2D 关闭、流式节流沿用 `perf.ts`） | 分步 | 真机首屏、长会话、复习流程可用 | 高：WebView 碎片 |
| P9 | 发布与同步：CI 矩阵（web build / core test / desktop smoke）、changesets、上游同步流程 | — | 三个产物可重复构建 | 中：签名与商店 |

**建议的第一步（本周可做）**：P0 + P1。P0 让边界"可被机器检查"，P1 让后续所有平台只差一个实现。同时用一个 spike 验证 Tauri 打包现有 `dist` 后 Live2D 在 WebView2/WKWebView 的真实表现——这个结论会直接影响壳选型，越早越好。

## 七、风险清单

| 风险 | 触发条件 | 影响 | 缓解 |
|---|---|---|---|
| AIChat 巨石化 | 拆 UI 时顺序不当 | 回归面覆盖全部主流程 | 先抽 hook 与端口、后拆视图；每步保持可运行 |
| 插件自动发现跨包失效 | `import.meta.glob` 只认构建期目录 | core 包内看不到 app 插件，功能静默消失 | 显式 `registerPlugins`；web 壳保留 glob |
| 数据迁移 | 桌面/移动换 SQLite | 旧数据丢失或两端不一致 | key 与结构不变；只做导入；预留 `kimo_schema_ver` |
| 代理依赖 | 离线/无 Worker | Notion、图片、TTS、Live2D 全部不可用 | 端口能力探测 + 明确降级文案；桌面可内置直连 |
| Live2D | WKWebView / 低端 Android WebGL | 卡顿、黑屏、模型加载失败 | 作为 app 模块可关闭；静态立绘降级；资源本地缓存 |
| 包体与启动 | Mantine + BlockNote + pixi + 字体 | 桌面/移动首屏变慢 | 依赖分层与懒加载（`AIChat` 已有 `lazy`）；字体本地化 |
| pi-agent-core 锁定 | 想升级工具循环 | 运行时行为变化、测试大面积红 | 升级独立 PR + 全量回归；core 内封装隔离 |
| 测试搬迁 | 867 用例多为 jsdom + localStorage | core 化后测试只验证 mock | 端口契约测试 + 至少一条真实实现冒烟 |
| 上游同步冲突 | 拆分期上游持续提交 | 合并成本上升 | 冻结窗口 + 迁移 PR 化 + 冲突集中在已知文件 |
| 分发合规 | 签名、公证、商店、Live2D 素材版权 | 排期不可控 | 与工程交付提前确认；素材来源与授权单独评估 |

## 八、待团队决策（不阻塞第一步）

1. 第二条产品线是「桌面优先」还是「移动优先」——决定先做 Tauri 还是 Capacitor。
2. 是否保留 Cloudflare 边缘作为**所有平台的默认传输**（一致性好，但离线不可用），还是桌面直连。
3. `packages/ui` 是否要脱离 Mantine/BlockNote（换皮成本 vs 复用成本）。
4. 学习/复习（`srs`/`study`/`anki`）算不算 Lumia Project 的通用底座——决定它们进 core 还是留在 `apps/web`。
