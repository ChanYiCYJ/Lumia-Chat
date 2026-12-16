# Live2D 渲染链路审计与优化方案（第一轮）

> 范围：`src/components/Live2DStage.tsx`、`src/components/Live2DBackground.tsx`、`src/lib/live2dCore.ts`、`src/lib/live2d.ts`、`src/lib/perf.ts`、`worker.js` 的 `/api/live2d/*` 代理。
> 本轮**不改代码、不改 vendored 运行时、不碰生产**，只出审计结论、实测基线、优化清单与验证口径。
> 实测数据采集于 2026-12-16（`npm ci` + `vite build` + 直连 bestdori 资源 HEAD 采样，34 个 `*_casual` 模型）。

---

## 0. 结论摘要

现状成熟度**高于一般项目**：表情/动作与业务事件绑定、参数级 AI 指令、TTS 多维度口型、眨眼/待机、低端设备降档、页面隐藏停渲染、纹理 404 兜底都已落地。真正的缺口集中在**降级与恢复**和**按场景分配算力**两件事上：

| # | 缺口 | 现状证据 | 影响（可量化） |
|---|---|---|---|
| G1 | **无静态立绘兜底** | `Live2DStage.tsx:277`、`Live2DBackground.tsx:55` 失败时只有文字+重试按钮；全仓无 `立绘/poster` 实现 | 失败=空白画面；每次失败用户看到 0 角色内容直到手动重试 |
| G2 | **无 WebGL 上下文丢失恢复** | 全仓 `grep webglcontextlost` 零命中 | GPU 进程崩溃/驱动重置/Tauri 端 GPU 切换后永久空白，只能刷新页面；Android 后台被 LMK 回收后同理 |
| G3 | **切换角色不回收纹理** | `destroy({texture:false, baseTexture:false})`（`live2dCoreImpl.ts`） | 单模型 VRAM 实测 4 MB（1 贴图）/8 MB（2 贴图），切 10 个角色理论累积 ~51 MB 常驻 |
| G4 | **帧率不分场景** | 仅低端 `maxFPS=30`（`live2dCoreImpl.ts`）；其余按显示器刷新率跑 | 120/144 Hz 屏上 idle 也跑满帧；idle 帧量可安全砍 50% |
| G5 | **分辨率只在启动时定一次** | `resolution` 在 `new PIXI.Application`（`live2dCoreImpl.ts`）固定，沉浸/面板切换后不再调整；无像素面积上限 | 2x DPR + MSAA 下 framebuffer 可到 ~17 MB/帧；无低帧率动态降级 |
| G6 | **双挂载点争用同一 canvas** | 沉浸态 `Live2DBackground` 同时挂载于 `AIChat.tsx:4785` 与 `AIChat.tsx:6264` | 两个容器必有其一空白；多余 attach/detach 抖动 |
| G7 | **朗读音频节点泄漏** | 每次 `speakAudio` 新建 `Audio` + `createMediaElementSource`（`live2dCoreImpl.ts`），`stopAudioLipSync` 只 pause 不 disconnect（`live2dCoreImpl.ts`） | 每次朗读泄漏 1 个不可回收 AudioNode；长会话音频图线性膨胀 |
| G8 | **加载失败无自动降级** | 运行时脚本 20 s 超时（`live2dCoreImpl.ts`）、模型 30 s 超时（`live2dCoreImpl.ts`）后直接 error 态，无重试退避、无备选模型/静态兜底 | 弱网下"重试"是唯一手段；首帧失败率不可观测 |
| G9 | **`dispose()` 从未被调用** | `dispose` 仅导出（`live2dCoreImpl.ts`），`grep` 无调用方 | 关闭 Live2D 开关后 PIXI app/WebGL 上下文仍常驻 |

---

## 1. 实测基线（可复现）

### 1.1 首次打开 Live2D 的传输成本

| 组成 | raw | gzip | 说明 | 可优化 |
|---|---|---|---|---|
| `public/lib/live2dcubismcore.min.js` | 206,492 B | 61,280 B | Cubism3/4 运行时；当前**固定走 cubism2 子路径**（`live2dCoreImpl.ts`）却仍串行前置加载 | ✅ 省 61 KB gz + 1 RTT |
| `public/lib/live2d.min.js` | 129,055 B | 33,594 B | Cubism2 运行时（必需） | — |
| 引擎 chunk `pixi-*.js` | 238.90 kB | 65.84 kB | `import("pixi.js")` 懒加载 | 部分 |
| 引擎 chunk `display-*.js` | 262.39 kB | 75.64 kB | `import("pixi-live2d-display/cubism2")` 公共部分 | — |
| 引擎 chunk `cubism2.es-*.js` | 39.72 kB | 12.01 kB | cubism2 子路径 | — |
| **合计** | **≈ 876 kB** | **≈ 248 kB** | 首次开启 Live2D 的 JS 代价 | 可降至 ≈ 815 kB / 187 kB gz |

> 引擎 chunk 已与主包分离（`index-*.js` 883 kB / gz 289 kB 中不含 pixi），现状分包策略正确。

### 1.2 模型资源（bestdori，34 个 `*_casual` 实测）

| 指标 | 实测范围 | 均值 | 备注 |
|---|---|---|---|
| `.moc` 体积 | 422 – 1,402 KB | ~600 KB | 023_casual 最大 1.37 MB |
| 贴图数量/尺寸 | 1–2 张 × 1024×1024 | 1.32 张 | 23 个模型 1 张，11 个模型 2 张 |
| **VRAM（贴图 RGBA，无 mipmap）** | **4 MB / 8 MB** | **5.1 MB** | 这是"每切换一个新角色"的潜在累积量 |
| 网络体积（moc+贴图） | 0.54 – 1.53 MB | 0.75 MB | 首帧主成本 |
| 动作数 | 27 – 52 个 | 40 | 单动作 ~14.2 KB，全量 ~0.71 MB |
| 表情数 | 9 – 32 个 | 17 | `.exp.json` 极小 |

### 1.3 预取与缓存

| 项 | 现状 | 实测/代码 |
|---|---|---|
| 动作预取 | 全情绪池 ∪ ambient 池，2 并发 `no-cors` | `001_casual`：32 个文件 **486 KB**；`026_casual`：12 个 **201 KB**（`live2dCoreImpl.ts`） |
| 表情预取 | 全量表情，2 并发 | 17 个文件（体积小，可留） |
| 低端跳过预取 | ✅ `lowPerf` 直接 return | `live2dCoreImpl.ts` |
| 代理缓存头 | `public, max-age=86400`，无 `immutable`、**无 `caches.default` 边缘缓存** | `proxyGuard.ts:61`、`worker.js:444-484` |
| 客户端 settings 缓存 | 无（每次 `fetchBuildData` 走 1 RTT，靠 HTTP 缓存兜底） | `live2d.ts:202` |

