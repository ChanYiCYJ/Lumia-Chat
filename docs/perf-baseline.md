# LumiaChat 性能基线

本文记录 `feat/perf-baseline` 新增的测量口径、实测数值、瓶颈定位与下一步优化建议。基线文件为 [`perf/baseline.json`](../perf/baseline.json)，由 `npm run perf:baseline` 生成。

## 快速使用

```bash
npm run perf:baseline      # 重新构建并生成 perf/baseline.json
npm run perf:compare       # 同口径重跑，与 perf/baseline.json 对比
npm run perf:bundle        # 只测首屏 bundle（不启动浏览器）
```

更细的控制：

```bash
node perf/run.mjs --only startup,longlist --runs 3
node perf/run.mjs --only live2d --skip-build
node perf/run.mjs --compare perf/baseline.json --fail-on-budget
node perf/run.mjs --headful   # 调试用；窗口模式结果不要作为基线
```

要求 Node.js ≥ 22.12、本机有 Chrome/Chromium（默认查找 `/opt/google/chrome/chrome`、`google-chrome`、`chromium`，也可用 `PERF_CHROME=/path/to/chrome` 指定）。工具只使用 Node 内置能力和 Chrome DevTools Protocol，不引入 playwright/puppeteer，也不修改业务代码。

## 测量口径

| 场景 | 定义 | 关键实现 |
| --- | --- | --- |
| 首屏 bundle | `index.html` 直接引用/`modulepreload` 的 JS+CSS，分别统计 raw、gzip、brotli | 用项目 `vite.config.ts` 构建，`generateBundle` 采集每个模块的 `renderedLength` |
| 启动到可交互 | 导航开始 → 输入框出现且可用（`textarea` 非 disabled）后再等两帧 | 页面启动前注入 `PerformanceObserver` 与 DOM 观察器；同时记录 FCP/LCP/TBT/CLS |
| 流式首字 | 点击发送 → 助手消息首次出现非空文本；另拆出服务端延迟与客户端渲染耗时 | Mock SSE：首块固定延迟 250ms；normal=24ms/块×100，burst=8ms/块×180 |
| 长列表渲染 | 预置 0/200/1000 条 Markdown 消息，统计可交互时间、长任务、DOM 节点、JS 堆；挂载后再滚动 1.5s 统计帧率 | 直接写 `localStorage` 后刷新，走真实 `AIChat` 消息列表；不启用虚拟列表 |
| Live2D 帧率 | 模型资源稳定后连续采样 3s 的 `requestAnimationFrame` 帧间隔，并采集 GPU/渲染进程 CPU 与主线程任务时长 | 打开 Agent 面板 Live2D tab，模型 `001_casual`，关闭 `role` 模式避免自动生成角色档案 |

固定条件：

- 视口 `1440×900`，DPR 1，`zh-CN`，`Asia/Shanghai`；每个 run 使用全新浏览器上下文（localStorage 为空）。
- 本地静态服务对 HTML/JS/CSS 启用 gzip；`fonts.googleapis.com` / `fonts.gstatic.com` 被阻断，避免外网字体挂起 `load`。
- Live2D 资源经本地 `/api/live2d/*` 反代 bestdori，并在测前预热内存缓存；因此模型加载时间反映本地缓存，不包含真实公网抖动。
- 启动、流式、长列表场景关闭 Live2D；Live2D 场景关闭 `role` 人格模式，避免启动时自动联网生成角色资料污染采样。

## 本次环境

```text
OS        linux 6.18.5 (x64)
CPU       INTEL(R) XEON(R) PLATINUM 8582C · 5 cores
Memory    9.8 GB
Node      v22.23.4
Chrome    157.0.8103.38 (headless=new, SwiftShader)
Viewport  1440×900 @1x
基线提交   cc08018（分支 feat/perf-baseline，工作区含本次新增工具）
生成时间   2026-12-16T08:56:35Z
```

> 这是 headless + SwiftShader 软件渲染环境，且资源全部走 localhost。**表格中的毫秒数不能直接当作 Windows WebView2 的绝对值**；它适合做同机同口径的回归对比，以及 bundle 字节数、DOM 节点数、长任务这类与平台弱相关的指标。Windows 端建议单独生成 `perf/baseline.windows.json`，只在同平台内比较。

## 实测结果

### 1. 首屏 bundle

