# Lumia Character Engine · Live2D 现状与集成方案

> 基线：`lumia-chat` main `94b03cc`（2026-12-17）
> 范围：Live2D 渲染链路、表现能力、资源与降级、跨端布局；**不改业务代码、不改 `public/lib/live2d*.min.js`、不改锁定依赖、不碰生产**。
> 产出：本文档 + `docs/live2d-integration/` 下 12 张实机截图。PR 仅包含文档与截图。

---

## 0. 结论摘要

Live2D 在 lumia-chat 已经不是"贴一张会动的图"：它有完整的事件接线（复习四档、AI 表情标签、动作指令、点按/拖拽、TTS 口型）、成熟的性能收敛（低端降档、场景化帧率、可见性暂停、纹理回收、上下文丢失恢复、埋点），并且已经做了静态兜底。**真正需要补的是"角色作为产品主对象"的结构，而不是渲染器。**

| 级别 | 结论 | 证据 |
|---|---|---|
| **P0** | **静态兜底用错了图**：`state.poster = settings.textures[0]` 指向 bestdori 的贴图集（1024×1024 的拆散部件），加载失败时用户看到的是"人体部件拼图"而不是角色 | 截图 11、12；[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L867-L869) |
| **P0** | 移动端角色选择是"浮在角色身上的 267px 面板"，覆盖角色下半身 **34%**，同时挡住躯干点按/拖拽区 | 截图 07；实测面板 320×267 @ y493–760，角色 y216–635 |
| **P0** | 移动沉浸态消息卡 + 输入条覆盖屏幕下方 **32.6%**，角色躯干与手部被卡片压住，只有头部可点 | 截图 05；卡片 366×204 @ y542–746，输入 270×40 @ y777–817 |
| **P1** | 桌面舞台 396×812，角色只占高度 **54.3%**，底部 **266px** 空置；移动舞台空置约 **286px（40%）** | 截图 02、06；像素包围盒测量见 3.3 |
| **P1** | 表情触发是"标签 + 括号 + 关键词"三级文本启发式，没有置信度、没有否定处理，"不开心"会命中"开心"；`疑惑/困惑` 根本没有语义 | [`live2d.ts`](../src/lib/live2d.ts#L839-L901) |
| **P1** | 同一业务事件存在两套映射：复习 `again` 在 AIChat 映射 `sad`，在学习桥接映射 `shy` | [`AIChat.tsx`](../src/components/AIChat.tsx#L1914-L1927)、[`feedback.ts`](../src/lib/learning/feedback.ts#L15-L21) |
| **P1** | 切换角色是"先持久化、后加载"，失败没有回滚；旧模型仍在画面上但选中态已指向失败模型 | [`Live2DStage.tsx`](../src/components/Live2DStage.tsx#L258-L270)、[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L828-L842) |
| **P2** | 首次冷加载只有整块 loading 占位，没有阶段进度；本地代理 + 软渲染实测首帧 16.6s（非生产口径，见 3.5） | `window.__l2dStats().timeline` |

**建议方向**：保留现有运行时与事件总线，新增一层 **Expression Engine**（Emotion → Expression → Motion → Runtime，带能力清单、按模型覆盖、neutral 降级、统一调度），并把"换角色"从舞台内浮层升级为 **Part 11 的 Character Explorer → Detail → Conversation** 三级结构；PC 用右侧面板内的三级视图，移动端用全屏纵向三级页，共用同一套状态与数据。

### 0.1 本次实施结果（P0，已随代码 PR 修复）

| P0 | 修复前 | 修复后 | 证据 |
|---|---|---|---|
| 兜底图 | `poster = textures[0]`，失败时显示拆散部件图集 | poster 只允许 `data:image/...` 的**成功渲染帧**；加载中/失败/超时改用剪影 + 文案 + 重试/仅文字对话 | [修复前](./live2d-integration/fix/before-1024-load-failure.png) / [修复后](./live2d-integration/fix/after-1024-load-failure.png) / [渲染帧](./live2d-integration/fix/after-poster-render-frame.png) |
| 模型未渲染原因 | 只显示"加载失败，点击重试"，错误静默 | 分阶段（运行时/引擎/配置/贴图/渲染器/模型/布局）写 `console.error` 与错误态；含真实 URL、容器尺寸、WebGL 探测；超时 30s→60s | 错误态截图同上；控制台 `[live2d][stage]` |
| 移动选择遮挡 | 320×267 浮层压住角色 33.9% 与躯干点按区 | 选择角色改为**全舞台 Explorer 页**（不透明、可滚动、带关闭），不再部分遮挡 | [修复前](./live2d-integration/fix/before-mobile-picker.png) / [修复后](./live2d-integration/fix/after-mobile-explorer.png) |
| 沉浸消息卡遮挡 | 卡片 + 输入条占屏高 32.6%，躯干不可点 | 顶栏新增"隐藏消息，看角色"；收起后角色全身可交互，底部保留"显示消息" | [修复前](./live2d-integration/fix/before-mobile-immersive.png) / [修复后](./live2d-integration/fix/after-mobile-focus.png) |
| 消息滚动/卡片 | 卡片常驻、无收起入口 | 沉浸消息区保留独立滚动 + 收起/恢复；桌面 1024×646 回归 | [桌面 1024 修复后](./live2d-integration/fix/after-1024-stage.png) |

> 实施证据全部位于 `docs/live2d-integration/fix/`：`before-1024-*`、`before-mobile-*` 为修复前，`after-1024-*`、`after-mobile-*` 为修复后（1024×646@1x、390×844@2x）。

---

## 1. 方法与边界

| 项 | 说明 |
|---|---|
| 代码基线 | `94b03cc`，工作区仅新增 `docs/live2d-character-integration.md` 与 `docs/live2d-integration/*.png` |
| 静态梳理 | 阅读 `src/components/Live2D*.tsx`、`src/lib/live2d*.ts`、`AIChat.tsx`、`AgentPanel.tsx`、`worker.js`、`proxyGuard.ts`、业务事件与学习桥接 |
| 实机截图 | `npm ci` + `vite dev`，Chrome 157 headless（SwiftShader），桌面 1440×900 @1x、移动 390×844 @2x；用 CDP 注入本地会话与设置后操作真实 UI |
| 资源实测 | 通过本地同源网关拉取 bestdori `buildData.asset`，统计 25 个精选 `*_casual` 模型的 motions/expressions 与情绪动作覆盖 |
| 测量口径 | DOM `getBoundingClientRect()` 取舞台/画布/面板/输入框；角色包围盒用截图逐像素与行背景色差检测（阈值 14/255，过滤低计数行列），误差约 ±4px |
| 明确不做 | 不改 `public/lib/live2d*.min.js`，不升级 `pixi.js@6.5.10` / `pixi-live2d-display@0.4.0`，不改业务逻辑、不部署 |
| 数据边界 | 截图中的会话消息为本地注入的演示数据；节点经容器 HTTP 代理访问 bestdori，**耗时数字不可作为生产基线**，布局与视觉结论不受影响 |

---

## 2. 现有实现逐文件梳理

### 2.1 组件层

| 文件 | 职责 | 关键行为与行号 |
|---|---|---|
| [`Live2DStage.tsx`](../src/components/Live2DStage.tsx) | Agent 面板 Live2D tab 的舞台 | 挂载/卸载 `attach/detach`（L165–180）；首次加载整块 loading，切换角色仅轻提示（L279–289）；失败/降级渲染 `img[data-live2d-poster]`（L290–299）；舞台内底部浮层：角色选择/角色资料（L311–660）；胶囊按钮（L661–700）；自定义模型导入（L186–209、L463–650） |
| [`Live2DBackground.tsx`](../src/components/Live2DBackground.tsx) | 手机沉浸态的全屏角色层 | `setLive2dVerticalCenter(true)` + `attach`（L37–51）；失败时优先立绘 + 底部错误条，无立绘才整块错误态（L72–108） |
| [`Live2DLoading.tsx`](../src/components/Live2DLoading.tsx) | 加载/切换占位 | `Live2DLoading` 整块打字机；`Live2DSwitching` 顶部胶囊，不遮挡角色 |
| [`AgentPanel.tsx`](../src/components/AgentPanel.tsx) | 面板容器 | Live2D tab 常显（L1065–1069），`tab === "live2d"` 渲染舞台（L1576）；桌面右侧可拖拽面板、移动端底部 sheet（[`AIChat.tsx`](../src/components/AIChat.tsx#L6248-L6322)） |
| [`AIChat.tsx`](../src/components/AIChat.tsx) | 业务编排 | 开关与 `l2dEnabled`（L1839–1848）；沉浸判定 `l2dEnabled && !agentOpen && isMobile`（L1871）；复习事件映射（L1914–1927）；关闭时 `dispose`（L1928–1940）；用户消息预判（L3472–3494）；流式工具思考态（L3863）；回复完成解析标签/指令（L4015–4025）；沉浸布局（L4996–5001、L5281–5304） |

### 2.2 运行时核心

| 文件 | 职责 | 关键行为 |
|---|---|---|
| [`live2dCore.ts`](../src/lib/live2dCore.ts) | 懒加载门面 + 状态镜像 | 未打开舞台时不下载 `live2dCoreImpl`（L1–53）；预取 `preloadLive2dCore`；`attach/detach` 单挂载点；`speakAudio*` 未就绪时回退（L131–153） |
| [`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts) | 单例 PIXI + Cubism2 控制器 | 状态接口（L39–53）；运行时脚本按需（L61–63）；上下文丢失/恢复（L362–425）；渲染器销毁/重建（L428–510）；尺寸去抖与像素预算（L512–666）；情绪动作（L669–713）；`setEmotion` 防抖 + 参数补间（L716–795）；模型加载（L812–1032）；眨眼/ambient（L1035–1296）；预取（L1297–1397）；交叉淡化（L1399–1455）；场景帧率（L1457–1518）；可见性暂停（L1520–1570）；点按/拖拽（L1572–1810）；`dispose`（L1802）；AI 指令执行（L1908–1985）；口型同步（L2175 起） |
| [`live2d.ts`](../src/lib/live2d.ts) | 纯函数配置层 | bestdori 反代 URL（L178–199）；buildData → settings（L201–235）；第三方 Cubism2/3 加载（L237–391）；9 种情绪与参数预设（L393–551）；情绪动作候选（L553–584）；点按反应/命中区域（L586–634）；口型映射（L636–837）；关键词情绪（L839–901）；表情标签（L903–975）；模型枚举/选择/auto（L977–1173）；代理 API（L1175–1191）；动作指令解析（L1193–1312） |
| [`live2dLore.ts`](../src/lib/live2dLore.ts) | 角色设定档案 | 本地档案读写与按模型生成提示词；被 `Live2DStage` 的"角色资料"复用 |
| [`live2dMetrics.ts`](../src/lib/live2dMetrics.ts) | 埋点 | 首帧/阶段、帧率环形缓冲、VRAM、错误、恢复、预取分层；`?l2d_metrics=1` 或 dev 开启 |
| [`live2dVram.ts`](../src/lib/live2dVram.ts) | 纹理回收 | 贴图显存估算、按 URL 从 `TextureCache` 摘除再销毁，避免切角色累积 |

### 2.3 资源与运行时清单

| 类别 | 内容 | 体积/说明 |
|---|---|---|
| vendored 运行时 | `public/lib/live2d.min.js` | 129,055 B（Cubism2，必需） |
| vendored 运行时 | `public/lib/live2dcubismcore.min.js` | 206,492 B（Cubism3/4，仅 `.model3.json` 懒加载） |
| npm 依赖 | `pixi.js@6.5.10`、`pixi-live2d-display@0.4.0` | 锁定版本；`sharedTicker: true` 与口型 hook 是关键修复，不建议动 |
| 模型元数据 | `/api/live2d/asset/jp/live2d/chara/<model>_rip/buildData.asset` | 6575 B（001_casual）；返回 `Base` |
| 模型主体 | `.moc` + `texture_*.png` + `.physics.json` + `motion/*.mtn` + `*.exp.json` | 001_casual：51 motions / 32 expressions / 1 texture |
| 反代路由 | `/api/live2d/asset/*` → `bestdori.com/assets/*`；`/api/live2d/api/*` → `bestdori.com/api/*` | [`worker.js`](../worker.js#L777-L852)；本地 dev 由 [`vite.config.ts`](../vite.config.ts#L11-L20) 代理 |
| 第三方导入 | `/api/live2d/proxy?url=...`，仅公网 http(s)，拒绝内网与 HTML/XML/SVG | [`proxyGuard.ts`](../src/lib/proxyGuard.ts#L1-L63)；[`worker.js`](../worker.js#L853-L900) |
| 缓存 | 静态资源 `max-age=31536000, immutable` + `caches.default`；元数据 1h | [`proxyGuard.ts`](../src/lib/proxyGuard.ts#L47-L53) |
| 本地状态 | `kimo_live2d_on`、`kimo_live2d_model`、`kimo_live2d_custom_models`、`kimo_live2d_auto_pick`、`kimo_ai_agent_state_<pageId>` | 组件与核心共享 |
| 内置角色 | 25 个 `NNN_casual`，按乐队分组 | [`live2d.ts`](../src/lib/live2d.ts#L50-L83) |
| 自定义 | bestdori 模型名（如 `026_casual`）或任意 Cubism2 `model.json` / Cubism3 `.model3.json` URL | `doImport` L186–209；`fetchThirdPartyModelSafe` |

### 2.4 业务事件接线

```
复习评分 ──emitAvatarEvent──▶ AIChat(subscribeAvatarEvents) ──┐
学习会话 ──subscribeLearningEvent──▶ live2dBridge ────────────┤
AI 回复  ──[表情:x] / 括号表演 / 关键词 ────────────────────┼─▶ live2dCore.setEmotion
AI 工具  ──live2d_perform(commands) ────────────────────────┤
用户点按 ──hit region head/body ─────────────────────────────┘
待机     ──blink / ambient motion（NORMAL 优先级）
TTS      ──RMS/频谱 → 嘴部参数（接管嘴部）
```

| 入口 | 位置 | 说明 |
|---|---|---|
| AI 回复标签 | [`live2d.ts`](../src/lib/live2d.ts#L903-L975) | `[表情:开心]` / `【EMOTION:难过】`，别名表映射；显示前剥离 |
| AI 动作指令 | [`live2d.ts`](../src/lib/live2d.ts#L1193-L1312) | `[PARAM:...]` / `[MOTION:...]` / `[EXPRESSION:...]` / `[LOOK:...]` / `[EMOTION:...]` |
| Agent 工具 | [`live2dPlugin.ts`](../src/lib/agent/plugins/live2dPlugin.ts#L30-L55) | `live2d_perform(commands)`，提示词推荐 `EMOTION:` |
| 提示词要求 | [`live2dSkill.ts`](../src/lib/skills/live2dSkill.ts#L3-L43) | 要求每条回复末尾附表情标签；额外动作指令可选 |
| 用户消息预判 | [`AIChat.tsx`](../src/components/AIChat.tsx#L3472-L3494) | `detectEmotion` 命中即用；中性时按问句/感叹/短消息/长消息随机 |
| 复习事件 | [`avatarEvents.ts`](../src/lib/avatarEvents.ts)、[`AIChat.tsx`](../src/components/AIChat.tsx#L1914-L1927) | `review-again→sad`、`hard→thinking`、`good/easy→happy`、`done→neutral` |
| 学习会话事件 | [`live2dBridge.ts`](../src/lib/learning/live2dBridge.ts#L27-L39)、[`feedback.ts`](../src/lib/learning/feedback.ts) | `again→shy`、`hard→thinking`、`good→happy`、`easy→wink`、`started→neutral` |
| 点按/拖拽 | [`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L1572-L1810) | 头→surprised 动作、身→happy 动作；拖拽 ±25° 回弹 |
| 待机 | [`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L1035-L1296) | 眨眼 2–6s；随机小动作 3–7s；情绪表达期间让位 |

### 2.5 状态机与生命周期

```
idle ──attach/loadModel──▶ loading ──success──▶ ready
  ▲                          │                 │
  │                          └──fail──▶ error  │
  │                                     │      │
  └──────── retry / switch ◀────────────┘      │
                                               ├─ webglcontextlost ─▶ degraded（立绘 + 停渲染）
                                               │        └─ restored / rebuild ─▶ ready
                                               └─ visibility hidden / 容器不可见 ─▶ ticker stop
```

- `Live2dCoreState` 只有 `status/error/emotion/modelName/poster/degraded`，**没有"当前能力/当前表演"字段**，Expression Engine 需要扩展。
- `loadModel` 幂等条件：同名且 `loading/ready` 直接返回（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L812-L820)）；不同名一律放行，快速点选时旧请求靠 `modelLoadId` 丢弃。
- 切换角色时旧模型在新模型就绪后才淡出，避免空窗；丢弃的中间态模型会回收贴图（L934–941）。

### 2.6 异常与降级路径（现状）

| 场景 | 现有处理 | 缺口 |
|---|---|---|
| 运行时脚本失败/超时（20s） | `error` 态 | 无退避重试；立绘依赖 settings，脚本阶段还没有 poster |
| 模型加载失败/超时（30s） | `error` 态；若已拿到 settings 则显示 `poster` | **poster 是贴图集**（P0） |
| 贴图 404 | `canLoadImage` 探测 → 透明 PNG 兜底（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L871-L881)） | 静默；无错误上报；透明图会导致角色"缺件" |
| WebGL 上下文丢失 | `preventDefault` + 立即降级立绘 + 1s 后重建；连续 2 次锁静态（L362–510） | 重建含网络；立绘图错误；无用户可见"恢复中" |
| 页面隐藏/容器不可见 | `visibilitychange` + `IntersectionObserver` 停 ticker（L1520–1570） | 无 OS 级窗口遮挡信号（WebView2 需宿主配合） |
| 关闭 Live2D | AIChat 调 `dispose`（L1928–1940） | 只在 true→false；长时间不可见不释放 |
| 主线程忙碌（流式） | 低端设备 `setLive2dBusy`（[`AIChat.tsx`](../src/components/AIChat.tsx#L1716-L1725)） | 仅低端；非低端流式期间仍全帧渲染 |
| 切换角色失败 | 停留在 error；选中态已保存为新模型 | 无回滚、无"继续文字对话"出口 |

---

## 3. 实机截图与逐项问题

> 截图均为真实运行 UI。桌面 1440×900@1x，移动 390×844@2x（CSS 坐标叙述）。会话内容为本地演示数据，非真实用户数据。

### 3.1 桌面 1440×900

#### 图 01｜桌面普通对话（Agent 面板关闭）

![桌面普通对话](./live2d-integration/01-desktop-chat.png)

- 桌面对话主列约 1024px，Live2D 不在主对话区；**不打开 Agent 面板就看不到角色**。这是产品选择，但意味着"角色即 AI 化身"在桌面默认态不可见。
- 消息列表、输入框、顶栏层级正常，无卡片压角色问题。

#### 图 02｜桌面 Live2D 舞台（Agent 面板打开）

![桌面 Live2D 舞台](./live2d-integration/02-desktop-live2d-stage.png)

- Agent 面板舞台：**398×814**（画布 396×812），位于 x1025–1423。
- 角色像素包围盒：**199×441**（x1127–1325，y176–616）。
- 角色占画布高度 **54.3%**、宽度 **50.3%**、面积 **27.3%**；顶部空 106px，**底部空 266px**。
- 结论：角色在 900px 高的窗口里只占 441px，下半部大面积空置，胶囊按钮孤零零浮在空白处；舞台空间没有被用于"展示角色"。

#### 图 03｜桌面角色选择面板

![桌面角色选择面板](./live2d-integration/03-desktop-picker.png)

- 面板 **320×267**，坐标 y549–816，占舞台面积 **26.8%**。
- 与角色包围盒重叠 y549–616 = **67px**，即角色高度的 **15.2%**（腰部以下/腿部）。
- 面板盖住角色下半身与胶囊上方区域，同时覆盖画布的点按/拖拽区；虽然头部仍可点，但"换角色"与"看角色"在同一块画布上互相让位。
- 列表 `max-h-56`（224px）+ 5 个乐队手风琴，25 个角色需要滚动；没有搜索、没有服装维度。

#### 图 04｜桌面角色资料

![桌面角色资料](./live2d-integration/04-desktop-lore.png)

- "角色资料"与"选择角色"共用同一浮层；资料 7 个字段在 224px 滚动区内阅读，长文本体验一般。
- 资料与角色同屏是优点；但入口藏在舞台胶囊里，发现性弱。

#### 图 08 / 09｜桌面点按反应（身体→开心、头部→惊讶）

![桌面点按身体](./live2d-integration/08-desktop-tap-body-happy.png)
![桌面点按头部](./live2d-integration/09-desktop-tap-head-surprised.png)

- 点按身体触发 `happy` 动作/表情，点按头部触发 `surprised` 动作/表情；动作可见、表情有变化，说明现有"动作 + 参数表情"链路有效。
- 09 中角色抬手到脸前，说明模型动作（motion）确实在播放，不是仅改参数。

### 3.2 移动 390×844

#### 图 05｜移动沉浸对话

![移动沉浸对话](./live2d-integration/05-mobile-immersive.png)

- 画布铺满 **390×844**；角色头部从约 y112 开始，角色宽约 174px（44.6% 屏宽）。
- 最新 AI 消息卡片 **366×204**，y542–746：上沿在角色颈部以下，覆盖躯干、手臂与手部。
- 输入条 **270×40**，y777–817；卡片 + 输入条合计覆盖 **275px = 32.6%** 屏高。
- 角色可见区（头顶到卡片上沿）约 **430px = 51%** 屏高；头部完整，躯干不可见。
- **交互后果**：点按/拖拽的命中区域被消息卡挡住，用户只能点头部；"摸身体"的反应在沉浸态基本不可用。
- 纵向结构：顶栏（约 52px）→ 112px 空白 → 角色头/肩 → 消息卡 → 输入条。顶部空白偏多，角色与消息的"呼吸区"分配不均。

#### 图 06｜移动 Agent 面板 Live2D 舞台

![移动 Live2D 舞台](./live2d-integration/06-mobile-live2d-stage.png)

- 面板从 y120 开始，舞台 **354×705**（x18–372，y121–826）。
- 角色包围盒约 **171×419**（y216–635）：高度 **59.4%**、宽度 **48.3%**、面积 **28.7%**。
- 顶部空 95px、**底部空 191px**：约 **40%** 的舞台高度是空白；角色没有被放大。
- 舞台上方还有 60px 的"产物 / Live2D"分段头，真正给角色的高度进一步压缩。

#### 图 07｜移动角色选择面板

![移动角色选择面板](./live2d-integration/07-mobile-picker.png)

- 面板 **320×267**，y493–760，占舞台高度 **37.9%**。
- 与角色重叠 y493–635 = **142px = 角色高度 33.9%**，从腰部一直盖到脚。
- 面板内部：分段头 42px + `max-h-56` 列表；在当前乐队展开时只能看到 5 个角色，其余乐队需继续滚动。
- 这是最直接的"移动端纵向布局"问题：**选择角色 = 在一块画布上盖一张卡**，既挡角色又挡交互，和 Still 的"页面/Sheet"层级不一致。

#### 图 10｜移动点按头部（惊讶）

![移动点按头部](./live2d-integration/10-mobile-tap-head-surprised.png)

- 头部点按可触发 `surprised` 动作（双手举起、睁大眼睛），说明移动端点按命中的上半区可用。
- 结合图 05：移动端"头可点、身不可点"是布局造成的，不是能力缺失。

### 3.3 测量汇总

| 指标 | 桌面 1440×900 | 移动 390×844（舞台） | 移动沉浸 |
|---|---:|---:|---:|
| 舞台/画布 | 396×812 | 354×705 | 390×844 |
| 角色包围盒 | 199×441 | 171×419 | 宽 174；头起 y112 |
| 角色/画布高度 | **54.3%** | **59.4%** | 卡片上沿前可见 51% |
| 角色/画布宽度 | 50.3% | 48.3% | 44.6% |
| 角色/画布面积 | 27.3% | 28.7% | — |
| 上/下空置 | 106 / **266px** | 95 / **191px** | 顶部 112px |
| 选择面板 | 320×267，占舞台 26.8% | 320×267，占舞台 37.9% | — |
| 面板遮挡角色 | 67px（15.2%） | **142px（33.9%）** | — |
| 消息卡/输入条遮挡 | 无 | 无 | 204px + 40px（32.6%） |

> 角色包围盒通过像素色差检测，受抗锯齿与浅色衣物影响约 ±4px；比例结论不受影响。

### 3.4 问题清单（按影响排序）

| # | 问题 | 影响 | 建议 |
|---|---|---|---|
| 1 | 兜底图是贴图集（图 11/12） | 失败时显示"人体部件拼图"，比纯文字更糟 | 首次成功渲染后截一帧作为 poster；或使用官方立绘；**禁止直接用 textures[0]** |
| 2 | 移动选择面板遮挡 34% 角色 + 挡交互 | 换角色时看不到完整角色；躯干点按不可用 | 改为 Detail 页/全屏 Sheet；舞台内只保留"换角色"入口，不展开列表 |
| 3 | 沉浸态消息卡 + 输入条遮挡 32.6% | 躯干/手部交互不可用 | 卡片上沿限制在角色胸部以下；或把角色命中区映射到卡片外；提供"隐藏消息看角色" |
| 4 | 桌面/移动角色偏小、空白多 | 角色展示面积不足，舞台显得空 | 按"角色高度≥画布 70%"重新 fit；桌面舞台可用更窄的裁切或放大 1.2–1.3x |
| 5 | 选择器信息密度低 | 25 角色 × 多服装无法发现；无搜索 | Explorer 网格 + 搜索 + 乐队/服装筛选 |
| 6 | 桌面默认看不到角色 | 角色存在感弱 | Conversation 页保留窄角色栏（可折叠），或顶栏头像入口 |
| 7 | 加载失败无"继续文字对话"出口 | 角色故障阻断主路径 | 失败后自动切"纯对话"模式，舞台收为一行状态卡 |
| 8 | 冷加载只有整块 loading | 首帧慢时用户不知道在做什么 | 阶段进度（引擎/模型/贴图）+ 立绘先行 |
| 9 | 切换失败不回滚 | 选中态与画面不一致 | prepare/commit/rollback 事务 |

### 3.5 加载失败兜底证据（P0）

![加载失败兜底](./live2d-integration/11-desktop-load-failure-poster.png)

- 通过 CDP 拦截 `.moc` 请求返回 404，让 `buildData` 与贴图成功、模型失败；UI 进入 `error`，`poster` 生效。
- 画面显示的是 **texture_00.png 贴图集**：头发、脸、手、衣服、裙子、腿分散排列，中间叠着"加载失败，点击重试"。
- 证据链：`settings.textures[0]` → `state.poster`（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L867-L869)）→ `<img>`（[`Live2DStage.tsx`](../src/components/Live2DStage.tsx#L290-L299)）。bestdori 的贴图不是立绘，是部件图集。

![贴图集原图](./live2d-integration/12-poster-source-texture-atlas.png)

> 修复建议见 7.1/7.2：poster 必须是"渲染后的角色帧"，不是原始贴图。

---

## 4. 表情/动作能力盘点

### 4.1 数据模型

**情绪（9 种）**：`neutral / happy / sad / angry / surprised / shy / thinking / sleepy / wink`（[`live2d.ts`](../src/lib/live2d.ts#L395-L416)）。

**参数预设（16 个参数，9 组）**：

| 参数 | 用途 | 出现预设 |
|---|---|---|
| `ParamEyeLSmile` / `ParamEyeRSmile` | 笑眼 | happy / angry / shy / thinking / wink |
| `ParamMouthForm` | 嘴角 | happy / sad / angry / shy / wink |
| `ParamMouthOpenY` | 张嘴 | happy / surprised / sleepy |
| `ParamBrowLY` / `ParamBrowRY` | 眉毛上下 | happy / sad / angry / surprised / shy / thinking / sleepy |
| `ParamBrowLAngle` / `ParamBrowRAngle` | 眉毛角度 | angry |
| `ParamEyeLOpen` / `ParamEyeROpen` | 睁眼 | sad / angry / surprised / shy / thinking / sleepy / wink |
| `ParamCheek` | 脸红 | happy / shy / wink |
| `ParamTear` | 眼泪 | sad |
| `ParamBodyAngleZ` | 身体侧倾 | 全部（含 neutral 复位） |

> 运行时用 `getParamIndex` 探测当前模型真实存在的参数，只对存在的参数写入（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L990-L1004)、L751–754）。不同模型缺参数时会静默跳过，因此"同一情绪在不同模型上强弱不同"是预期行为。

**模型动作候选（EMOTION_MOTIONS）**：每种情绪 1–9 个候选名，按模型实际动作名过滤；一个都没有时回退 idle（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L669-L713)）。

**AI 动作指令**：`PARAM` / `MOTION` / `EXPRESSION` / `LOOK` / `EMOTION`，均为本地执行并从正文剥离。

### 4.2 模型能力抽样（25 个精选 `*_casual`）

| 指标 | 实测 |
|---|---|
| motions/模型 | 33–52，平均 **40.3** |
| expressions/模型 | 11–32，平均 **17.5** |
| neutral/happy/sad/angry/surprised/shy/thinking 有动作 | **25/25（100%）** |
| sleepy 有动作 | **9/25（36%）** |
| wink 有动作 | **16/25（64%）** |

示例（001_casual）：51 motions、32 expressions、1 张 1024² 贴图；动作含 `angry01 / cry01-03 / eeto01 / idle01-02 / nod01-02 / sad01-02 / serious01-02 / shame01 / sleep01-02 / smile01-06 / surprised01-03 / wink01` 等。

**含义**：
- 7 种主情绪在精选模型上都有动作，可用性高。
- `sleepy` 与 `wink` 是明显短板：三分之一以上模型只能靠参数表情，观感是"脸变了但人不动"。
- 表达式（`.exp.json`）数量充足，但**当前 `setEmotion` 完全没用模型 expression**，只在 AI 显式 `[EXPRESSION:x]` 时调用 `model.expression`（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L1947-L1952)）。这是 Expression Engine 最大的可利用空间。

### 4.3 当前触发方式（是否关键词匹配）

是，**三级文本启发式**，不是结构化情绪：

1. **AI 显式标签**（最高优先）：`[表情:开心]`、`【EMOTION:难过】`；别名表覆盖约 50 个中文词（[`live2d.ts`](../src/lib/live2d.ts#L910-L961)）。提示词要求每条回复都带标签（[`live2dSkill.ts`](../src/lib/skills/live2dSkill.ts#L9-L22)），但模型可能不遵守。
2. **括号表演提示**：先提取 `（...）` / `(...)` 中的动作描写，再做关键词匹配（`detectReplyEmotion`，[`live2d.ts`](../src/lib/live2d.ts#L888-L901)）。
3. **关键词正则**：9 组大正则，命中数最多者胜；同分时 happy 排在 sad 前（[`live2d.ts`](../src/lib/live2d.ts#L839-L886)）。

另外还有：
- **用户消息预判**：`detectEmotion(userText)`；无命中时按问句/感叹/短消息/长消息随机选（[`AIChat.tsx`](../src/components/AIChat.tsx#L3472-L3494)）。
- **业务事件**：复习/学习。
- **点按**：头/身固定反应。
- **待机**：眨眼 + 随机动作。
- **TTS**：口型同步，不属于情绪。

**关键词方案的已知缺陷**（都能在代码层复现，不需要模型配合）：
- **否定不处理**："不开心"命中 `开心` → happy；"笑不出来"命中 `笑` → happy；"不困"命中 `困` → sleepy。
- **同分优先级固定**：happy 永远压过 sad，复杂句会被"安慰话术"带偏。
- **无置信度**：一个关键词和十个关键词都直接触发；无法区分"描述角色表情"与"角色真的开心"。
- **无 `疑惑/困惑/迷惑`**：规则表与别名表都没有这三个词；`[表情:疑惑]` 解析为 `null`，最终回退到正文关键词，通常是 neutral。
- **语言绑定**：中文 + emoji；英文回复基本只能靠标签。

### 4.4 状态现状（待机 / 思考 / 回复 / 开心 / 疑惑 / 难过）

| 状态 | 当前实现 | 触发 | 问题 |
|---|---|---|---|
| **待机** | `neutral` + 眨眼 2–6s + 随机小动作 3–7s；模型 idle group 被禁用，改用 `AMBIENT_MOTIONS` | 加载完成、情绪复位后 | 随机动作与情绪动作共用 motion 通道；ambient 用 NORMAL 优先级，情绪 FORCE 可打断（正确），但缺少"说话中/倾听中"的待机差异 |
| **思考** | `setEmotion("thinking")`；`thinking` 不自动复位 | 工具调用开始（L3863）；用户问句预判；复习 hard/reveal | 若回复失败/中止，可能长期停在 thinking；流式期间没有"思考→回复"的明确切换 |
| **回复** | 仅回复完成时按标签/括号/关键词切换；TTS 时嘴部由 lipSync 接管 | 回复结束（L4015–4025） | 长回复全程一个表情；没有分句/分段表演；标签解析失败时回退关键词 |
| **开心** | happy 参数 + `smile01...` 动作；点身体也触发 | 标签/关键词/复习 good/点按 | 预判随机（感叹句 1/4 概率 happy）可能与真实语义不符 |
| **疑惑** | **没有该情绪**；只能落到 `thinking` 或 `surprised` | 无直接触发；关键词缺失 | AI 写 `[表情:疑惑]` 无效；用户说"疑惑"也不识别 |
| **难过** | sad 参数 + `sad01/cry01...`；复习 again 在 AIChat 映射 sad、在学习桥接映射 shy | 标签/关键词/复习 | 两条链路语义冲突；"难过"与"委屈/失落"没有强度区分 |

---

## 5. Expression Engine 设计

目标：把"文本启发式直接调 `setEmotion`"改成**有语义、有优先级、有模型能力感知、可降级**的表现层；不改 vendored 运行时，不改业务事件源。

### 5.1 四层结构

```
┌──────────────────────────────────────────────────────────────┐
│ Emotion（语义）                                               │
│  key + intensity + source + confidence + ttl                 │
│  neutral/happy/sad/angry/surprised/shy/thinking/sleepy/wink  │
│  + confused（新增，映射到 thinking/surprised 组合）           │
└───────────────────────────┬──────────────────────────────────┘
                            │ resolve(emotion, modelCapability)
┌───────────────────────────▼──────────────────────────────────┐
│ Expression（面部）                                            │
│  model expression 名（.exp.json）优先                          │
│  否则参数预设（EMOTION_PRESETS 的 16 个参数）                  │
│  再否则 neutral                                                │
└───────────────────────────┬──────────────────────────────────┘
                            │
┌───────────────────────────▼──────────────────────────────────┐
│ Motion（身体）                                                │
│  EMOTION_MOTIONS[emotion] ∩ model.motions                    │
│  随机 1 个；强情绪可连播 2 个；无候选 → 不伪造，交给 ambient    │
└───────────────────────────┬──────────────────────────────────┘
                            │
┌───────────────────────────▼──────────────────────────────────┐
│ Runtime（执行）                                               │
│  PerformanceController：优先级/去重/冷却/打断/队列             │
│  Adapter：motion / expression / param / lipsync / ambient      │
│  观测：触发来源、命中率、降级次数、动画冲突次数                  │
└──────────────────────────────────────────────────────────────┘
```

### 5.2 建议的数据结构（TypeScript）

```ts
// 1) 语义层
export type EmotionKey =
  | "neutral" | "happy" | "sad" | "angry" | "surprised"
  | "shy" | "thinking" | "sleepy" | "wink" | "confused";

export interface EmotionIntent {
  key: EmotionKey;
  /** 0~1，用于选择强度档位（轻/中/强） */
  intensity?: number;
  source:
    | "ai-tag" | "ai-paren" | "ai-keyword"
    | "user-reaction" | "business" | "tap" | "system";
  /** 0~1；只有 >= 0.5 才允许触发非 neutral */
  confidence: number;
  /** 自动回到 neutral 的时间；0 = 不自动复位（thinking/neutral） */
  ttlMs?: number;
}

// 2) 模型能力清单（加载时构建，内存 + 本地缓存）
export interface ModelCapability {
  model: string;
  /** buildData/moc 的版本指纹，用于失效缓存 */
  version: string;
  motions: Set<string>;
  expressions: Set<string>;
  params: Set<string>;
  textureCount: number;
  /** 该模型是否适合做 poster（见 7.1） */
  posterReady: boolean;
}

// 3) 按模型覆盖（可选，缺省走全局表）
export interface EmotionBinding {
  expressions?: string[];       // 优先按顺序尝试
  motions?: string[];           // 覆盖 EMOTION_MOTIONS
  params?: Record<string, number>; // 覆盖/补充参数
  /** 不支持时的语义降级目标；默认 neutral */
  fallback?: EmotionKey;
}

export type ModelExpressionOverrides = Partial<Record<EmotionKey, EmotionBinding>>;

// 4) 统一解析结果
export interface ResolvedPerformance {
  emotion: EmotionKey;
  expression?: string;
  motion?: string;
  params: Record<string, number>;
  /** 哪些层发生了降级，便于观测 */
  degradedFrom?: "expression" | "motion" | "both";
}
```

### 5.3 解析顺序（按模型覆盖）

```
resolve(emotion, capability):
  1. overrides[model]?.[emotion]        // 手工覆盖（特殊模型/联名模型）
  2. GLOBAL_BINDINGS[emotion]            // 全局默认（expr 名 + motion 名 + params）
  3. capability.expressions/motions 过滤 // 只保留模型真实存在的
  4. 逐项降级：
     expression 无 → 参数预设 → neutral 参数
     motion     无 → 不播（保留 ambient）→ 不伪造 idle
  5. 返回 ResolvedPerformance + degradedFrom
```

**按模型覆盖的三种用法**：
- **补短板**：某模型没有 `sleep01`，用 `eeto01 + 低头参数` 表达困倦，而不是回退 idle。
- **改名**：第三方模型动作名不是 bestdori 命名（如 `Idle`、`TapBody`），用 overrides 映射。
- **避坑**：某些模型 `smile01` 幅度过大/穿模，覆盖为 `smile03` 或只用参数。

**覆盖表存放**：静态 TS 表（随代码评审）优先；用户自定义模型允许在 `localStorage` 存少量覆盖（可选，不建议第一版做 UI）。

### 5.4 避免动画冲突与频繁触发

当前已有基础：`setEmotion` 500ms 同情绪去重 / 200ms 异情绪间隔（[`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts#L716-L724)）、motion 优先级 FORCE/NORMAL、口型接管嘴部、ambient 让位。Expression Engine 建议在其上收敛为**单一调度器**：

| 规则 | 建议值 | 理由 |
|---|---|---|
| 单表演票据 | 同时只有 1 个 `Performance` | 避免 motion/expression/param 三套 rAF 互相覆盖 |
| 优先级 | `AI 显式 > 业务事件 > 回复完成 > 用户点按 > 预判 > ambient > idle` | 高优先级可打断低优先级；同级不打断 |
| 去重 | 同情绪 1.5s 内忽略；同来源 800ms 内忽略 | 比现有 500ms 更保守，减少"抽搐" |
| 异情绪排队 | 最多 1 个，超过丢弃最旧 | 流式/连续事件下不堆积 |
| 冷却 | happy 4s / sad 6s / surprised 8s / wink 10s | 高频情绪降频，稀有情绪保留惊喜 |
| 置信度门槛 | `confidence >= 0.5` 才允许非 neutral | 关键词 0.5、括号 0.8、标签 1.0、类型启发 0.3 |
| 流式策略 | 只在首个 token / 工具开始 / 句末触发；最小间隔 800ms | 现在流式期间可能多次 thinking |
| 口型保护 | `lipSyncActive` 期间嘴部参数只由 lipSync 写；结束后 300ms 交叉淡化 | 现有逻辑保留 |
| 复位 | 瞬时情绪 3s 回 neutral；thinking 保持到回复结束/失败；neutral/wink 不复位 | 现有规则保留，补"失败也复位" |
| motion 结束 | 监听 motion 完成/超时（`motion` 返回 Promise）→ 释放票据 | 避免票据永久占用 |
| ambient | 表演期间与结束后 1.2s 暂停；idle group 继续禁用 | 现有 ambient 让位逻辑保留 |

**冲突矩阵**：

| 正在执行 | 新事件 | 处理 |
|---|---|---|
| motion（FORCE） | 同/低优先级 emotion | 忽略或排队（最多 1） |
| motion（FORCE） | 更高优先级 emotion | 打断：先 `stopAllMotions()`，再播新动作 |
| 参数补间 | 新 emotion | 取消旧 rAF，从当前值继续补间（不要跳变） |
| lipSync | 任何 emotion | 表情可切，但嘴部参数跳过；口型结束后再补表情嘴型 |
| ambient（NORMAL） | 任何 emotion | ambient 让位（现有） |
| 点按 | 正在回复 | 点按降为 NORMAL，不打断回复表情 |
| 切换角色/加载中 | 任何 emotion | 只记录 `pendingEmotion`，模型 ready 后补播一次 |

### 5.5 不支持时的 neutral 降级

- **expression 不支持**：不调用 `model.expression`，改用参数预设；参数也不支持 → `neutral` 参数复位。
- **motion 不支持**：**不再回退 idle**（当前 `playEmotionMotion` 会回退 idle，造成"表情变了但人突然站好"）。保留 ambient，让面部参数承担表达。
- **整个模型不支持该情绪**：`ResolvedPerformance` 标记 `degradedFrom`，运行时只在面部做 neutral + 轻微呼吸，不播放无关动作。
- **AI 显式指定了不存在的动作/表情**：静默忽略 + 计数（`expression-miss` / `motion-miss`），不报错、不阻塞。

### 5.6 验收指标（Expression Engine）

| 指标 | 口径 | 目标 |
|---|---|---|
| 标签命中率 | `[表情:x]` 解析成功 / 含标签回复 | ≥ 99% |
| 关键词误判率 | 人工标注 100 句，否定/反讽样本 | ≤ 10% |
| 降级率 | `degradedFrom != null` / 表演次数 | 记录并按模型分布；sleepy/wink 允许高 |
| 动画冲突 | 1s 内被覆盖的表演次数 | ≤ 1% |
| 抽搐率 | 同情绪 1.5s 内重复触发次数 | 0 |
| 首表演延迟 | 事件→motion 开始 | ≤ 100ms（资源已预取） |
| 失败影响 | Live2D 异常导致的消息失败 | 0（所有调用 try/catch，业务不感知） |

---

## 6. Part 11：Character Explorer → Detail → Conversation

### 6.1 信息架构

把"角色"从"Agent 面板里的一个 tab"提升为与对话并列的一级对象，但**不新增独立产品**：三个视图共用同一份角色目录、同一个 Live2D 单例、同一套事件。

```
Character Explorer（角色浏览）
  ├─ 搜索 / 乐队 / 服装筛选
  ├─ 角色卡（名字、乐队、服装、能力徽标、使用中）
  └─ 点击 → Detail

Character Detail（角色详情）
  ├─ 大舞台（角色 + 点按互动 + 表情预览）
  ├─ 角色资料（世界观/性格/语气/背景/关系）
  ├─ 能力清单（该模型支持哪些表情/动作，sleepy/wink 缺失时标注）
  └─ 「开始对话」→ Conversation

Conversation（对话）
  ├─ PC：对话主列 + 右侧窄角色栏（可折叠），角色栏顶部有「角色」入口 → Explorer
  ├─ 移动：沉浸角色背景 + 最新消息卡（≤36dvh）+ 输入条
  └─ 点角色 → Detail（不是弹出选择列表）
```

**状态机**（建议放在 AIChat 的页面级状态，不引入路由依赖）：

```ts
type CharacterView = "explorer" | "detail" | "conversation";
interface CharacterNavState {
  view: CharacterView;
  model: string;          // 当前查看/使用的模型
  returnTo: CharacterView; // Detail 返回目标
  source: "panel" | "immersive" | "settings";
}
```

- 进入 Explorer 不卸载对话；返回 Conversation 保持消息滚动位置。
- Detail 是"预览态"：可以试表情/动作，但**不改变当前对话角色**，直到点"开始对话"才 commit。
- 移动端返回键/手势：Detail → Explorer → Conversation，逐级返回，不直接退出。

### 6.2 Explorer（角色浏览）

| 项 | PC | 移动 |
|---|---|---|
| 容器 | Agent 面板全宽（约 398px）或对话主列替换 | 全屏页面，顶栏 52px |
| 布局 | 2 列网格（卡片 180×220），乐队分组标题 | 2 列网格（卡片 165×200），纵向滚动 |
| 卡片 | 角色名 + 乐队 + 服装 + 能力点（sleepy/wink 缺失用 1.5px 图标提示）+ "使用中" | 同 PC，去掉次要说明 |
| 搜索 | 顶部输入框（名字/模型名/乐队） | 顶部搜索 + 筛选 chip |
| 筛选 | 乐队 chip + 服装 chip（casual/summer 等） | 同 PC，横向滚动 chip |
| 空态 | "没有匹配的角色" + 清除筛选 | 同 PC |

**Still 规则**：卡片 `bg-surface` + 1px `border-line` + `rounded-card`（20px）+ `shadow-soft`；不使用玻璃、不使用渐变底；选中态只用 1px 边框 + `fg` 文字，不用彩色底；字号最小 12px。

### 6.3 Detail（角色详情）

| 区域 | 内容 | 行为 |
|---|---|---|
| 舞台 | 角色占容器高度 ≥70%；`touch-none` 保留点按/拖拽 | 点按头/身触发预览表情；拖拽旋转 |
| 头部信息 | 名字、乐队、服装、模型名（mono） | 模型名可复制 |
| 能力区 | "本模型支持：开心/难过/…"；缺失项灰显 | 点击情绪 chip 可预览（走 Expression Engine，不写回对话状态） |
| 资料 | 7 个字段（同现有 LoreDetail） | 长文可展开；生成中显示骨架 |
| 主 CTA | "开始对话"（primary）；次 CTA "设为默认"（secondary） | 开始对话 → commit 模型 + 返回 Conversation |
| 加载/失败 | 骨架 + 进度；失败显示"角色暂不可用" + 重试 + "仅文字对话" | 不显示贴图集 |

**PC/移动统一**：同一组件 `CharacterDetail`，PC 放在面板内（宽度 398），移动全屏；舞台高度用 `clamp(280px, 46dvh, 520px)`，资料在下方滚动。**不再使用舞台内浮层**。

### 6.4 Conversation（对话）

**PC**
- 对话主列保持现状；右侧角色栏宽 320–360px，可折叠。
- 角色栏顶部：角色名 + "角色"入口（→Explorer）+ 折叠按钮。
- 角色栏主体：舞台（角色高度 ≥70%）+ 底部一个"切换角色"文字按钮（→Explorer），**不展开列表**。
- 角色栏底部：当前情绪/最近动作的轻量状态（可选，12px，`fg-muted`），用于调试与透明感。

**移动**
- 沉浸态：角色背景 + 最新消息卡（`max-h-[36dvh]`）+ 输入条；保持现有结构。
- 消息卡上沿不得高于角色胸部：用角色包围盒动态计算 `cardTop`，或把卡片改为底部 Sheet（可下拉收起）。
- 提供"看角色"手势：上滑消息卡收起，角色全屏可点；下滑恢复。
- "切换角色"从胶囊改为 Detail 入口；Explorer 是全屏页，不再浮在角色上。

**统一逻辑**
- 同一 `CharacterNavState`；平台只决定容器（右侧栏 vs 全屏页）。
- 同一 `commitCharacter(model)` 事务：prepare → 校验 → 预加载 → crossfade → 持久化；失败回滚。
- 同一 Expression Engine：Conversation 的 AI 事件、Detail 的预览、Explorer 的卡片徽标都读同一份 `ModelCapability`。

### 6.5 与现有组件的迁移映射

| 现有 | 目标 | 迁移方式 |
|---|---|---|
| `Live2DStage` 的舞台部分 | `CharacterStage` | 抽出 canvas 容器 + 加载/失败/poster，供 Detail/Conversation 复用 |
| `Live2DStage` 的选择列表 | `CharacterExplorer` | 移到独立视图；舞台内只留入口按钮 |
| `Live2DStage` 的 LoreDetail | `CharacterDetail` 的资料区 | 直接复用，改为可展开 |
| `Live2DBackground` | Conversation 移动背景 | 保留，增加 `cardTop` 安全区协议 |
| 胶囊按钮 | "切换角色"入口 | 点击进入 Detail，不再展开浮层 |
| AgentPanel 的 Live2D tab | Explorer/Detail 容器 | tab 内渲染 `CharacterExplorer`，选中后渲染 `CharacterDetail` |
| 移动 Agent sheet | 全屏页 | Live2D 相关视图改为全屏，避免"sheet 里再浮层" |

### 6.6 Still 设计语言落地规则

| 维度 | 规则 |
|---|---|
| 颜色 | 只用语义 token：`bg/surface/sunken/line/fg/fg-muted/fg-faint`；强调色只用于主 CTA 与"使用中"，面积 ≤1% |
| 层级 | 页面用不透明 `bg/surface`；浮层仅用于临时菜单；**角色选择不再用浮层** |
| 圆角 | 卡片 `rounded-card`（20）+ 1px `border-line`；按钮/输入 10–12；胶囊仅用于状态 |
| 字号 | 最小 12px；正文 14–15px；角色名 16–18px；模型名 12px mono |
| 阴影 | 只用 `shadow-soft`（卡片）/`shadow-float`（临时浮层）；不使用彩色光晕 |
| 动效 | 进入 200–250ms，退出比进入快 30%；`kfade/kpop/kslideUp` 复用；尊重 `prefers-reduced-motion` |
| 密度 | 每屏只允许一档：Explorer 紧凑（行高 6/间距 8），Detail 宽松（16/20） |
| 文案 | 中文短句；不做全大写 eyebrow；不用 emoji 代替图标；错误文案给"下一步"（重试/仅文字对话） |
| 图标 | 统一 1.5px 描边、16/20px；角色能力缺失用 1.5px 图标 + 灰字，不用红色警告块 |

---

## 7. 模型资源校验、失败降级与切换事务

### 7.1 资源校验清单

**buildData（Cubism2）**

| 检查 | 规则 | 失败处理 |
|---|---|---|
| HTTP | 200；`content-type` 为 JSON；非 HTML | 视为模型不可用 |
| 结构 | `Base` 存在；`model` 必填；`textures` 非空 | 拒绝加载，错误"模型数据不完整" |
| 数量 | `textures` 1–2；`motions` ≤ 200；`expressions` ≤ 100 | 超限拒绝（防异常资源） |
| 路径 | `model/motion` 去 `motion/` 前缀与 `.bytes`；texture `.bytes→.png` / 无扩展补 `.png` | 现有 `assetUrl` 已处理 |
| moc | 大小 100KB–4MB；magic/头部可解析 | 拒绝并上报 |
| texture | 可解码；尺寸 256–2048；宽高为 2 的幂（bestdori 为 1024） | 404 用透明图兜底，但**不用于 poster** |
| physics | JSON 可解析；可选 | 缺失不阻塞 |
| motion | `.mtn` JSON 可解析；动作名去重 | 单个失败跳过，计数 |
| expression | `.exp.json` JSON 可解析 | 单个失败跳过 |
| 版本指纹 | `model + moc fileName + moc size` 或 buildData 内容 hash | 用于本地缓存失效 |

**model3（Cubism3/4）**：`FileReferences.Moc/Textures` 必填；`Expressions[].Name/File`；`Motions[].File`；`HitAreas` 可选。校验逻辑同 buildData。

**第三方 URL**：只允许公网 http(s)；`proxyGuard` 已拒绝内网与 HTML/XML/SVG；还需校验重定向后的最终 host，防止 30x 绕过。

**poster 校验（P0 修复）**：
- **禁止** `poster = textures[0]`；bestdori 贴图是部件图集（图 12）。
- 推荐：模型首次 `ready` 且完成一次 `fit` 后，用 `app.renderer.extract.canvas(stage)` 或 `canvas.toDataURL("image/webp", 0.9)` 截一帧，缩放到宽 512，存 IndexedDB（key = model + version），作为 poster。
- 兜底：如果截帧失败，用**纯色/渐变占位 + 角色名**，不要显示贴图集。
- 可选：bestdori 角色立绘接口（若合规）作为首装 poster；截帧方案零额外网络、跨模型一致，优先。

### 7.2 加载失败降级为"纯对话"

定义三档运行模式：

| 模式 | 条件 | UI | 行为 |
|---|---|---|---|
| `live` | 模型 ready | 正常舞台/沉浸背景 | 全部表情/动作/口型 |
| `static` | 上下文丢失恢复中、或一次加载失败但 poster 可用 | 显示渲染帧 poster + 底部轻提示 | 停渲染；TTS 正常播放但无口型；点按无效 |
| `text` | 连续失败 ≥2、或运行时脚本失败、或用户选择"仅文字" | 隐藏舞台/背景；Agent Live2D tab 显示一行状态卡；移动端退出沉浸布局 | 所有 `setEmotion` 空操作；TTS 走浏览器语音或 `<audio>`；对话主路径不受影响 |

**关键规则**：
- **失败不阻塞发送**：`send()` 不依赖 Live2D；加载失败只影响表现层。
- **一次自动重试 + 退避**：失败后 1.5s 重试一次；仍失败进入 `text`，提供手动"重试"。
- **错误可关闭**：移动沉浸态失败时，状态条可"仅文字对话"一键收起，不再占 25% 屏。
- **不重复请求**：`text` 模式下暂停预取、ambient、gaze；避免弱网雪上加霜。
- **可观测**：记录 `model-load-fail`、`runtime-fail`、`poster-fail`、`fallback-mode`，按模型/网络类型聚合。

### 7.3 切换角色事务（prepare / commit / rollback）

现状问题：
- `pickChar` 先 `saveLive2dModel(model)` 再 `loadModel`（[`Live2DStage.tsx`](../src/components/Live2DStage.tsx#L258-L270)）。
- `startLoad` 一开始就把 `state.modelName` 设为新模型（L833），失败后状态是"error + 新模型名"。
- 新模型失败时旧模型仍在画面（交叉淡化只在成功后），但选中态/持久化已指向失败模型 → **画面与选择不一致**。

建议事务：

```
prepare(model):
  token = ++switchToken
  cap = await fetchAndValidate(model)          // buildData + settings
  poster = await getPoster(model) || captureLater
  candidate = await createModelOffStage(cap)   // 不上舞台、不淡出旧模型
  preload = await warmFirstScreen(cap)         // idle + 当前情绪，可超时跳过

commit(candidate):
  if (token !== switchToken) { dispose(candidate); return }  // 被更新请求取代
  crossfade(old, candidate, 240ms)
  state = { status:"ready", modelName:model, capability:cap, poster }
  saveLive2dModel(model)                        // 只有成功才持久化
  emitCharacterChanged(model)

rollback(error):
  dispose(candidate); releaseTextures(candidate)
  state = { status: oldReady ? "ready" : "error", modelName: oldModel }
  // 选中态回到 oldModel；toast "角色切换失败，已保留 <oldName>"
  // 不写 localStorage
```

**并发与快速点选**：
- 单飞：同一时间只允许一个 `prepare`；新的切换请求取消旧的（token 机制已存在，补 abort）。
- 最后一次生效：用户连续点 5 个角色，只为最后一个 commit；中间候选全部 dispose + 回收纹理。
- 超时：`prepare` 每阶段独立超时（settings 8s / moc 20s / texture 15s），不要只靠整体 30s。
- 回滚不重建旧模型：旧模型一直在舞台上，rollback 只是丢弃候选，**不要** `dispose` 旧模型。
- 失败提示：12px，`fg-muted`，3s 自动消失；提供"重试"。
- 埋点：`switch_prepare_ms`、`switch_commit_ms`、`switch_rollback`、`switch_stale_drop`。

### 7.4 建议的运行时状态扩展

```ts
export type Live2dMode = "live" | "static" | "text";

export interface Live2dCoreState {
  status: "idle" | "loading" | "ready" | "error";
  mode: Live2dMode;              // 新增：运行模式
  error?: string;
  emotion: EmotionKey;
  modelName: string;
  poster?: string;               // 必须是渲染帧，不是贴图集
  degraded?: boolean;
  capability?: ModelCapability;  // 新增：当前模型能力
  lastPerformance?: {            // 新增：观测/调试
    emotion: EmotionKey;
    expression?: string;
    motion?: string;
    degradedFrom?: string;
    at: number;
  };
}
```

---

## 8. 实施顺序与风险

### 8.1 建议顺序

1. **P0 修复 poster**：渲染帧截取 + IndexedDB 缓存；失败不再显示贴图集。先用现有 25 个模型回归。
2. **P0 移动选择改页**：把舞台内浮层替换为 Detail 页/全屏 Sheet；舞台内只留入口。同步调整沉浸态卡片安全区。
3. **P1 Expression Engine 最小版**：新增 `EmotionIntent`/`ModelCapability`/`ResolvedPerformance`，保留现有 `setEmotion` 作为 Runtime 适配器；先接 AI 标签、业务事件、点按三条高置信来源。
4. **P1 切换事务**：prepare/commit/rollback + 只在成功时持久化；补快速点选与超时。
5. **P1 纯对话降级**：`mode: text`，失败不阻塞发送；移动端可一键收起。
6. **P2 Part 11 三级结构**：Explorer/Detail/Conversation；PC 面板、移动全屏；复用 Stage/Lore。
7. **P2 能力覆盖表**：sleepy/wink 的模型级 fallback；第三方模型动作名映射。
8. **P2 观测**：Expression Engine 指标 + 失败率 + 切换耗时。

### 8.2 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| poster 截帧依赖 WebGL 读回 | 部分设备/隐私模式可能失败 | try/catch；失败用纯色占位，不显示贴图集 |
| 改选择器为页面 | 用户习惯变化、移动端多一次跳转 | 保留胶囊入口；Detail 顶部直接"开始对话"；返回手势 |
| Expression Engine 改触发语义 | AI 表现变化、回归面大 | 先 shadow 模式记录"新旧映射差异"，再切主路径 |
| motion 不再回退 idle | 部分模型"表情变了人不动"更明显 | 用参数 + 呼吸/眨眼补足；sleepy/wink 做覆盖表 |
| 切换事务增加等待 | 用户点选后反馈变慢 | 先显示候选名字/骨架，旧角色保持；commit 后 crossfade |
| 移动端卡片安全区动态计算 | 不同模型包围盒差异 | 用模型高度比例 + 固定下限（如 40dvh），不要硬编码像素 |

---

## 9. 附录

### 9.1 关键代码位置

| 关注点 | 位置 |
|---|---|
| 舞台/选择面板/资料 | [`Live2DStage.tsx`](../src/components/Live2DStage.tsx) |
| 移动沉浸背景 | [`Live2DBackground.tsx`](../src/components/Live2DBackground.tsx) |
| 懒加载门面/状态镜像 | [`live2dCore.ts`](../src/lib/live2dCore.ts) |
| 运行时/PIXI/模型加载/表情/口型/降级 | [`live2dCoreImpl.ts`](../src/lib/live2dCoreImpl.ts) |
| 资源 URL/settings/情绪预设/标签/指令 | [`live2d.ts`](../src/lib/live2d.ts) |
| 埋点 | [`live2dMetrics.ts`](../src/lib/live2dMetrics.ts) |
| 贴图回收 | [`live2dVram.ts`](../src/lib/live2dVram.ts) |
| 业务事件 | [`avatarEvents.ts`](../src/lib/avatarEvents.ts)、[`live2dBridge.ts`](../src/lib/learning/live2dBridge.ts)、[`feedback.ts`](../src/lib/learning/feedback.ts) |
| AI 工具 | [`live2dPlugin.ts`](../src/lib/agent/plugins/live2dPlugin.ts) |
| 提示词 | [`live2dSkill.ts`](../src/lib/skills/live2dSkill.ts) |
| 代理/缓存 | [`worker.js`](../worker.js#L777-L900)、[`proxyGuard.ts`](../src/lib/proxyGuard.ts) |
| 对话接线/沉浸布局 | [`AIChat.tsx`](../src/components/AIChat.tsx#L1839-L1940)、[`AIChat.tsx`](../src/components/AIChat.tsx#L4996-L5001)、[`AIChat.tsx`](../src/components/AIChat.tsx#L5281-L5304) |
| 面板容器 | [`AgentPanel.tsx`](../src/components/AgentPanel.tsx#L1031-L1070)、[`AIChat.tsx`](../src/components/AIChat.tsx#L6248-L6322) |

### 9.2 截图索引

| 文件 | 内容 |
|---|---|
| `01-desktop-chat.png` | 桌面普通对话，Agent 面板关闭 |
| `02-desktop-live2d-stage.png` | 桌面 Live2D 舞台 |
| `03-desktop-picker.png` | 桌面角色选择面板（遮挡下半身） |
| `04-desktop-lore.png` | 桌面角色资料 |
| `05-mobile-immersive.png` | 移动沉浸对话（消息卡遮挡躯干） |
| `06-mobile-live2d-stage.png` | 移动 Agent 面板舞台（大量空白） |
| `07-mobile-picker.png` | 移动角色选择面板（遮挡 34% 角色） |
| `08-desktop-tap-body-happy.png` | 桌面点身体→开心 |
| `09-desktop-tap-head-surprised.png` | 桌面点头部→惊讶 |
| `10-mobile-tap-head-surprised.png` | 移动点头部→惊讶 |
| `11-desktop-load-failure-poster.png` | 加载失败兜底：显示贴图集（P0 证据） |
| `12-poster-source-texture-atlas.png` | bestdori 贴图原图：拆散部件，不是立绘 |

### 9.3 复现命令（本地）

```bash
npm ci
npx vite --port 5173
# 容器内需经 HTTP 代理访问 bestdori 时，用一个同源网关把 /api/live2d/* 转发到 bestdori，
# 其余请求转给 vite；本报告的截图使用该方式（不影响产品代码）。
# 埋点：打开 ?l2d_metrics=1 或 localStorage.setItem("kimo_l2d_metrics","1")
# 查看：window.__l2dStats()
```

### 9.4 边界声明

- 本报告不修改 `public/lib/live2d*.min.js`、不升级 `pixi.js` / `pixi-live2d-display`、不改锁定依赖。
- 不修改业务事件语义、不修改 `sharedTicker` 与口型 hook。
- 截图中的耗时数字来自容器代理 + SwiftShader 软渲染，**只用于说明"有加载态/有降级"，不作为性能基线**；性能口径见 [`live2d-audit-round1.md`](./live2d-audit-round1.md)。
- `Part 11`、Explorer/Detail/Conversation 为本次集成方案建议，尚未落地代码；落地需按 8.1 的顺序单独评审。