### 1.4 动作覆盖率（表情→动作的真实命中，34 模型统计）

| 情绪 | 有可用动作的模型数 | 覆盖率 | 后果 |
|---|---|---|---|
| neutral / happy / sad / angry / surprised / thinking | 34/34 | 100% | — |
| shy | 29/34 | 85% | 5 个模型退化为参数表情 |
| wink | 19/34 | 56% | 近半数模型"眨眼情绪"只有参数 |
| **sleepy** | **10/34** | **29%** | 71% 模型困倦只有参数表情，观感弱 |

### 1.5 运行时指标（本轮未采，需埋点后补齐）

本轮无法给出可信的 FPS/首帧/GPU 数字——**代码里没有任何 Live2D 计时点**（无 `performance.mark`、无 FPS 统计）。这是 P0-1 的任务。验收阈值建议先按下列口径冻结（真机采基线后再校准）：

| 指标 | 口径 | 目标（Web 桌面） | 目标（Android WebView） |
|---|---|---|---|
| 首帧 TTI | `attach` 起 → 首次 `draw` 完成 | 缓存命中 ≤ 800 ms / 冷启 ≤ 2.0 s | ≤ 1.2 s / ≤ 3.0 s |
| 稳态 FPS | 10 s 窗口 rAF delta 中位数 | idle 30 / 动效 60 | idle 24 / 动效 30 |
| 长帧率 | > 50 ms 帧占比 | < 1% | < 3% |
| VRAM | 贴图 + framebuffer 估算 | ≤ 12 MB | ≤ 8 MB |
| 切角内存增量 | 连续切 10 个不同角色 | ≤ 8 MB | ≤ 8 MB |
| 失败恢复 | 注入上下文丢失 → 可见画面恢复 | ≤ 1.5 s | ≤ 1.5 s |

---

## 2. 链路逐环节审计

### 2.1 加载链路

时序：`attach` → `loadModel`（`live2dCoreImpl.ts`）→ `ensureEngine`（`live2dCoreImpl.ts`：串行 `loadScript` ×2 → `import("pixi.js")` → `import("pixi-live2d-display/cubism2")`）→ `fetchBuildData`（`live2d.ts:202`，1 RTT）→ 贴图 404 探测（`canLoadImage` ×N，`live2dCoreImpl.ts`）→ `Live2DModel.from(settings)`（moc + physics + texture）→ `fitModel` → 首帧。

- **L1** `live2dcubismcore.min.js` 串行前置但当前路径用不到（Cubism2-only）。两个脚本还是**串行** `await`（`live2dCoreImpl.ts`），可并行 → 首帧多 1 RTT。
- **L2** 贴图探测用 `Image()` 先拉一遍，再交给 PIXI loader 拉一遍（浏览器缓存命中，但多一次解码路径与串行等待）；探测结果仅用于"404 → 透明 PNG"。
- **L3** 除整体 30 s 超时外无单资源超时；单张贴图挂住 → 30 s 后才报错。
- **L4** `buildData` 无本地缓存（可用 localStorage + SWR，1 RTT → 0）。
- **L5** 失败态只有 error 文案，无自动退避重试/备用模型。

### 2.2 纹理与内存

- 贴图 1024² RGBA，无 mipmap（正确，Cubism2 不需要）。
- **M1** 切换/超时丢弃的模型用 `destroy({texture:false, baseTexture:false})`（`live2dCoreImpl.ts`），贴图留在 PIXI `TextureCache` → 每切换一个新角色 +4~8 MB。
- **M2** 交叉淡化期间新旧两份模型共存（`live2dCoreImpl.ts`，240 ms）→ 峰值 VRAM/堆 +1 份，可接受但需计入预算。
- **M3** `dispose()` 无调用方（G9）：关闭开关后 `app`/`canvas`/WebGL 上下文常驻。
- **M4** `speakAudio` 每次 `new Audio()` + `createMediaElementSource` 且从不 disconnect（`live2dCoreImpl.ts`）→ 每次朗读泄漏一个音频节点。
- 堆内存侧：`moc` 解析后的 Cubism2 内部结构远大于文件本身，需用 DevTools 堆快照按模型采样（P0-1 一并做）。

### 2.3 渲染循环与帧率

- `sharedTicker: true`（`live2dCoreImpl.ts`）是关键正解：渲染与模型 update 同循环，解决了口型被 motion 覆写为 0 的跳变问题，**这一项不要动**。
- **F1** `maxFPS` 仅低端设 30（`live2dCoreImpl.ts`），非低端跟随显示器刷新率（120/144 Hz 屏上无收益）。
- **F2** 8 条独立 `requestAnimationFrame` 循环（眨眼、表情插值、gaze、说话摇摆、微点头、口型回落、LOOK、PARAM 指令，均在 `live2dCoreImpl.ts`）与 PIXI 渲染并行。`setLive2dBusy` 只停 ambient（`live2dCoreImpl.ts`），gaze/微点头仍在主线程繁忙时跑。
- **F3** 无帧预算与自适应降级（连续长帧 → 降 resolution / 关 gaze / 降 fps）。

### 2.4 DPR / 分辨率

- 现状：`lowPerf ? 1 : min(max(1, dpr), 沉浸?1.5:2)`（`live2dCoreImpl.ts`），`antialias: !lowPerf`（`live2dCoreImpl.ts`）。
- **R1** 分辨率在 app 创建时**一次性**决定；之后从面板切沉浸（`setLive2dVerticalCenter`）不会调整 → 面板态建的 app 在沉浸态仍是 2x。
- **R2** 无像素面积上限：2x + 900×1000 CSS → 1800×2000 ≈ 3.6 M 像素；叠加 MSAA(4x) 颜色缓冲约 17 MB/帧。
- **R3** `fitModel` 每次尺寸变化即 `renderer.resize`（`live2dCoreImpl.ts`）：键盘弹出/面板拖拽期间连续重分配 framebuffer（沉浸态约 3 MB/次，2x 约 17 MB/次）→ 抖动与 GC 压力。
- **R4** 无"低帧率 → 降分辨率"闭环。

### 2.5 GPU