| 资源 | raw | gzip | brotli |
| --- | ---: | ---: | ---: |
| `index-*.js`（主 chunk） | 862.7 KB | 279.8 KB | 244.2 KB |
| `jsx-runtime-*.js` | 11.1 KB | 3.9 KB | 3.8 KB |
| `rolldown-runtime-*.js` | 0.7 KB | 0.4 KB | 0.4 KB |
| `index-*.css` | 109.2 KB | 19.3 KB | 17.3 KB |
| **首屏合计** | **983.7 KB** | **303.5 KB** | **265.6 KB** |

> 表中 KB 为 KiB（1024 B）；Vite 终端按 kB（1000 B）输出，因此同一个主 chunk 会显示为 883 kB。

首屏模块体积 Top 10（未压缩，`renderedLength`）：

| 模块 | 体积 |
| --- | ---: |
| `react-dom` | 448.0 KB |
| `src/components/AIChat.tsx` | 162.4 KB |
| `@earendil-works/pi-schema` | 93.7 KB |
| `react-router` | 85.4 KB |
| `micromark-core-commonmark` | 59.7 KB |
| `src/lib/live2dCore.ts` | 42.8 KB |
| `@earendil-works/pi-agent-core` | 30.2 KB |
| `property-information` | 26.8 KB |
| `mdast-util-to-markdown` | 23.1 KB |
| `src/components/LocalApiForm.tsx` | 22.3 KB |

按需 chunk 中体积最大的几个：

| chunk | raw | gzip | 加载时机 |
| --- | ---: | ---: | --- |
| `KbBlockEditor-*.js` | 913.0 KB | 268.1 KB | 打开知识库编辑器 |
| `native-*.js` | 419.0 KB | 79.1 KB | Agent 原生工具通道 |
| `display-*.js` | 256.2 KB | 73.1 KB | BlockNote 展示 |
| `KbBlockEditor-*.css` | 246.3 KB | 36.2 KB | 打开知识库编辑器 |
| `pixi-*.js` | 233.3 KB | 63.6 KB | Live2D 首次加载 |
| `AgentPanel-*.js` | 86.6 KB | 24.8 KB | 打开 Agent 面板 |

启动时网络实际传输 393.4 KB：Script 285.3 KB、CSS 19.8 KB、图片/其他 87.1 KB。

### 2. 启动到可交互（空会话，Live2D 关闭，5 次中位数）

| 指标 | 中位数 | p95 |
| --- | ---: | ---: |
| TTFB | 1.7 ms | 1.9 ms |
| FCP / LCP | 132 ms | 152 ms |
| DOMContentLoaded | 83.8 ms | 95.7 ms |
| load | 83.9 ms | 95.9 ms |
| root 挂载 | 99.5 ms | 115.7 ms |
| 输入框可用 | 99.5 ms | 115.7 ms |
| **可交互** | **121.8 ms** | **137.4 ms** |
| 长任务 / TBT | 0 ms | 0 ms |
| CLS | 0 | 0 |
| 空闲帧率 | 60 fps | 60 fps |
| JS 堆 | 2.9 MB | 2.9 MB |

### 3. 长列表（Markdown 全量挂载，3 次中位数）

| 消息数 | 输入框可用 | 可交互 | 长任务 | 最长任务 | DOM 节点 | JS 堆 | 滚动帧率 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 107.3 ms | 128.6 ms | 0 个 / 0 ms | 0 ms | 165 | 2.9 MB | - |
| 200 | 266.7 ms | 366.7 ms | 2 个 / 281 ms | 178 ms | 4,749 | 8.8 MB | 60 fps |
| 1000 | 655.1 ms | **1027.9 ms** | 2 个 / **930 ms** | **567 ms** | **23,149** | 13.8 MB | 58.7 fps |

1000 条消息相对空会话多出约 **899 ms** 可交互时间；FCP 也被推迟到 1064 ms，说明首屏在一次 React commit 里同步挂载了全部消息与 Markdown 解析结果。挂载完成后的滚动很稳（p95 帧 16.8 ms，仅 2 帧掉落），瓶颈不在滚动，而在首次挂载/解析。

### 4. 流式首字（3 次中位数）

| 场景 | 首字 | 服务端首块 | 客户端渲染 | 流时长 | 帧率 | 长任务 | 主线程任务 | DOM 更新次数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| normal（24ms/块×100） | 268.9 ms | 251 ms | 3.2 ms | 2679.7 ms | 60 fps | 0 | 292.4 ms | 100 |
| burst（8ms/块×180） | 265.9 ms | 251 ms | 2.9 ms | 1751.8 ms | 60 fps | 0 | 252.9 ms | 90 |

首字主要来自固定 250 ms 模拟网络；首块到达后客户端仅 3 ms 就渲染出文本。burst 场景服务端发了 180 块，DOM 只更新 90 次，说明现有 `createStreamThrottle` 的合并生效，没有产生长任务或掉帧。

### 5. Live2D（`001_casual`，资源稳定后采样 3s）

| 指标 | 中位数 | 范围 |
| --- | ---: | ---: |
| 帧率 | **22.0 fps** | 20.8–22.6 fps |
| p95 帧间隔 | 50.1 ms | 50.1–66.6 ms |
| 最大帧间隔 | 66.8 ms | 66.8–83.3 ms |
| 3s 内掉帧 | 67 | 63–69 |
| GPU 进程 CPU | **113.0%** | 111.3–113.3% |
| 渲染进程 CPU | 6.5% | 6.1–6.8% |
| 主线程任务时长（3s 内） | 3126.9 ms | 3121.2–3146.2 ms |
| 应用脚本时长（3s 内） | 77.8 ms | 77.6–86.2 ms |
| canvas 创建 | 514.5 ms | 494.7–519.5 ms |
| 最后一个 Live2D 资源 | 1215.8 ms | 892.6–1960.2 ms |
| 资源数量 / 传输量 | 37 个 / 915.1 KB | 固定 |
| Canvas 尺寸 | 396×812 CSS px @1x | 固定 |

结论很明确：**GPU 进程被 SwiftShader 软件光栅化打满（约 113% 单核），主线程也接近满载；应用自身脚本只占 78 ms，不是 JS 计算瓶颈。** 22 fps 是当前无 GPU 沙箱的上限，不能代表 Windows 独显/核显 WebView2 的表现；但“GPU 进程饱和、主线程被渲染循环占用”这一归因可用于后续降级策略验证。

## P0 代码分割结果（2026-12-16 追加）

按目标把 Agent、Markdown、Live2D 运行时与 react-router 从首屏拆出，空会话只请求 `index`、`rolldown-runtime`、`react` 三个 JS 文件。

| 指标 | 拆分前 | 拆分后 | 变化 |
| --- | ---: | ---: | ---: |
| 首屏 JS gzip | 284.1 KB | **192.9 KB** | -32.1% |
| 首屏 JS+CSS gzip | 303.5 KB | **212.2 KB** | -30.1% |
| 主 chunk raw / gzip | 862.7 / 279.8 KB | 569.9 / 189.7 KB | -34.0% / -32.2% |
| 启动到可交互 | 121.8 ms | 98.4 ms | -19.2% |
| 首屏网络传输 | 393.4 KB | 301.9 KB | -23.3% |
| 流式首字 normal | 268.9 ms | 267.5 ms | -0.5% |
| 首字客户端渲染 | 3.2 ms | 4.0 ms | +0.8 ms（噪声级） |
| 1000 条消息可交互 | 1027.9 ms | 981.5 ms | -4.5% |
| 1000 条消息滚动帧率 | 58.7 fps | 58.7 fps | 持平 |
| Live2D 帧率 | 22.0 fps | 21.5 fps | -2.3% |

新增按需 chunk（raw / gzip）：

| chunk | raw | gzip | 触发时机 |
| --- | ---: | ---: | --- |
| `piRunner` | 87.7 KB | 26.2 KB | 首次启用原生工具通道发送 |
| `native`（插件/工具） | 429.1 KB | 82.2 KB | 同上 |
| `FusionMarkdown` + `lib`（Markdown 依赖） | 2.3 + 150.2 KB | 1.2 + 45.8 KB | 存在助手消息或开始流式 |
| `live2dCoreImpl` + `cubism2.es` | 22.8 + 39.7 KB | 8.4 + 12.0 KB | 打开 Live2D 舞台（`pixi` 仍为既有懒加载） |
| `capability` / `checkpoint` / `tagBridge` | 0.6 / 2.1 / 0.5 KB | 0.3 / 1.2 / 0.3 KB | 首次发送 |

`react-router`（首屏约 85 KB rendered）改为 `src/lib/nav.tsx` 的原生 `pushState` + `useSyncExternalStore`，不再进入构建依赖图。实现上：