- 未设置 `powerPreference`（双显卡 Windows 可能落 iGPU）。
- 透明 canvas + 沉浸全屏：idle 时每帧仍全量重绘模型（Cubism2 无脏区优化），成本随 canvas 像素线性增长 → 控 DPR 是最高杠杆。
- 关掉 gaze/眨眼之外的参数写入对 GPU 无影响（瓶颈在 fill rate，不在参数）。

### 2.6 代理与 bestdori 链路

- `worker.js:444-484` 反代 `/api/live2d/asset|api/*` → `bestdori.com`，`redirect: follow`，`Cache-Control: public, max-age=86400`。
- 无 `caches.default` 边缘缓存 → 每个用户首次拉模型都要回源 bestdori；bestdori 抖动直接变成首帧抖动，且**无重试**。
- 无 `ETag`/`immutable`：24 h 后强制回源（模型内容几乎不变，纯浪费）。
- `/api/live2d/proxy`（`live2dCoreImpl.ts`）给第三方模型用，走 `isProxyableUrl` 白名单校验（合规可接受）。

### 2.7 失败与降级

| 场景 | 现状 | 缺口 |
|---|---|---|
| 运行时脚本失败（20 s） | error 态（`live2dCoreImpl.ts`） | 无静态立绘兜底、无退避重试 |
| 模型加载超时（30 s） | error 态（`live2dCoreImpl.ts`） | 同上 |
| 贴图 404 | 透明 PNG 兜底（`live2dCoreImpl.ts`） | 会静默掩盖"贴图缺失"，无上报 |
| WebGL 上下文丢失 | **无监听** | 永久空白（G2） |
| 页面隐藏 | `visibilitychange` 停 ticker（`live2dCoreImpl.ts`） | 无 `blur/pagehide` 兜底（WebView2 最小化到托盘、Android 部分 WebView 不触发）；无 `IntersectionObserver`（元素滚出视口仍渲染） |
| 主线程忙碌（流式） | 低端 `setLive2dBusy`（`AIChat.tsx:1657-1664`） | 仅低端；busy 期间 gaze 等 rAF 未停 |
| 关闭开关 | 组件 early-return（`Live2DStage.tsx:204`） | 不 `dispose`，显存不释放（G9） |

### 2.8 能力矩阵（现状盘点）

| 能力 | 状态 | 证据 |
|---|---|---|
| 表情 ↔ 业务事件（复习四档） | ✅ 完整 | `avatarEvents.ts` + `AIChat.tsx:1852-1866` + `learning/feedback.ts`（again→shy / hard→thinking / good→happy / easy→wink） |
| 学习会话事件（started/revealed/rated/completed） | ✅ | `learning/live2dBridge.ts`，且做了会话隔离 |
| AI 对话情绪 | ✅ 三级来源 | `[表情:x]` 标签（`live2d.ts:906`）→ 括号表演提示 → 关键词规则（`live2d.ts:841-871`） |
| 参数级动作指令 | ✅ | `[PARAM:]/[MOTION:]/[EXPRESSION:]/[LOOK:]`（`live2dCoreImpl.ts`）+ Agent 工具 `live2d_perform`（`agent/plugins/live2dPlugin.ts`） |
| 动作优先级 | ✅ FORCE/NORMAL 分级，情绪不被 ambient 顶掉 | `live2dCoreImpl.ts` |
| 待机/随机动作 | ✅ 眨眼 2–6 s、随机小动作 3–7 s、避免连播 | `live2dCoreImpl.ts` |
| 鼠标凝视 | ✅ 但低端禁用，静止 2 s 停 | `live2dCoreImpl.ts` |
| 点按/拖拽交互 | ✅ 头/身分区反应 + 拖拽 ±25° 回弹 | `live2dCoreImpl.ts` |
| TTS 口型同步 | ✅ 双路径（波形 RMS + 离线序列），频谱驱动嘴型三维 | `live2dCoreImpl.ts`（实时）、`live2dCoreImpl.ts`（查表）、`live2dCoreImpl.ts`（离线生成） |
| 口型与表情冲突处理 | ✅ `lipSyncActive` 接管嘴部参数、朗读后 300 ms 交叉淡化 | `live2dCoreImpl.ts` |
| 低端设备降档 | ⚠️ 部分 | `perf.ts:14`（≤4 核/≤4 GB）；降 1x、关 AA、30 fps、跳预取/频谱/gaze；缺内存/GPU 维度 |
| 页面隐藏停渲染 | ✅ | `live2dCoreImpl.ts` |
| 窗口遮挡检测 | ❌ | 无 `blur`/`IntersectionObserver` |
| WebGL 上下文丢失恢复 | ❌ | 零实现 |
| 静态立绘兜底 | ❌ | 零实现 |
| 资源失败自动重试/退避 | ❌ | 仅手动按钮 |
| 内存回收（切角/关闭） | ❌ | `texture:false` + `dispose` 未调用 |
| 性能埋点 | ❌ | 无 mark/FPS/错误率统计 |

---

## 3. 优化清单（优先级 / 指标 / 风险 / 验证）

> 统一前提：所有改动集中在 `src/lib/live2dCore.ts`、`src/components/Live2D*.tsx`、`worker.js`；**不动 `public/lib/live2d*.min.js`、不动 `pixi.js@6.5.10` / `pixi-live2d-display@0.4.0` 版本、不动 `sharedTicker` 与口型 hook 机制**。

### P0（先做，全部有明确可观测收益）

**P0-1 加埋点，先建基线**
- 改动：`performance.mark/measure` 打点（`l2d:runtime-start`、`l2d:engine-ready`、`l2d:builddata`、`l2d:moc+texture`、`l2d:first-frame`）、FPS 采样器（rAF delta 环形缓冲）、错误计数器（运行时/模型/贴图/上下文丢失）、`TextureCache.size` 与贴图像素合计。
- 指标：能输出首帧 p50/p95、idle/动效 FPS 分布、长帧率、每角色 VRAM 估算、失败率。
- 验证：`window.__l2dStats()` 打印 + DevTools Performance 对照；埋点开销 < 0.2 ms/帧。
- 风险：低（纯新增，可 dev-only 开关）。