- Agent：`AIChat` 首次发送时才 `import()` `piRunner` / `piTools` / `checkpoint` / `capability` / `tagBridge`。
- Markdown：`FusionMarkdownLazy` 按需加载；有历史助手消息时在 bootstrap 阶段先拉取再首渲染，避免纯文本二次布局；空会话不请求。
- Live2D：`live2dCore.ts` 变为轻量门面，真实实现移到 `live2dCoreImpl.ts`，只有 `attach` / `loadModel` / TTS 开启时才加载。
- 长列表 1000 条消息仍是全量挂载；`Markdown 就绪` 新口径为 1238.6 ms，长任务 900 ms，与拆分前 930 ms 基本持平。虚拟列表留待下一步。

## 瓶颈定位

1. **长列表首次挂载是当前最明确的用户可感知瓶颈。** 1000 条消息产生 23,149 个 DOM 节点、930 ms 长任务、最长单任务 567 ms；`AIChat.tsx` 在一次渲染中 `messages.map` 全量挂载，每条助手消息都会走 `ReactMarkdown` + 语法高亮。滚动阶段反而稳定，说明应优先做挂载侧优化，而不是滚动侧。
2. **首屏 bundle 里混入了空会话不需要的代码。** 主 chunk 中 `pi-schema` 93.7 KB、`pi-agent-core` 30.2 KB（Agent 工具通道）、`live2dCore` 42.8 KB（Live2D 核心）、Markdown 管线约 150 KB（micromark/mdast/property-information 等），这些在“空会话首屏”都不需要。`react-router` 85.4 KB 也只是为单页路由服务。首屏 gzip 303.5 KB，目前未超预算，但仍有明显下探空间。
3. **知识库编辑器是最大的按需负载。** `KbBlockEditor` 913 KB JS + 246 KB CSS（gzip 后约 304 KB），打开编辑器时一次性拉取，低端设备/弱网下容易造成明显等待。它不影响首屏，但应作为独立加载体验优化对象。
4. **流式渲染已不再是瓶颈。** 首字客户端 3 ms、60 fps、0 长任务；高频块被节流合并（180 块 → 90 次 DOM 更新）。后续不要为了“流式优化”再改渲染路径，重点应放在长会话与工具调用。
5. **Live2D 的瓶颈在光栅化，不在业务 JS。** 软件渲染下 GPU 进程 113% CPU、主线程 3s 内繁忙 3.1s；同时 canvas 396×812、DPR 1。Windows 上若系统缩放 125%/150%，DPR 会升到 1.25/1.5，像素数分别增加 56%/125%，需要单独验证是否仍是 GPU 瓶颈，并确认 `isLowPerfDevice()` 的 4 核/4GB 阈值是否覆盖目标低端机。

## 下一步优化建议

按收益/风险排序，均建议先加测量再改：

1. **消息列表虚拟化或分批挂载（P0）**
   - 目标：1000 条消息可交互从 1028 ms 降到 ≤300 ms，长任务从 930 ms 降到 ≤150 ms。
   - 方案：只渲染可视区 + 上下缓冲；或首帧先渲染最近 N 条，剩余在 `requestIdleCallback`/分片任务中补齐；流式期间保持最后一条直渲染。
   - 验证：`node perf/run.mjs --only longlist --compare perf/baseline.json`，同时看 `domNodes` 与 1000 条滚动帧率不回退。

2. **把 Agent 与 Markdown 管线移出首屏关键路径（P0/P1）** —— 已完成（见 §P0）
   - 目标：首屏 gzip 从 303.5 KB 降到 ≤240 KB。
   - 方案：`piRunner`/`pi-schema` 改为首次发送或打开 Agent 面板时动态 `import()`；`FusionMarkdown` 在无消息的空态延迟加载；`LocalApiForm` 随弹窗懒加载；评估移除 `react-router`（当前只有单页入口）或改用更轻的路由。
   - 预期：Agent 两包约 124 KB（rendered）+ live2dCore 43 KB + Markdown 约 150 KB 中可延迟的部分；实际 gzip 收益需用 `perf:bundle` 复测。
   - 验证：`npm run perf:bundle`，关注 `topInitialModules` 中 `pi-schema` / `pi-agent-core` / `micromark` / `live2dCore` 是否消失。