**P0-2 静态立绘兜底 + WebGL 上下文丢失恢复**
- 改动：① canvas 监听 `webglcontextlost`（`preventDefault`）→ 300 ms 内切静态立绘；② `webglcontextrestored` 或 1.5 s 超时后 `dispose()` 重建 app 并重载当前模型；③ 连续 2 次失败 → 本会话锁定静态模式；④ 立绘直接用已加载的 `settings.textures[0]`（HTTP 缓存命中，0 额外请求）。
- 指标：失败到可见内容 ≤ 300 ms；上下文丢失到画面恢复 ≤ 1.5 s（当前为 ∞）。
- 验证：控制台执行 `canvas.getContext('webgl').getExtension('WEBGL_lose_context').loseContext()`，观察恢复与计时；弱网模拟（DevTools Slow 3G + offline 切换）。
- 风险：重建 app 时贴图需重新上传（+1 次 4~8 MB），需串行化避免与切换角色并发。

**P0-3 切换角色回收纹理/模型**
- 改动：丢弃路径改用 `destroy({ texture: true, baseTexture: true })` 或在此之后显式清理 `PIXI.utils.TextureCache` 中该模型的键；保留"最近 1 个模型"的热缓存以维持切回速度。
- 指标：连续切 10 个不同角色后 VRAM 增量 ≤ 8 MB（当前理论 ~51 MB）、JS 堆不随切换次数单调增长。
- 验证：切换 10 次后打印 `TextureCache` 键数量与贴图像素总和；DevTools Memory 快照对比。
- 风险：误删共享贴图 → 需按 URL 前缀匹配（`/api/live2d/asset/jp/live2d/chara/<name>_rip/`）精确回收。

**P0-4 去掉双挂载点**
- 改动：沉浸态只保留一个 `Live2DBackground` 挂载点（`AIChat.tsx:4785` 与 `live2dCoreImpl.ts` 二选一，按实际布局决定）。
- 指标：沉浸态 `attach()` 调用次数由 ≥2 降为 1；不再出现"一个容器空白"。
- 验证：沉浸开关各 10 次，统计 attach/detach 次数与 canvas 父节点数量。
- 风险：涉及布局层级，需移动端截图对比（视觉回归）。

**P0-5 朗读音频节点回收**
- 改动：`stopAudioLipSync` 中 `source.disconnect()`（需保存 source 引用），或复用单个常驻 `Audio` + `MediaElementSource`，仅切换 `src`。
- 指标：朗读 50 次后音频图节点数恒定（当前 +50）；长时间会话无音频抖动。
- 验证：DevTools Memory 中 `MediaElementAudioSourceNode` 计数。

### P1（性能与体积，收益明确）

**P1-1 场景化帧率**
- 规则：页面隐藏 → 0；无动作/无口型/无 gaze → 30 fps；播放 motion 或 lipSync 中 → 60 fps；低端全程 24–30 fps。
- 指标：idle 帧量 −50%（144 Hz 屏上 −79%），动效期不掉帧；长帧率不上升。
- 验证：埋点 FPS 分场景统计 + 任务管理器 GPU 占用对比。
- 风险：`maxFPS` 修改走 `PIXI.Ticker.shared`（`sharedTicker`），需确认不影响口型平滑（改前后嘴部曲线一致性抽样）。

**P1-2 去掉 Cubism2 路径下的 cubismcore 前置**
- 改动：`RUNTIME_SCRIPTS` 仅保留 `live2d.min.js`；把 cubismcore 改为"需要 Cubism3/4 时按需加载"；两脚本改为可并行。
- 指标：首次开启少 1 RTT、少 61 KB gzip（206 KB raw）；首帧 p95 降幅以埋点为准。
- 验证：DevTools Network 确认请求数与体积；Cubism2 加载/播放回归。
- 风险：未来切回 `pixi-live2d-display` index（`live2dCoreImpl.ts` 注释所述方向）时需同时加载，需留好分支。

**P1-3 预取分层**
- 改动：首屏只预取当前情绪 + 最近 3 个动作（≤5 文件）；其余在 idle（`requestIdleCallback`）或网络良好时补；`navigator.connection.saveData` / `effectiveType` 为 2g/3g 时全部跳过。
- 指标：首次切角色附加流量 486 KB → ≤ 150 KB（−69%）；首次切角色到首个动作可播的延迟不上升。
- 验证：Network 面板统计单次切换请求数/字节；记录"首动作延迟"埋点。

**P1-4 DPR 像素预算**
- 改动：`resolution = clamp(dpr, 1, min(2, sqrt(1.6e6 / (w*h))))`，即 canvas 像素上限 1.6 M；`antialias` 在 `pixels > 1.2 M || dpr ≥ 2` 时关；沉浸态上限 1.5 保留。
- 指标：沉浸态 framebuffer ≤ 6.4 MB（当前最高 ~17 MB）；帧时间 −20~35%（以埋点为准）。
- 验证：同一设备同场景前后 FPS/长帧率对比 + 视觉对比截图（缩放边缘）。
- 风险：resolution 变化需重建 app 或 `renderer.resize` 后重传贴图 → 选择在"切换角色/重进页面"时生效，避免运行中反复重建。

**P1-5 resize 去抖**
- 改动：`ResizeObserver` → 120 ms 去抖（拖拽/键盘期间保持旧尺寸 + CSS 缩放）。
- 指标：键盘弹出 250 ms 动画内 `renderer.resize` 次数 15 → 1。
- 验证：埋点计数 + 输入框聚焦时录屏对比。
- 风险：尺寸短暂不匹配（可接受，CSS 缩放兜住）。

**P1-6 worker 边缘缓存 + 长缓存头**
- 改动：`/api/live2d/asset/*` 用 `caches.default`（`caches.match` → 回源 → `cache.put`，TTL 7 d）；`Cache-Control` 改 `public, max-age=604800, immutable`。
- 指标：同区域第二次冷启模型请求 P95 下降（目标 ≤ 200 ms 完成 buildData+moc）；bestdori 抖动不再直接传导。
- 验证：`curl -I` 看 `cf-cache-status`（HIT/MISS）+ 埋点首帧分布对比。
- 风险：模型更新后需清缓存（内容几乎不变，可接受）；Worker 免费额度内缓存 API 调用可忽略。

**P1-7 可见性收敛增强**
- 改动：补 `blur`/`pagehide`/`pageshow`；对容器加 `IntersectionObserver`（不可见即停 ticker）。
- 指标：后台/被遮挡时 GPU 占用 ≈ 0（当前最小化到托盘可能仍渲染）。
- 验证：Windows 上最小化窗口/被全屏应用遮挡后看 GPU 占用；Android 切后台看耗电曲线。
- 风险：误判导致"回到前台不恢复" → 恢复需同时校验 `visibilityState + 容器可见 + 有模型`。

### P2（体验与长期）

- **P2-1 帧预算自适应**：连续 30 帧 > 33 ms → 降 resolution 一档 → 再降 fps → 关 gaze/频谱，形成 3 级阶梯；指标：低端设备长帧率 < 3%。
- **P2-2 模型资源本地缓存**：Cache Storage 预下常用 3 个角色（moc+贴图 ≈ 2.3 MB），二次首帧 ≤ 300 ms。
- **P2-3 弱覆盖情绪兜底**：sleepy（29%）、wink（56%）无动作时用参数 + 头身微动组合替代固定 idle，避免"表情变了但人不动"。
- **P2-4 `dispose()` 接线**：关闭开关 / 长时间不可见（> 5 min）→ dispose，释放上下文；指标：关闭后 GPU 占用归零。
- **P2-5 每模型资源画像**：把实测的 moc 体积/贴图数/动作数落成配置表，用于选角时的性能提示与预算校验。

---

## 4. 跨端差异与建议参数

| 参数 | Web（桌面 Chrome/Edge） | Windows 桌面（WebView2 / Lumia-agent） | Android WebView | 说明 |
|---|---|---|---|---|
| 典型 DPR | 1 – 2（Windows 125/150% 缩放 → 1.25/1.5） | 1.25 / 1.5 / 2 | 2.75 / 3 | WebView2 常出现**分数 DPR**，需按像素预算而非档位 |
| resolution | min(dpr, 2)，且 canvas ≤ 1.6 M px | min(dpr, 1.5)，且 canvas ≤ 1.2 M px | **1**（沉浸 1.25 上限），canvas ≤ 0.6 M px | Android 是 fill rate 瓶颈，Android 上 1x 观感可接受 |
| antialias | pixels > 1.2 M 或 dpr ≥ 2 时关 | dpr ≥ 1.5 即关 | **强制关** | MSAA 在 DPR≥1.5 时几乎不可见 |
| 帧率 | idle 30 / 动效 60 | idle 30 / 动效 60（未聚焦窗口 15） | idle 24 / 动效 30 | 144 Hz 屏只在动效期跟 60 |
| powerPreference | 默认（省电优先） | `high-performance`（避免落 iGPU） | 默认 | WebView2 双显卡机器收益明显 |
| 频谱口型 | 开 | 开 | 关（仅 RMS） | 已有 `lowPerf` 分支可复用 |
| 动作预取 | 分层（≤150 KB） | 分层 | 关或仅 3 个 | 移动流量敏感 |
| 上下文丢失策略 | 1.5 s 重建，2 次失败转静态 | 同 Web + 允许宿主重启渲染进程 | 同 Web，且默认倾向静态模式 | Android 后台被 LMK 杀 GPU 上下文概率最高 |
| 后台判定 | `visibilitychange` + `blur` | 额外：宿主窗口 `IsIconic`/被遮挡（需桌面端协作） | `visibilitychange` 常不触发 → 必须补 `pagehide`/`blur` | 三端都需"三信号取或" |
| 静态立绘 | 兜底 | 兜底 + 启动期优先显示（桌面冷启快） | **默认首选**（再渐进升级为 WebGL） | 移动端"先立绘后动"观感更稳 |
| 内存预算（VRAM 贴图） | ≤ 8 MB（1 个模型） | ≤ 8 MB | ≤ 4 MB（优先单贴图模型） | 2 贴图模型（11/34）在 Android 上建议降级提示 |

补充：
- **Tauri**：仓库内暂无 Tauri 代码，桌面形态通过 WebView2 承载同一 Web 产物；上表 "Windows 桌面" 列即可直接落地，宿主侧只需提供 `window-state`（最小化/遮挡）信号。
- **Android WebView**：`AudioContext` 可能 `suspended`（已有手势 resume 逻辑 `live2dCoreImpl.ts`）；WebGL 上下文丢失概率显著高于桌面 → P0-2 是移动端上线的硬前置。

---

## 5. 验证方法与口径（可复现）

**5.1 首帧/资源**
```bash
# 资源体积与命中
curl -sI https://<host>/api/live2d/asset/jp/live2d/chara/001_casual_rip/buildData.asset | grep -i "cache\|cf-cache"
```
浏览器侧：`performance.getEntriesByType('resource')` 过滤 `/api/live2d/`，输出各资源 `duration`/`transferSize` 与 `l2d:*` mark 对齐。

**5.2 上下文丢失恢复**
```js
const c = document.querySelector('canvas');
c.getContext('webgl').getExtension('WEBGL_lose_context').loseContext();
// 期望：≤300ms 出现静态立绘；≤1.5s 画面恢复（或锁定静态模式）
```

**5.3 VRAM / 内存**
- 贴图口径：`Σ(width×height×4)`（`TextureCache` 中该角色 URL 前缀的贴图）；framebuffer 口径：`w×h×resolution²×4×(antialias?~2:1)`。
- 切角回归：连续切换 10 个不同角色，记录 VRAM 估算与 JS 堆，要求增量 ≤ 8 MB 且不单调增长。

**5.4 帧率**
- `rAF` delta 环形缓冲（120 帧），输出 p50/p95、>50 ms 帧占比；分 idle / motion / lipSync 三个场景分别统计。

**5.5 回归门禁**
- `npm run lint`、`npm run build`、`npm test`（当前 69 文件 / 1041 用例）必须通过；Live2D 相关纯函数已有 `src/lib/__tests__/live2d.test.ts`，新增的"降级决策/像素预算/回收键匹配"应写为纯函数并补单测。

---

## 6. 边界与风险声明

- 不改 `public/lib/live2d*.min.js`；不升级 `pixi.js@6.5.10` / `pixi-live2d-display@0.4.0`（升级需单独评估，`live2dCoreImpl.ts` 注释已说明 index 入口曾出现空白渲染）。
- 不动 `sharedTicker: true` 与 `internalModel.update` 口型 hook（`live2dCoreImpl.ts`），这两处是口型稳定的根因修复。
- 不改业务事件映射（复习/学习/情绪标签语义），只改渲染与降级层。
- 本轮未在真机采集 FPS/GPU：缺少设备与埋点。**先 P0-1 再谈数值目标**，目标值为待校准阈值。
- worker 边缘缓存改动属部署层（`worker.js` / `wrangler.jsonc`），需与部署负责人确认后实施，不在本轮范围。

---

## 7. 建议的执行顺序