3. **Live2D 按需加载与降级策略（P1）**
   - `live2dCore` 已在首屏静态引入，但只在 Live2D 开启时需要；可延迟到首次开启或首次打开 Live2D tab。
   - 在 Windows 真机上建立独立基线；若 150% 缩放掉帧，优先将桌面 DPR 上限从 2 降到 1.5，或在 `isLowPerfDevice()` 之外增加“帧率持续低于阈值则降 DPR/限 30fps”的自适应降级。现有低端策略是 4 核/4GB + 30fps，需要真机数据验证阈值。
   - 验证：Windows 上 `--only live2d`，对比 fps、p95 帧、GPU CPU 与 canvas 像素数。

4. **知识库编辑器拆包与加载反馈（P1）**
   - `KbBlockEditor` 913 KB + 246 KB CSS 已是独立 chunk，但 gzip 后仍约 304 KB。可评估 BlockNote 子集导入、编辑器内按功能拆 chunk、打开时先展示骨架/进度。
   - 验证：在 Performance 面板看打开知识库编辑器的 LCP/长任务；用 `perf:bundle` 跟踪该 chunk 体积。

5. **把基线纳入定期回归（P2）**
   - 使用 `.github/workflows/perf.yml`（仅 `workflow_dispatch` 与每周定时，`continue-on-error`），上传 `perf/baseline.ci.json`。
   - 每次优化后手动跑 `npm run perf:compare`，把变化写进 PR；超过预算只报警，不阻塞 `npm run check`。
   - 为 Windows 生成 `perf/baseline.windows.json`（`--label windows --out perf/baseline.windows.json`），跨平台不直接比毫秒。

## 预算与回归

预算定义在 [`perf/lib/budgets.mjs`](../perf/lib/budgets.mjs)，是当前 Linux headless 口径的护栏，超过只在输出中标记 FAIL；加 `--fail-on-budget` 才以非零码退出，CI workflow 使用 `continue-on-error`，不会阻塞现有 `lint/build/test`。

| 预算项 | 阈值 | 拆分后 |
| --- | ---: | ---: |
| 首屏 JS gzip | ≤ 220 KB | 192.9 KB |
| 首屏 JS+CSS gzip | ≤ 240 KB | 212.2 KB |
| 启动到可交互 | ≤ 800 ms | 98.4 ms |
| 启动 TBT | ≤ 200 ms | 0 ms |
| 流式首字（含 250ms 模拟网络） | ≤ 400 ms | 267.5 ms |
| 首字客户端渲染 | ≤ 50 ms | 4.0 ms |
| 高频流首字客户端渲染 | ≤ 50 ms | 3.1 ms |
| 1000 条消息可交互 | ≤ 2500 ms | 981.5 ms |
| 1000 条消息 Markdown 就绪 | ≤ 2500 ms | 1238.6 ms |
| 1000 条消息滚动帧率 | ≥ 50 fps | 58.7 fps |
| Live2D 帧率（SwiftShader 下限） | ≥ 15 fps | 21.5 fps |

## 可复现性说明

- 每个场景重复 3 次（启动 5 次），取中位数、p95、min/max；每个 run 新建浏览器上下文，避免 localStorage/缓存互相影响。
- 测前先跑一次不计入结果的启动预热，预热静态服务 gzip 缓存与 V8；Live2D 额外预热一次代理缓存与模型资源。
- 结果会受 CPU 型号/核心数、是否插电、系统缩放、Chrome 版本、外网代理、Live2D 资源缓存影响。`perf/baseline.json` 的 `env`、`settings`、`git` 字段记录了本次条件，对比时先确认这些字段一致。
- CI（ubuntu-latest + Chrome + SwiftShader）与本地 Windows 的绝对值不同；跨平台只比较 bundle 字节、DOM 节点、长任务次数等结构性指标。
- 已有一次同机重跑校验（`npm run perf:compare -- --skip-build`）：启动 +4.4%、1000 条消息 +3.5%、流式首字 -0.1%、Live2D -4.1%，均在 ±5% 内；超过 ±15% 再视为需要排查的回归。

## 文件

- `perf/run.mjs`：CLI 入口、汇总、预算与对比输出
- `perf/lib/browser.mjs`、`perf/lib/cdp.mjs`：Chrome 启动与 CDP 客户端
- `perf/lib/server.mjs`：静态服务、Live2D 反代、Mock SSE
- `perf/lib/measure.mjs`：页面注入指标、帧/长任务统计
- `perf/lib/scenarios.mjs`：五个场景的测量实现
- `perf/lib/bundle.mjs`：构建与模块体积归因
- `perf/lib/budgets.mjs`：预算定义
- `perf/baseline.json`：本次基线
- `.github/workflows/perf.yml`：可选、非阻塞的定时/手动性能任务