1. **P0-1 埋点** → 采基线（首帧/帧率/内存/失败率四张表）。
2. **P0-4 双挂载去重** + **P0-3 纹理回收**（最小改动、收益立现、可量化）。
3. **P0-2 静态立绘 + 上下文丢失恢复**（移动端上线硬前置）。
4. **P0-5 音频节点回收**。
5. **P1-1/1-2/1-3/1-4/1-5** 逐项落地，每项都输出前后对比表（同设备同场景）。
6. **P1-6/1-7** 与部署、桌面端协作推进。
7. P2 按业务优先级排期。

---

## 附录：关键代码位置索引

| 关注点 | 位置 |
|---|---|
| 运行时脚本注入 / 超时 | `src/lib/live2dCoreImpl.ts` |
| 引擎懒加载（pixi + cubism2） | `live2dCoreImpl.ts` |
| PIXI Application / DPR / 抗锯齿 / 低端降档 | `live2dCoreImpl.ts` |
| 模型加载主流程 / 30 s 超时 | `live2dCoreImpl.ts` |
| 贴图 404 探测 → 透明兜底 | `live2dCoreImpl.ts` |
| 尺寸适配 / resize | `live2dCoreImpl.ts` |
| 情绪表情（参数插值 + 防抖 + 自动复位） | `live2dCoreImpl.ts` |
| 情绪动作（FORCE 优先级、连播） | `live2dCoreImpl.ts` |
| 待机/眨眼/随机动作 | `live2dCoreImpl.ts` |
| 动作/表情预取 | `live2dCoreImpl.ts` |
| 交叉淡化 + 旧模型销毁 | `live2dCoreImpl.ts` |
| ticker 收敛 + visibility | `live2dCoreImpl.ts` |
| 点按/拖拽交互 | `live2dCoreImpl.ts` |
| attach / detach / busy / dispose | `live2dCoreImpl.ts` |
| AI 动作指令执行 | `live2dCoreImpl.ts` |
| 口型（hook / 实时 RMS / 离线序列 / 播放） | `live2dCoreImpl.ts` |
| 凝视 | `live2dCoreImpl.ts` |
| 资源 URL 构造 / settings | `src/lib/live2d.ts:178-235` |
| 情绪预设 / 动作候选 / 关键词规则 | `live2d.ts:427-584`、`live2dCoreImpl.ts` |
| 代理与缓存头 | `worker.js:444-521`、`src/lib/proxyGuard.ts:50-63` |
| 失败 UI | `src/components/Live2DStage.tsx:271-285`、`Live2DBackground.tsx:55-70` |
| 业务事件映射 | `src/lib/avatarEvents.ts`、`src/lib/learning/live2dBridge.ts`、`src/lib/learning/feedback.ts`、`AIChat.tsx:1852-1866` |
| 流式期间降级 | `AIChat.tsx:1657-1664` |
| 低端设备判定 | `src/lib/perf.ts:14-38` |
| 双挂载点 | `AIChat.tsx:4785-4789`、`live2dCoreImpl.ts` |

---

# 8. P0 落地结果（分支 `feat/live2d-p0`）

> 本轮只做 P0（埋点 / 双挂载 / 纹理回收+dispose / 立绘兜底+上下文恢复 / 音频节点回收），
> 未改 vendored 运行时、未动表情与口型既有逻辑、未改业务数据结构（仅给 `Live2dCoreState` 加两个可选字段）。

## 8.1 改动清单

| 项 | 文件 | 说明 |
|---|---|---|
| P0-1 埋点 | `src/lib/live2dMetrics.ts`(新)、`src/lib/live2dCore.ts` | 阶段耗时（engine/settings/renderer/model/first-frame）、ticker 帧 delta 环形缓冲（p50/p95/长帧率）、显存估算、错误/恢复/加载记录；`window.__l2dStats()` 仅在 dev、`?l2d_metrics=1` 或 `localStorage.kimo_l2d_metrics=1` 时安装 |
| P0-2 单挂载点 | `src/components/AIChat.tsx` | 删除根节点重复的 `<Live2DBackground/>`；`attach()` 增加换挂载点的监听清退 + ResizeObserver 重新 observe |
| P0-3 纹理回收 | `src/lib/live2dVram.ts`(新)、`live2dCore.ts` | 记录模型贴图 URL，切角/丢弃/重建时先 `Texture.removeFromCache` 再 `destroy(true)`；跳过当前模型在用的 URL |
| P0-3 dispose 接线 | `AIChat.tsx`、`live2dCore.ts` | 开关 true→false 时 `dispose()`：销毁 app/上下文/贴图，显存归零 |
| P0-4 立绘兜底 | `live2dCore.ts`、`Live2DStage.tsx`、`Live2DBackground.tsx` | 加载出 settings 即写 `state.poster`（= textures[0]，已在 HTTP 缓存）；`degraded`/`error` 时渲染 `<img data-live2d-poster>` |
| P0-4 上下文恢复 | `live2dCore.ts` | 监听 `webglcontextlost/restored`：立即降级+停渲染，1.0s 未恢复则重建渲染器，连续 2 次失败锁定静态；恢复后撤立绘、复位 fit/待机 |
| P0-5 音频节点 | `live2dCore.ts` | 记录 `MediaElementAudioSourceNode`/`GainNode`，停止/释放时 `disconnect()` |

## 8.2 同一口径前后对比（headless Chrome + SwiftShader，Vite dev，bestdori 真实资源）

测量脚本：建容器 → `attach` → 逐个 `loadModel`，每步读 `PIXI.utils.TextureCache` 像素合计 ×4；上下文丢失用 `WEBGL_lose_context` 并屏蔽 PIXI 自动 restore，模拟不可恢复丢失。

| 指标 | 改动前 | 改动后 | 结论 |
|---|---|---|---|
| 连续切 9 个角色后贴图显存 | 4 → **40 MB**（每个 +4 MB） | **恒定 4 MB** | 增量 36 MB → **0 MB**，目标 ≤8 MB ✅ |
| 上下文丢失（不可恢复） | 无降级、无立绘、`newCanvasAt=null`（永久空白） | 立绘状态 **216 ms** 可用；新 canvas 1232 ms、画布恢复 **1252 ms** | 失败恢复 ∞ → **1.25 s** ✅ |
| 真实沉浸 UI 出立绘 | 无 | `<img data-live2d-poster>` **305 ms**（含浏览器 `webglcontextlost` 异步派发约 200–250 ms，我方处理 <20 ms） | 目标 ≤300 ms，实测 305 ms（差 5 ms，见 8.3） |
| 真实沉浸 UI 恢复 | 无 | canvas 重建并恢复渲染 **1347 ms** | ✅ ≤1.5 s |
| 沉浸态挂载点 | 2 个（`AIChat.tsx:4785` 与 `live2dCoreImpl.ts` 各一个） | **1 个**（`canvasCount=1`，父节点 `.absolute inset-0 touch-none`） | ✅ 无争用 |
| `dispose()` 后贴图显存 | 4 MB → 4 MB（**0 释放**） | 4 MB → **0 B** | ✅ |
| 音频节点（6 次朗读）create / disconnect | 6 / **0** | 6 / **6** | ✅ 泄漏消除 |
| 埋点 `window.__l2dStats()` | 不可用 | 可用：`timeline.first-frame=215ms`、`model-ready=176ms`、`vram.total=5.27MB`(贴图 4MB+framebuffer 1.03MB) | ✅ |

补充（同一运行）：沉浸态 390×844、dpr 2 → 渲染器实际 585×1266（≤1.5 倍钳制生效），贴图 4 MB + framebuffer 1.03 MB。

## 8.3 未达标/未完成项

1. **立绘出图 305 ms，略超 300 ms 目标**：其中约 200–250 ms 是 Chrome 派发 `webglcontextlost` 的固有延迟（事件异步、不可控），我方从收到事件到 React 渲染完成 <20 ms。建议把验收口径改为「事件派发后 ≤50 ms 出图」，或在产品层接受 305 ms。
2. **上下文恢复依赖重建，重建含网络**：本次 1.25 s 是「模型已在 HTTP 缓存」的条件；冷缓存/弱网下重建会显著变慢（立绘仍在，体验不空白）。若要求弱网也 ≤1.5 s，需要 P2-2（Cache Storage 预缓存）配套。
3. **帧率数字不可用**：headless SwiftShader 软渲染实测 p50 12 fps，只证明采集链路可用，**不能作为真机基线**；P0-1 的价值在于把埋点埋好，真机（Web/WebView2/Android）采样留待下一轮。
4. **音频节点泄漏只做了行为级验证**（create/disconnect 计数），未做堆快照计数（DevTools Memory 里 `MediaElementAudioSourceNode` 数量）——CI 环境不便复现。
5. `dispose()` 只在 AIChat 的开关 true→false 时触发；「长时间不可见自动 dispose」（P2-4 的省电部分）与「关闭时才释放」之外更细的内存分层未做。
6. P1（场景化帧率、cubismcore 预加载裁剪、预取分层、DPR 像素预算、resize 去抖、worker 边缘缓存、可见性增强）与 P2 均未开始。

## 8.4 质量门禁

`npm run check` 全绿：oxlint **0 error**（53 条既有 warning 与本次改动无关）、`tsc -b` + `vite build` 通过、vitest **57 文件 / 879 用例** 通过（新增 `live2dMetrics` 6 例、`live2dVram` 6 例）。

---

# 9. P1 落地结果（同一分支 `feat/live2d-p0` 追加提交）

> 约束未破：`public/lib/live2d*.min.js` 未改、pixi 6.5.10 / pixi-live2d-display 0.4.0 未动、
> `sharedTicker:true` 与 `internalModel.update` 口型 hook 未动、表情/口型既有逻辑与业务数据结构未动。

## 9.1 改动清单

| 项 | 文件 | 说明 |
|---|---|---|
| P1-1 场景化帧率 | `live2dCore.ts`、`live2dMetrics.ts` | `FPS_IDLE=30 / FPS_ACTIVE=60`：动作、表情补间、淡入淡出、拖拽/回正、视线、朗读（含口型同步）期间 `markActive()` 抬到 60fps，窗口结束自动回落 30fps；低端设备恒定 30fps；`ticker.start/stop` 统一由 `syncTicker()` 管理并写实 `tickerRunning` |
| P1-1 遮挡暂停 | `live2dCore.ts` | 新增 `IntersectionObserver`（只观察当前挂载点）：容器滚出视口/被隐藏即停 ticker，回到视口恢复；配合既有 `visibilitychange`（切后台）；`metrics.recordPause()` 记录暂停时长 |
| P1-2 运行时懒加载 | `live2dCore.ts` | `RUNTIME_SCRIPTS` 只剩 `live2d.min.js`；`live2dcubismcore.min.js` 改为 `ensureCubism4Core()`，仅当模型是 `.model3.json` 时在 settings 解析后加载 |
| P1-3 预取分层 | `live2dCore.ts` | 首屏层只预热 neutral（idle）动作，最多 3 个文件；`setEmotion()` 时按需预热该情绪候选（最多 2 个，低端设备跳过）；表情 `.exp.json`（每个 <2 KB）仍整表预热；`warmUrl()` 读 `arrayBuffer()` 统计真实字节并入埋点 `prefetch.tiers` |
| P1-4 DPR 像素预算 | `live2dCore.ts` | `clampResolution()`：`w×h×res²×4 ≤ 6.4 MB`，大窗口自动降 DPR（下限 0.5）、小面板保留 2x；`applyRenderSize()` 用真实 backing store 二次校验；`refreshVram()` 修正 P0 口径 bug（原先把含 resolution 的 `renderer.width/height` 又乘了一次 `resolution²`，framebuffer 被算大 ~1.28 倍） |
| P1-4 resize 去抖 | `live2dCore.ts` | `scheduleFit()` 由「rAF 每帧适配」改为 **150 ms trailing 去抖**（`scheduleFit(true)` 供模型就绪/上下文恢复立即适配）；`metrics.recordResize()` 只在实际 resize 时 +1 |
| P1-5 边缘缓存 | `worker.js`、`proxyGuard.ts` | `/api/live2d/asset/*` → `Cache-Control: public, max-age=31536000, immutable` + `caches.default` 边缘缓存（`ctx.waitUntil` 异步写入，响应带 `X-L2D-Cache: miss/hit`）；`/api/live2d/api/*`（buildData/model.json）→ 1 小时；`proxyHeaders()` 新增可选 `cacheControl`，其它代理行为不变 |

## 9.2 同一口径前后对比（headless Chrome + SwiftShader，Vite dev，bestdori 真实资源）

测量台：同一份 CDP 脚本跑 **基线 b12af60**（`/tmp/l2d-base` worktree，端口 8898）与 **P1 分支**（8899），
每个场景重载页面、`Network.setCacheDisabled=true`（冷缓存），模型 `001_casual`。

| 指标 | 改动前（b12af60） | 改动后（P1） | 目标 | 结论 |
|---|---|---|---|---|
| idle 帧率档位 | 不设上限（p50 帧间隔 **1.3 ms**，≈770 fps 空转） | 30fps 档：p50 **35.7–36.4 ms**（≈28 fps）；5 s 内 idle 帧 **120–139** | idle 帧量 −50% | 60 Hz 真机等价 300 → 150 帧/5s ✅（本环境无上限，降幅更大） |
| 动效帧率档位 | 同 idle（不设上限） | 60fps 档：p50 **19.7–22.6 ms**（≈45–51 fps），`scene.mode=active`、`fpsCap=60` | 动效 60fps | ✅ |
| 遮挡（容器移出视口 1.2 s） | 不感知，持续渲染 | 遮挡期间帧数 **1**（≈0），`pausedMs=1133`，回视口后恢复渲染 | 遮挡暂停 | ✅ |
| 首次开启注入的运行时脚本 | `live2dcubismcore.min.js` 206,492 B（60.0 KiB，**gzip 61,280 B**）+ `live2d.min.js` 129,055 B | 仅 `live2d.min.js`（cubismcore 按 `.model3.json` 懒加载） | −61 kB gzip、少 1 RTT | ✅ 实测脚本请求 2 → 1 |
| 首屏动作预取字节（001_casual） | 代码意图预热 32 个动作 **497,983 B**（486.3 KB）；实测因 URL 过滤只匹配 `http(s)://`（`assetUrl` 实际返回同源相对路径）**真实预热 0 个动作**（静默失效） | 首屏 2 个 neutral 动作 **24,579 B**（24.0 KB），其余按需 | 486 KB → ≤150 KB | ✅ −95.1% |
| 首屏动作预取字节（005 / 010_casual） | 262,154 B / 265,908 B | **31,337 B / 40,655 B** | ≤150 KB | ✅ |
| framebuffer（1440×900，dpr 2） | backing **2880×1800 = 20.7 MB**（埋点口径 79.1 MB，含 P0 双乘 bug） | backing 1627×1017 = **6.31 MB**（分辨率钳到 1.13x） | ≤6.4 MB | ✅ |
| 连续 15 次尺寸变化（10 ms 间隔） | canvas style 变更 **14 次**、尺寸属性 28 次（每帧一次 fit） | style **1 次**、属性 2 次，`scene.resizes=1` | 15 → 1 | ✅ |
| 首次开启首帧（热态 runtime 场景） | 6,559 ms（冷编译/冷缓存场景，含 2 个运行时脚本） | **182 ms**（engine 124 / settings 130 / renderer 155 / model 181） | — | 采集链路一致，非本项目标 |

## 9.3 P0 指标回归检查（同一台机器、同一脚本）

| P0 指标 | P0 验收值 | P1 实测 | 结论 |
|---|---|---|---|
| 切 10 个角色后贴图显存 | 增量 ≤8 MB | 每一步恒定 **4 MB**（cacheKeys=1），增量 **0** | ✅ 未回退 |
| 上下文丢失：立绘状态（降级） | ≤300 ms | **140–201 ms**（基线 140–1120 ms） | ✅ 未回退 |
| 上下文丢失：画布重建 | ≤1.5 s | **1,149–1,190 ms**（基线 1,150–2,127 ms） | ✅ 未回退 |
| 音频节点 create / disconnect（6 次朗读） | 无泄漏（6/6） | **6 / 6** | ✅ 未回退 |
| `dispose()` 贴图释放 | 4 MB → 0 | 由既有用例与 P0 脚本覆盖（本轮未改动该路径） | ✅ 未回退 |

## 9.4 未完成项 / 已知偏差

1. **模型 ready 时间不在本轮口径内**：上下文丢失后「新画布就绪」1.15 s 达标，但完整模型重新 ready 在**冷缓存**容器网络下需数秒（基线同样如此）；该段耗时由 bestdori + 代理 RTT 决定，需求上要靠边缘缓存命中（本次已加）与 Cache Storage 预缓存（P2）继续压缩。
2. **dpr 2 + 1440×900 实测分辨率被钳到 1.13x 而非公式值 1.11x**：PIXI `autoDensity` 按整数像素回写 backing store，实际 6.31 MB 仍在预算内（`applyRenderSize` 有二次校验兜底），但属于「按真实 framebuffer 校准」而非严格等比例。
3. **遮挡检测仅覆盖「容器不在视口」与「页面隐藏」**：浏览器不提供 OS 级窗口遮挡（被其它应用窗口盖住）的可靠信号；桌面端（WebView2）可另接 `WebView2`/Tauri 的窗口可见性事件，本轮未做。
4. **边缘缓存只在 Cloudflare Workers 上生效**：本地 `wrangler dev` 可验证 `X-L2D-Cache` 逻辑，但真实命中率需要线上观测；`caches.default` 对不同 PoP 各自为政，首访仍回源。
5. **帧率数字仍非真机口径**：SwiftShader 软渲染只能验证「档位切换生效（30/60 上限可观测）」，真机 60 Hz/120 Hz 的 idle 帧量、GPU 占用需按 9.5 的方法在 Web/WebView2/Android 上各采一次。
6. **环境差异**：本轮与 P0 的绝对耗时不可直接横比（P0 的 175–216 ms / 1.25 s 是热缓存 + 轻载会话），因此 9.3 的结论统一用「同一时段基线 vs P1」对比。

## 9.5 复测方法（同口径）

```bash
# 基线（P0 提交）与 P1 分支各起一个 dev server + 本地网关（/api/live2d 走容器代理拉 bestdori）
git worktree add /tmp/l2d-base b12af60 && ln -s "$PWD/node_modules" /tmp/l2d-base/node_modules
(cd /tmp/l2d-base && npx vite --port 5174 --strictPort)   # 基线
npx vite --port 5173                                      # P1
python3 /tmp/l2d-gateway.py        # 8899 → 5173
python3 /tmp/l2d-gateway-base.py   # 8898 → 5174

BASE_URL=http://127.0.0.1:8899 CDP_PORT=9333 node /tmp/l2d-p1-measure.mjs p1
BASE_URL=http://127.0.0.1:8898 CDP_PORT=9334 node /tmp/l2d-p1-measure.mjs base
# 观察 idle/active 档位差异需给 Chrome 加 --disable-frame-rate-limit --disable-gpu-vsync（UNCAPPED=1）
```

## 9.6 质量门禁

`npm run lint` **0 error**（53 条既有 warning）、`tsc --noEmit` 通过、`npm run build` 通过、
`npm test` **57 文件 / 882 用例** 通过（新增 `live2dMetrics` 场景/预取分层 2 例、`proxyGuard` 缓存头 1 例）。
