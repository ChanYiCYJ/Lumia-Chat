# Lumia 多端客户端：端侧最优解与功能实用性判断

- **状态**：V1 讨论稿（端侧输入，待架构评估）
- **作者**：多端工程师
- **日期**：2026-12-16
- **读者**：架构复用师（主）、团队协调者、视觉设计、前端开发、工程交付、云端测试
- **性质**：**这是交给架构复用师的输入，不是最终架构决定**。本文只描述「每端最优解」与「端侧对 core 的诉求」，core / 壳边界、端口契约、改造成本由架构复用师评估。
- **范围**：Web（浏览器）、Windows、macOS、Android。不含 iOS、Linux（明确不在本期范围）。

---

## 0. 结论先行

### 0.1 各端定位

| 端 | 一句话定位 | 主场景 | 明确不追求 |
|---|---|---|---|
| Web | 零安装入口与跨设备兜底 | 试用、临时会话、分享链接、公共电脑 | 离线大库、后台长任务、系统级提醒 |
| Windows | 主力工作台 | 长文/产物生产、知识库整理、多任务并行、本地 MCP | 与 Web 像素一致、移动端式单栏 |
| macOS | 同源的工作台，形态更「系统化」 | 与 Windows 相同，叠加菜单栏、Keychain、拖拽、系统分享 | 与 Windows 完全相同的窗口/菜单形态 |
| Android | 随身复习机 + 碎片对话 | 通勤复习、语音/朗读、拍下即记、通知提醒 | 长文编辑、并排面板、本地 MCP 桥接、悬浮窗 |

一句话：**Web 保证「能用」，桌面保证「能干重活」，Android 保证「每天都打开」**。三者不是同一份 UI 的三次缩放。

### 0.2 五条端侧结论

1. **语义一致，形态不同。** 数据模型、工具调用结果、复习调度必须完全一致；窗口、键位、面板、安全区按端给最优解。判据是「同一操作在不同端得到同一结果」，不是「长得一样」。
2. **存储与密钥是唯二「不做就会丢数据/泄密钥」的端口**，优先级高于任何视觉差异化。现状是 411 处 `localStorage` 直接调用、密钥明文存在浏览器；桌面壳里这等于把数据放在「用户清缓存就没了」的位置。
3. **后台生命周期决定了 Agent 体验的上限。** 深度搜索、长文生成、多轮工具调用可能超过 30 秒；Web 关标签即中断，Android 后台随时被杀，桌面关窗未必退出。这不是 UI 问题，需要产品规则 + 端口语义先定。
4. **文件系统与 MCP stdio 是桌面唯一无法被 Web/Android 替代的真差异**：文件夹级知识库、本地 stdio MCP 直连、拖拽导入、导出到指定目录。Android 应主动放弃这两项，而不是做半成品。
5. **通知把 Android 变成复习主设备，Web 明确不做系统提醒。** 桌面用原生 toast，Android 用通知渠道 + 本地调度；Web 只做应用内提示，不做 Web Push（需要服务端与订阅，成本远大于价值）。

### 0.3 最需要架构复用师回答的三个问题

1. **存储端口是否允许「同步 façade + 异步落盘」的分层？** 现状 411 处同步 `localStorage`，直接改异步是全局重构；不同步改则桌面/Android 的大数据与原子写无法落地。
2. **密钥是否独立于普通存储成为独立端口？** 它必须异步、可失败、可迁移（OS 钥匙串 / Android Keystore），和 KV 混在一起会让「读设置」也可能触发系统授权弹窗。
3. **「长任务在后台继续」是否进入 core 语义？** 若进，需要 run 状态机 + 恢复协议；若不进，就要在每端明确「离开即中断」并做用户提示，避免用户以为 AI 还在干活。

---

## 1. 基线与约束（基于当前代码实测）

| 事实 | 证据 | 对多端的含义 |
|---|---|---|
| 纯前端，数据全部落 `localStorage` | `src/lib/*` 共 411 处 `localStorage` 调用，约 89 个 `kimo_*` key | 桌面 WebView 缓存被清、Android 清除应用数据 = 全量丢失；容量上限（约 5–10MB）撑不住长会话 + 产物全文 |
| 无文件系统抽象，导入导出靠 `<input type=file>` + Blob 下载 | `src/components/AgentPanel.tsx:697`（导出）、`:718`（导入）；`src/lib/kb.ts:32` `downloadText` | 桌面的「文件夹即库」「导出到指定目录」无法用现有实现表达，必须新增 file 端口 |
| 无任何系统通知 | 全仓 `Notification` 0 处 | 复习提醒、长任务完成提醒全部缺失；Android 上这是最大的留存短板 |
| 无跨上下文同步 | 无 `storage` 事件监听、无 `BroadcastChannel` | Web 多标签、桌面多窗口会互相覆盖（`srs.ts` 只有修订号重试，其他模块没有） |
| MCP 仅 HTTP/SSE，且要求桥接 | `src/lib/mcp/types.ts:1-6`、`src/lib/mcp/client.ts:73-84`（HTTPS 页面禁止 `http://`） | 桌面可做 stdio 直连（真差异）；Android 只能远程 HTTP(S)，本地桥接基本不可用 |
| Live2D 懒加载、有低配降级 | `src/lib/live2dCore.ts:1-50`（动态 import pixi、`isLowPerfDevice`）、`src/lib/perf.ts:14` | 桌面可全开；Android 中低端需默认关闭或 30fps/半分辨率；多窗口需要跨窗口事件通道 |
| 响应式以 1024px 断点 + `env(safe-area-inset-*)` 为主 | `src/components/AIChat.tsx:1801`、`index.html` viewport、`src/index.css:351-357`（14 处 safe-area） | 桌面多窗口/可拖宽需要「容器宽度」而非「窗口宽度」；Android 16 强制 edge-to-edge 后纯 CSS `env()` 不足以拿到 insets |
| 输入框无输入法组合态判断 | `src/components/AIChat.tsx:5464-5469`：`Enter && !shiftKey` 直接发送 | 中文/日文输入法选词按 Enter 会误发送。桌面与 Android（拼音键盘）都会命中，属于必须先修的跨端输入问题 |
| 附件只支持 Markdown 文件 | `src/components/AIChat.tsx:5451-5457`（`accept=".md"`），无粘贴图片、无拖拽 | 桌面「截图粘贴/拖文件」、Android「分享图片进来」都缺失，属于端侧输入能力缺口 |
| 产物网页预览 iframe 同时开 `allow-scripts` + `allow-same-origin` | `src/components/ArtifactDetail.tsx:439-444` | 在浏览器里等价于无沙箱；在带原生 IPC 的壳里是提权风险，桌面/Android 必须收紧 |
| 边缘代理是跨端共享依赖 | `worker.js` 承接 `/api/deepseek/*`、`/api/notion/*`、`/api/tts`、`/api/image/*`、`/api/live2d/*`、`/api/*` 回源 | 三个壳都需要同一套代理；代理地址现在写死 `/api`，桌面/Android 需要可配置 base |
| 已有的自愈与降级 | `src/lib/storageGuard.ts`（写失败事件）、`src/lib/agent/checkpoint.ts`（工具步骤、10 分钟 stale）、`src/lib/ttsCache.ts`（IndexedDB + LRU） | 这些是端侧可复用的基础：存储失败提示、任务中断恢复、音频缓存，不必重造 |

**三条硬约束**（端侧必须接受）：

- 所有端复用同一套 Web 产物，不维护四份 UI。
- 代理（Cloudflare Worker）在可预见期内是共享依赖；客户端离线时联网类功能整体不可用，必须显式降级而不是转圈。
- 数据默认只在本机；跨设备用现有 Notion 备份通道，不自建同步服务。

---

## 2. 能力与交互差异矩阵

### 2.1 一页速查

| 维度 | Web | Windows | macOS | Android |
|---|---|---|---|---|
| 窗口模型 | 浏览器标签页，单页面路由；多标签 = 多写者 | 主窗口 + 托盘 + 可选置顶角色窗；单实例 | 单窗口 + 菜单栏；关窗不退进程 | 单 Activity 全屏；分屏/自由窗口；返回手势 |
| 输入方式 | 鼠标键盘；`.md` 文件选择；无粘贴图片 | 键鼠 + 拖拽 + 截图粘贴 + 多显示器 | 同 Windows + 触控板手势 + Services | 触屏 + 拼音 IME + 语音输入 + 分享进入 |
| 快捷键 | 浏览器组合受限；当前只有 Enter/Esc | 菜单栏 + 全局唤起 + 托盘 | Cmd 体系 + 菜单栏 + 全局唤起 | 触屏优先；外接键盘复用子集；返回键语义 |
| 文件系统 | 无真实 FS；`<input file>` + 下载 | 完整读写 + 用户选目录 + 文件关联 | 完整 + 安全书签 + iCloud Drive | Scoped Storage + SAF + 分享/MediaStore |
| 通知 | 页面存活时才可能；需权限；不做 | 原生 toast（Action Center），需安装态 | 通知中心，需签名 | 通知渠道 + 权限 + 本地调度（复习主通道） |
| 后台生命周期 | 标签后台节流/休眠；关闭即中断 | 关窗≠退出；可阻止睡眠；单实例 | 关窗不退；App Nap 需声明；休眠唤醒 | 随时被杀；长任务需前台服务；旋转重建 |
| 安全区 | 移动浏览器 `env(safe-area)`；桌面为 0 | 无 notch，但有 DPI/Snap/自绘标题栏 | 刘海 + 红绿灯占位 + 全屏切换 | Android 15/16 强制 edge-to-edge，insets 必须由壳注入 |
| 性能上限 | 单线程 + 浏览器配额；Live2D 可跑但看 GPU | WebView2 + D3D11，中高；远程桌面可能软渲染 | WKWebView + Metal，Apple Silicon 最强 | WebView 版本碎片 + 内存/发热敏感；低端需默认关 Live2D |
| 分发与更新 | 部署即更新 | 安装包 + 签名 + 自动更新 + WebView2 依赖 | dmg + 公证 + 自动更新 | AAB/APK + targetSdk 37 + 商店政策 |

### 2.2 逐维度：事实 → 含义 → 决策

#### 2.2.1 窗口模型

| 端 | 事实 | 对产品的含义 |
|---|---|---|
| Web | 一个标签一个实例；多标签共享同一 `localStorage`，无变更广播 | 同一会话在两标签打开会互相覆盖（`srs.ts` 有修订号，其他模块没有）。需要「最小跨上下文同步」或明确的「另一标签已更新，请刷新」提示 |
| Windows | Tauri 可多窗口、托盘、置顶、单实例；关闭按钮语义由我们定义 | 主窗口关到托盘、置顶角色窗、快速输入窗是桌面独有形态；但多窗口 = 多个 WebView 写同一份存储，必须单写者或串行化 |
| macOS | 关窗保留进程是系统惯例；`Cmd+W` vs `Cmd+Q` | 不能照搬 Windows「关窗即退出」；Dock 点击恢复；全屏/分屏要能用 |
| Android | 单 Activity，返回手势、最近任务卡片、分屏/自由窗口、旋转重建 | 返回键必须映射为「关闭抽屉/面板」，不能让用户直接退出丢草稿；最近任务缩略图会暴露会话内容，敏感场景需要可选遮挡 |

**决策**：窗口与面板形态按端定制；布局以**容器宽度**驱动（现有 1024 断点可保留为 Web 初值），桌面可拖宽（已有 `kimo_ai_agent_width`）时不依赖窗口宽度。多窗口的数据一致性走端口能力，不在 UI 层各自打补丁。

#### 2.2.2 输入方式

| 端 | 事实 | 缺口 |
|---|---|---|
| Web | 键鼠为主；`.md` 附件；无粘贴图片、无拖拽到输入框 | 截图/图片进入对话缺失 |
| Windows | 拖拽、截图粘贴、系统听写、多显示器 | 拖拽与粘贴未实现；输入法组合态未处理 |
| macOS | 同 Windows + 触控板左右滑（浏览器后退手势可能误触） | 同上 |
| Android | 拼音/九宫格 IME、语音输入、相机、分享进入、长按选择 | 分享入口未实现；组合态未处理；无图片附件 |

**决策**：输入层统一为「文本 + 附件（文本/图片）」模型，但入口按端给：桌面拖拽/粘贴、Android 分享/相机、Web 文件选择。**所有端先修输入法组合态**（`isComposing` / `keyCode 229` 判断），这是正确性问题，不是体验优化。

#### 2.2.3 快捷键

现状只有 Enter 发送、Escape 关闭、重命名 Enter/Esc（`AIChat.tsx:5464`、`:5629`、`:5812`），没有任何命令层。

| 端 | 该端最优解 | 不做什么 |
|---|---|---|
| Web | `Ctrl/Cmd+K` 命令面板、`Ctrl/Cmd+N` 新会话、`Esc` 关闭层、`Shift+Enter` 换行 | 不做全局唤起（浏览器不允许） |
| Windows | 菜单栏可见快捷键、`Ctrl+,` 设置、`Ctrl+K` 命令面板、全局唤起（默认 `Ctrl+Alt+Space`，可改）、`Ctrl+滚轮` 字号 | 不与系统 `Win+方向`、`Alt+Tab` 抢键 |
| macOS | `Cmd` 体系、菜单栏展示、全局唤起默认 `Option+Space`（避开 Spotlight）、`Cmd+Q` 退出前确认进行中任务 | 不做 Touch Bar |
| Android | 触屏优先；外接键盘（平板/DeX）复用桌面子集；返回键 = 关闭；长按 = 上下文菜单 | 不做音量键评分（误触且不可发现） |

**决策**：core 只暴露**命令 id 与可用性**（如 `chat.new`、`panel.review`、`chat.send`），键位映射完全留在平台层。**不要**让 core 内建一套键位再在壳里改写，那会变成第二套状态。

#### 2.2.4 文件系统

| 端 | 能力 | 该端最优解 |
|---|---|---|
| Web | 选择文件读取、Blob 下载；File System Access API 仅 Chromium 桌面 | 保持「选择导入 / 下载导出」，不承诺目录 |
| Windows | 完整读写、用户选目录、文件关联、资源管理器集成 | 知识库可选「文件夹库」（Markdown 落盘）；会话/卡片落 `%APPDATA%`；导出到用户选择目录；拖拽导入 |
| macOS | 完整读写 + 沙盒下的安全书签 + iCloud Drive | 同 Windows；用户选的目录要持久书签，否则重启后失权 |
| Android | Scoped Storage、SAF 文档选择、分享、MediaStore | 只做「导入 / 导出 / 分享 / 存相册」；**不做文件夹库**（SAF tree 权限、性能、后台监听成本高，收益低） |

**决策**：文件能力拆三档而不是一个 `fs`：`pick`（读用户选的文件）、`save`（导出/另存）、`vault`（目录级读写，仅桌面）。Android 只实现前两档；Web 只实现 `pick` + `save`（下载）。

#### 2.2.5 通知

| 端 | 能力 | 该端最优解 |
|---|---|---|
| Web | Notification API，需用户手势授权；页面关闭后不可靠；不做 Service Worker | 只做应用内提示（toast/横幅），**不做系统通知** |
| Windows | 原生 toast 进 Action Center，点击可聚焦窗口；需安装态与 AppUserModelID | 长任务完成、失败、复习到期；带「打开会话/开始复习」动作 |
| macOS | UNUserNotificationCenter；需签名应用；受专注模式影响 | 同 Windows，文案更克制（不打扰） |
| Android | 通知渠道 + Android 13+ 运行时权限；本地定时（WorkManager/AlarmManager）；前台服务常驻通知 | **复习提醒是主通道**；任务完成；长任务前台服务 |

**决策**：通知语义三端统一（`review_due` / `task_done` / `task_failed`），呈现与调度按端实现。Web 明确「无系统提醒」，在设置页写清楚而不是假装有。

#### 2.2.6 后台生命周期

| 端 | 事实 | 风险 |
|---|---|---|
| Web | 后台标签定时器被节流到 ≥1s、`rAF` 暂停；关闭标签 = 中断；无 SW 保活 | 用户切走以为在跑，回来发现断了 |
| Windows | 关窗可退可留；可 `powerSaveBlocker` 防睡眠；WebView2 进程独立 | 用户点 X 就退出会中断长任务；托盘常驻需要明确出口 |
| macOS | 关窗不退；App Nap 会节流后台；休眠唤醒后 WebGL 上下文丢失 | 长任务被 App Nap 拖慢；Live2D 唤醒后黑屏 |
| Android | 后台随时被 LMK/Doze/厂商省电杀；WebView 后台暂停 JS；旋转触发重建 | 「AI 干到一半 app 没了」；重复发送；草稿丢失 |

**决策**（建议产品规则，需团队确认）：

- **短任务（≤30s，普通对话）**：各端都不做后台保证，但离开前若有进行中请求，给出一次明确提示。
- **长任务（深度搜索、长文生成、多步工具）**：桌面允许后台继续并阻止睡眠；Android 默认**不承诺**，可选开启「前台服务继续运行」（带常驻通知）；Web 明确提示「离开将中断」。
- 恢复语义依赖现有 checkpoint（`src/lib/agent/checkpoint.ts`），但需要「中断后可见、可继续」的 UI，而不是静默留一条 `stale` 记录。

#### 2.2.7 安全区与系统栏

| 端 | 事实 | 该端最优解 |
|---|---|---|
| Web | 已用 `viewport-fit=cover` + `env(safe-area-inset-*)` | 保持现状，移动浏览器够用 |
| Windows | 无 notch；自绘标题栏需给系统按钮留位；DPI 125%/150% 常见；Snap Layouts 会改变可用宽度 | 标题栏高度与拖拽区用变量；布局按容器宽度；不写死像素 |
| macOS | 14/16 寸刘海；红绿灯占左上约 78×28；全屏时隐藏 | 自绘标题栏左侧留白由壳注入；全屏切换不跳动 |
| Android | Android 15 起默认 edge-to-edge；Android 16（API 36）强制，无法 opt-out；WebView 中 `env()` 在部分版本返回 0 | 由壳读取 `WindowInsets` 并注入 CSS 变量（状态栏/导航栏/IME），CSS 只做兜底 |

**决策**：安全区不能只靠 CSS `env()`。端口需要「insets 变化」事件（初始值 + 变化回调），桌面注入标题栏高度，Android 注入系统栏/IME insets。现有 14 处 `env()` 保留为 Web 兜底。

#### 2.2.8 性能上限

| 端 | 上限与瓶颈 | 端侧策略 |
|---|---|---|
| Web | 单线程；主包与懒加载 chunk 受网络影响；Live2D 依赖 GPU，集显/省电模式会掉帧 | 保持 pixi 懒加载；低配走 30fps/半分辨率；后台暂停渲染（已有 `visibilitychange`） |
| Windows | WebView2（Chromium）性能接近 Chrome；远程桌面/老核显可能回落软件渲染 | 启动时探测 WebGL 渲染器，失败则关闭 Live2D 并提示；内存预算宽松 |
| macOS | WKWebView + Metal；Apple Silicon 强，Intel 集显需降级 | 按 `isLowPerfDevice` + WebGL 探测双条件决定档位 |
| Android | WebView 版本碎片（老机可能 < 100）；内存与发热敏感；Live2D 纹理易 OOM | 低端默认关闭 Live2D；开启时 30fps、限制 DPR、后台立即停渲染；流式更新节流沿用（已有 80/150ms） |

**决策**：性能不是「统一画质」，而是**同一份内容按档位呈现**。档位判定上移到平台能力端口（`perfTier`），现有 `isLowPerfDevice`（`src/lib/perf.ts:14`）作为 Web 实现保留。预算建议（待基线实测校准，不在此拍板）：桌面冷启动可输入 ≤2.5s、Web ≤3s；长会话（≥200 条）滚动无 >50ms 长任务；Live2D 桌面 60fps、Android 中端 30fps、低端关闭；Android 单进程内存 ≤400MB。

#### 2.2.9 分发与更新（新增维度，容易被忽略）

| 端 | 事实 | 含义 |
|---|---|---|
| Web | Cloudflare Workers 部署即生效 | 无版本碎片，但用户可能带着旧缓存 |
| Windows | 安装包 + 代码签名 + 自动更新；依赖 WebView2 运行时（Win10 需引导安装） | 未签名会被 SmartScreen 拦；更新是修代理地址/证书的唯一手段，**必须有** |
| macOS | dmg + 公证（notarization）+ 强化运行时；Apple Silicon/Intel 双架构；自动更新包需签名 | 公证与签名是硬成本；未公证用户需右键绕过，不能作为正式分发 |
| Android | AAB/APK；Capacitor 9 对应 targetSdk 37；升级不能清数据；商店对前台服务/通知有政策要求 | 数据 schema 必须跨版本向前兼容；targetSdk 升级要留时间 |

**决策**：所有端遵守「数据只能向前迁移，旧版本可读新数据的最低要求是忽略未知字段」；桌面自动更新作为 P0 配套，否则端侧修复无法触达用户。

### 2.3 不可移植差异清单（明确不统一）

以下项**不要**为了「一致性」强行抹平，抹平只会双输：

1. Web 没有系统通知 / 全局快捷键 / 托盘 / 后台任务。
2. Android 没有可靠后台、没有文件夹库、不能 spawn 本地进程。
3. 桌面没有「摇一摇/分享到」这类移动入口。
4. macOS 的退出语义、菜单栏、Keychain 与 Windows 不同。
5. 移动端不做并排面板；桌面不做「全屏单栏 + 底部大按钮」。
6. 键位、菜单、标题栏、安全区：各端按系统规范。

---

## 3. 功能实用性判断

### 3.1 判断标准

**四个维度**（每项 1–5 分）：

- **V 用户价值**：该端用户的使用频次 × 强度 × 是否影响主任务完成。
- **F 平台契合**：该端是否有自然入口与系统能力支撑（不是「技术上能做」，而是「用户会在这里做」）。
- **C 成本**：实现 + 长期维护 + 包体 + 分发 + 审核，分越高越贵。
- **R 风险**：数据/安全/合规/审核风险，分越高越危险。

**判定规则**：

| 判定 | 条件 | 附加要求 |
|---|---|---|
| 完整做 | V≥4 且 F≥3 且 C≤3 | 与其它端语义完全一致 |
| 降级做 | V≥4 且（F≤2 或 C≥4） | 必须写清降级形态、入口位置、能力探测与提示；**语义不变**（结果一样，只是入口/形态不同） |
| 不做 | V≤2，或 C=5 且仅 1 端受益，或 F=1 且有替代路径 | 在设置/文档明确说明「此端不支持」，不静默失败 |

**一票否决**（满足任一即不做或重设计）：

1. 同一功能在不同端产生**不同数据结果**（例如移动端只存本地、桌面同步到别处）。
2. 无法验收（没有可观察的通过标准）。
3. 平台政策风险（如 Android 悬浮窗、后台定位、商店禁止的前台服务用途）。
4. 需要**长期双份维护**且无法共享代码/测试。

**三个反问**（写新端侧功能前必须回答）：

1. 去掉它，这个端的用户是否仍能完成任务？（能 → 先不做）
2. 它是否只有这个端能做？（不是 → 优先放在共享层）
3. 用户会不会因为它而更频繁打开这个端？（不会 → 优先级下调）

**反模式清单**（团队内共享）：

- 为了「看起来跨端」给手机加桌面式悬浮控件。
- 用 UA 判断平台，而不是能力探测。
- 把端侧特例写进 core（`if (isAndroid)` 出现在业务层）。
- 用「降级」当借口改变数据语义。
- 一个功能在 4 个端各写一套，且测试只覆盖 Web。

### 3.2 总表

| 功能 | Web | Windows | macOS | Android | 主要理由 |
|---|---|---|---|---|---|
| 对话 | 完整 | 完整 | 完整 | 完整 | 主路径；差异只在输入与窗口 |
| Agent 面板 | 完整（抽屉） | 完整（并排 + 可拖宽） | 完整（并排 + 可拖宽） | 降级（全屏单栏） | 手机宽度不足以并排 |
| 知识库 | 完整（本地 + Notion） | 完整 + 文件夹库（P2） | 完整 + 文件夹库（P2） | 降级（读 + 轻编辑 + 导入导出） | 长文编辑不是手机自然场景 |
| 学习 / 复习 | 完整（提醒弱） | 完整 | 完整 | 完整且**优先级最高** | 复习是高频短会话，天然移动 |
| MCP | 完整（HTTP/SSE） | 完整 + stdio 直连 | 完整 + stdio 直连 | 降级（仅远程 HTTP(S)） | 手机无法 spawn 本地进程 |
| Live2D | 完整（自动降级） | 完整 + 置顶角色窗 | 完整 + 置顶角色窗 | 降级（低端默认关，30fps） | GPU/内存/发热限制 |
| 产物 | 完整 | 完整 + 导出到目录 | 完整 + 导出到目录 | 完整（分享 / 存相册） | 阅读与导出是全端需求 |

### 3.3 逐功能判断

#### 3.3.1 对话（全端完整）

- **V**：5。**F**：5。**C**：低（差异在壳，不在业务）。**R**：低。
- **各端形态**：
  - Web：现状即可，补 IME 组合态与「离开会中断」提示。
  - Windows/macOS：补拖拽/粘贴图片、`Cmd/Ctrl+N`、窗口标题显示当前会话、托盘快速输入（P2）。
  - Android：补分享入口（文本/图片）、软键盘发送键、返回键关闭抽屉、旋转不丢草稿。
- **降级**：无。对话是唯一不能降级的功能。
- **成本说明**：真正的成本在「附件模型」统一（文本 + 图片 + KB 引用），不在 UI。

#### 3.3.2 Agent 面板（桌面并排，Android 单栏）

- **V**：5（桌面）/4（Android）。**F**：5（桌面）/3（Android）。**C**：中。
- **桌面**：保留并排 + 拖宽（已有 `kimo_ai_agent_width`）；产物/知识库/复习在同一面板切 tab；后续可拆独立只读窗（P2）。
- **Web**：保持抽屉 + 全屏切换（现状），不做并排。
- **Android**：全屏 sheet 单栏，进入即占满；不并排、不同屏多文档；tab 用底部切换。
- **理由**：360–430px 宽度并排后两侧都不可用，属于典型的「为了跨端而做不实用功能」。
- **验收要点**：Android 从面板返回不丢对话滚动位置；桌面切 tab 不重挂载 Live2D 实例。

#### 3.3.3 知识库（桌面差异化，Android 降级）

- **V**：4（桌面）/3（Android）。**F**：4（桌面）/2（Android）。**C**：中高（文件夹库）。
- **Web**：完整（localStorage + Notion 双向同步），不做文件夹库（File System Access 仅 Chromium，跨浏览器不可依赖）。
- **Windows/macOS**：完整 + 「文件夹库」P2：用户选目录，Markdown 落盘，支持外部编辑器改完回来刷新；**第一期只做单向导入 + 手动刷新，不做双向实时监听**，避免与 Notion 同步打架。
- **Android**：降级为「读 + 轻编辑 + 导入导出 + 分享」；双链/反链以阅读为主，图谱不做小屏全屏交互。
- **不做的理由**：SAF 目录树的持久权限、性能、后台监听在 Android 上成本高；且手机不是整理知识库的地方。
- **成本**：文件夹库本身不大，难在**冲突策略**（本地文件 vs localStorage vs Notion 三处写）。

#### 3.3.4 学习 / 复习（Android 第一优先）

- **V**：5（Android）/4（桌面）/3（Web）。**F**：5（Android）/4（桌面）。**C**：低（数据层已有 FSRS-5 简化、复习页、日志）。
- **Android**：完整做，并作为主入口（启动页可选「今日复习」）；系统通知提醒；四档大按钮；离线可用；背压锁沿用现有 busy 逻辑。
- **桌面**：完整；补键盘 `1–4` 评分、独立复习窗、系统通知。
- **Web**：完整；只做应用内提醒。
- **不做**：锁屏小组件、Apple Watch/Wear 联动、跨设备实时同步。
- **理由**：复习是每天 3–10 分钟的短会话，手机是唯一会天天带在身上的设备；这也是 Android 端留存的主要抓手。

#### 3.3.5 MCP（桌面真差异）

- **V**：4（桌面）/2（Android）。**F**：5（桌面）/2（Android）。**C**：中高（stdio 进程管理）。**R**：高（本地命令执行）。
- **Web**：现状（HTTP/SSE + supergateway 桥接）；HTTPS 页面连 `http://localhost` 的限制要在 UI 明确说明，不能只报「连接失败」。
- **Windows/macOS**：stdio 直连：UI 管进程启停、日志、退出清理；**必须用户显式授权**（显示完整命令、来源、参数），不允许 Agent 自行添加/修改 stdio 命令。
- **Android**：只支持远程 HTTP(S) MCP；本地桥接明确不支持（不能 spawn、混合内容限制、后台被杀）。
- **成本拆分**：stdio 本身（spawn/管道/超时）不大；大的是**安全审查 + 进程泄漏防护 + 凭据管理**（`env` 里的 token 要走 secret 端口，不能落 localStorage 明文）。

#### 3.3.6 Live2D（桌面全开，Android 降级）

- **V**：4（桌面）/2（Android）。**F**：5（桌面）/3（Android）。**C**：中（已有实现，主要是降级与多窗口）。**R**：中（模型版权、GPU 崩溃）。
- **Windows/macOS**：完整 + 置顶角色窗（无边框、可拖、点击穿透可选）+ TTS 口型 + 60fps；休眠唤醒后重建 WebGL 上下文。
- **Web**：完整，按设备自动降级；后台标签暂停（已有）。
- **Android**：低端（≤4 核 / ≤4GB / WebGL 探测失败）默认关闭；开启时 30fps、限制 DPR、后台立即停渲染；**不做系统悬浮窗**（`SYSTEM_ALERT_WINDOW` 权限与商店政策成本高、误触投诉多）。
- **资源与版权**：模型来自 bestdori 第三方，**不随安装包分发**，在线拉取 + 本地缓存（缓存策略需确认许可）；桌面缓存到数据目录时要在设置里可清理。
- **多窗口**：现有 `avatarEvents` 是页内总线，置顶角色窗需要**跨窗口事件**（壳级广播）；否则主窗口的「思考/开心/失落」传不到角色窗。

#### 3.3.7 产物（全端完整，差异在打开方式）

- **V**：4。**F**：4。**C**：低。**R**：中（iframe 安全）。
- **Web**：现状；网页产物若被目标站点拒绝嵌入，引导到新标签（已有提示）。
- **Windows/macOS**：系统浏览器或独立只读窗打开；导出 Markdown/PDF 到用户选择目录；「在文件夹中显示」。
- **Android**：分享（`ACTION_SEND`）、存下载/相册、外部浏览器打开；长文阅读用全屏阅读态。
- **安全诉求（端侧提出，需架构/前端配合）**：产物 iframe 目前 `allow-scripts` + `allow-same-origin` 同开，在浏览器等于无沙箱；在带原生 IPC 的壳里，恶意产物页面可能触达壳能力。桌面/Android 必须收紧（去掉 `allow-same-origin` 或禁用脚本），这是**上壳前的阻塞项**，不是可选项。

### 3.4 明确不做清单（跨端）

| 不做项 | 原因 |
|---|---|
| Web 后台任务 / Web Push | 需要 SW + 推送服务 + 订阅管理，成本远大于「页面内提醒」的价值 |
| Android 文件夹级知识库 | SAF 复杂度 + 手机不是整理场景 |
| Android 悬浮 Live2D 窗 | 权限、政策、耗电、误触 |
| 桌面菜单栏常驻 Live2D（macOS 状态栏小宠物） | 价值不确定，维护两套渲染宿主 |
| 端间实时同步（自建） | 已有 Notion 备份通道，自建同步需要账号/服务端/冲突合并 |
| 手机端双链图谱编辑 | 小屏不可用，阅读态足够 |
| iOS / Linux | 范围外，避免摊薄 |
| 端侧独立的功能分支（移动版专用功能） | 违反「同一家族」，维护成本翻倍 |

---

## 4. 需要架构侧支持的端口与边界清单

> 说明：团队已有 core 边界、端口化、存储与密钥等设计结论。本节只从**端侧诉求**出发列出「语义要求 + 端实现 + 是否需要架构评估」，不重新定义 core 契约，也不越过架构评估要求拆包。

### 4.1 端口总表

| # | 端口 | 最小语义 | 现状 / 证据 | Web | Windows / macOS | Android | 优先级 | 需架构评估 |
|---|---|---|---|---|---|---|---|---|
| P1 | `storage` | `get/set/remove/keys(prefix)/批写/容量估算/外部变更通知` | 411 处同步 `localStorage`；`srs.ts` 有修订号重试；无跨标签监听 | localStorage（同步）+ IndexedDB（大对象） | SQLite/文件（异步）+ 内存同步 façade | SQLite/文件（异步）+ 内存 façade | P0 | **是**（同步/异步取舍、大对象分通道） |
| P2 | `secret` | `get/set/delete/available`，全异步、可失败 | 密钥明文在 localStorage（`localCfg.ts`、`api.ts` JWT、Notion/MCP 凭据） | localStorage（明文，明确告知） | Windows Credential Manager / macOS Keychain | Android Keystore + EncryptedSharedPreferences | P0 | **是**（是否独立端口、迁移协议） |
| P3 | `platform` | `kind/perfTier/insets/network/concurrency` | `perf.ts`、14 处 safe-area、无 insets 事件 | UA + `deviceMemory` | 壳注入（DPI、标题栏高度） | 壳注入（SystemBars insets、IME） | P0 | **是**（能力描述符由谁定义） |
| P4 | `file` | `pickText/pickBinary/saveText/saveBinary/vault` | `<input type=file>` + `downloadText` | pick + save（下载） | 全部（含 vault） | pick + save（SAF/MediaStore/分享） | P1 | **是**（vault 是否进 core 语义） |
| P5 | `notification` | `permission/notify({id,title,body,actions,route})/schedule/cancel` | 0 处 | 不支持（应用内提示） | 原生 toast | 通知渠道 + 本地调度 | P1 | **是**（语义在 core、实现在壳） |
| P6 | `transport` | `http(base, headers, timeout, stream)`、`proxyBase`、`mcp(stdio/http/sse)` | `/api` 写死；MCP 仅 http/sse | fetch + Worker 代理 | 原生 HTTP 可选 + stdio | fetch + Worker 代理（仅远程 MCP） | P1 | **是**（proxyBase 可配置、stdio 抽象位置） |
| P7 | `lifecycle` | `visibility/suspend/resume/quitRequest/keepAwake/foregroundTask` | `visibilitychange`、`beforeunload`、checkpoint（10min stale） | 页面可见性 | 托盘/关窗/睡眠 | 前台服务/进程被杀 | P1 | **是**（长任务是否进 core 语义） |
| P8 | `scheduler` | `scheduleDaily/scheduleAt/cancelAll/list` | 无 | 不做 | 应用内 + 通知（需常驻） | WorkManager/AlarmManager | P2 | 否（可在壳实现，core 只发事件） |
| P9 | `window`（壳） | `openSecondary/setAlwaysOnTop/tray/globalShortcut/onSecondInstance/onOpenUrl` | 无 | no-op | 完整 | 部分（无托盘） | P2 | 否（纯壳） |
| P10 | `share/clipboard` | `shareText/shareFile/openExternal/copy` | `navigator.clipboard` 3 处、`window.open` 1 处 | Clipboard + 新标签 | 系统剪贴板/默认应用 | 系统分享面板/外部浏览器 | P2 | 否（壳） |
| P11 | `updater` | `check/apply/onProgress` | 无 | 刷新 | Tauri updater（签名） | 商店/APK | P1（桌面） | 否（壳） |
| P12 | `diagnostics` | `log/exportLogs/crashReport` | `perf.ts` 埋点（localStorage 环形） | 控制台 + 导出 | 本地日志文件 | logcat 受限 + 导出 | P2 | 否 |
| P13 | `permission` | `query/request(kind)` | ConsentPage（内容授权，非系统权限） | 浏览器权限 | 系统权限 | 通知/存储/相机 | P2 | 否 |
| P14 | `sync/backup` | 跨设备备份 | Notion 备份（`backupSync.ts`，密钥永不同步） | 已有 | 已有 | 已有 | 已有 | 否（复用） |

**优先级口径**：P0 = 不做就会丢数据/泄密钥/上不了壳；P1 = 影响主任务完成；P2 = 体验差异化。

### 4.2 关键端口的语义诉求（给架构复用师的具体输入）

**storage**

- 必须支持**同步读的假象**：业务层（`srs.ts`、`kb.ts`、`AIChat.tsx`）大量同步读写，直接改异步会牵动 400+ 处。建议 core 提供同步 façade（内存缓存 + 异步落盘 + 落盘失败事件），而不是要求业务层全改 async。
- 必须区分**小 KV**（设置、开关）与**大对象**（会话消息、产物全文、复习日志）：后者在桌面/Android 走 SQLite/文件，Web 走 IndexedDB；不要都塞进 localStorage（配额与序列化开销）。
- 必须提供**原子批写**与**写失败事件**（现有 `storageGuard` 的思路可上移）。
- 必须提供**外部变更通知**（多标签/多窗口），否则「后写覆盖先写」无法根治。
- 迁移：读旧 `kimo_*` key → 写新存储 → 保留旧 key 一个版本周期；**迁移失败不得删除旧数据**。

**secret**

- 全异步、可失败、可探测可用性（`available()`），失败时明确降级到「本地明文 + 风险提示」，不能静默丢 key。
- 命名空间与用途标签（模型 API / Notion / MCP / TTS），便于用户逐项清除。
- **绝不进日志、不进导出备份**（现有 Notion 备份已过滤密钥，新通道要保持同一约束）。
- 迁移：首次启动检测旧 key → 写入系统钥匙串 → 写 `secret_migrated` 标记 → 删除明文；任何一步失败保留原状并提示。

**file**

- 三档能力必须分开声明（`pick` / `save` / `vault`），UI 按能力显示入口，而不是按平台名判断。
- 桌面 `save` 要能「另存为到用户选择目录」；Android `save` 落到下载目录或触发分享；Web `save` 就是下载。
- `vault`（P2）语义：`list/read/write/watch`；第一期只读 + 手动刷新，避免与 Notion 双写冲突。

**notification**

- 统一事件语义（`review_due` / `task_done` / `task_failed`），payload 带 `route` 用于点击跳转。
- 权限被拒时不得反复弹窗；设置页显示当前状态与「去系统设置」入口（桌面/Android）。
- Android 需通知渠道分组（复习/任务/服务），且复习提醒用**非精确**调度（省电、避免 `SCHEDULE_EXACT_ALARM` 审核问题）。

**transport**

- `proxyBase` 必须可配置（桌面可指向自建/本地代理，Android 可指向同一 Worker），不能硬编码 `/api`。
- 区分「浏览器必需代理」（DeepSeek 搜索、bestdori Live2D、图片搜索——无 CORS）与「可选直连」（Notion、OpenAI 兼容接口多数支持 CORS）。
- MCP 传输类型扩展为 `stdio | http | sse`，`stdio` 仅桌面实现；能力探测决定 UI 是否展示。

**lifecycle**

- 语义：`visibility`（前台/后台/隐藏）、`suspend`（即将被系统冻结）、`resume`、`quitRequest`（可阻止）、`keepAwake(held)`、`foregroundTask(start/stop)`。
- 与 checkpoint 的关系：checkpoint 记录「做到哪一步」，lifecycle 决定「还能不能继续」；两者组合才能给用户「继续/重跑」的选择。
- 长任务被中断后必须在 UI 可见（现在只有一条 stale 记录），否则用户会重复发起、重复写入。

### 4.3 请架构复用师评估的决策点

| # | 决策点 | 我的端侧倾向 | 不解决的后果 | 需要架构回答 |
|---|---|---|---|---|
| D1 | 存储是否采用「同步 façade + 异步后端」分层 | 倾向是：保留业务层同步调用，后端按端替换 | 要么全局改 async（成本极高），要么桌面/Android 无法大数据与原子写 | façade 放 core 还是壳？缓存一致性谁负责？ |
| D2 | `secret` 是否独立端口 | 必须独立（异步、可失败、权限弹窗） | 读普通设置也可能触发钥匙串授权；密钥与业务数据耦合无法安全清除 | 迁移协议、失败降级策略由谁定义 |
| D3 | 大对象是否迁 SQLite；KB 是否走 Markdown 文件 | 会话/产物/复习日志 → SQLite（桌面/Android）；KB 在桌面可选 Markdown 文件 | localStorage 5–10MB 上限，长会话 + 产物必然爆 | core 是否允许两套持久化实现？测试如何覆盖 |
| D4 | 桌面多窗口写入如何序列化 | 单写者（主窗口/主进程）+ 其他窗口只读或走 IPC 提交 | 多窗口互相覆盖，且难复现 | 是否引入「存储仲裁」概念，还是壳内自行保证 |
| D5 | 长任务后台继续是否进 core | 进：任务状态机 + 可恢复 run；Android 前台服务为可选能力 | 每端各自打补丁，用户体验不一致 | core 是否需要 run 状态机？与 checkpoint 合并还是并存 |
| D6 | MCP stdio 抽象位置 | transport 接口进 core，stdio 实现放壳 | 桌面失去最大差异化，或壳里复制一套 MCP 逻辑 | 端口粒度（按传输拆还是按能力拆） |
| D7 | 通知/调度的边界 | 语义在 core（事件 + payload），权限/调度在壳 | 复习提醒三端三套实现 | 事件是否属于 core 的领域事件 |
| D8 | 版本与数据兼容策略 | 只向前迁移；旧版本忽略未知字段；导出格式稳定 | 桌面自动更新后旧数据打不开，回滚即事故 | 迁移脚本归属、回滚验证谁做 |
| D9 | 是否 PWA 化 Web（离线壳） | 不做完整 PWA；最多加最小 manifest | 投入大、与桌面壳能力重叠 | 是否与「同一家族」冲突 |

### 4.4 不需要架构介入的部分（前端/壳自行决策）

- 断点与布局：并排/单栏、抽屉宽度、面板 tab 排布。
- 安全区 CSS、字号、触控目标（≥44px）、滚动与惯性。
- 键位映射表（core 只给命令 id）。
- 菜单文案、托盘菜单项、通知文案。
- 设置页的信息架构（哪些开关在哪些端显示）。
- Live2D 的画质档位参数（fps/DPR/纹理上限）。

### 4.5 边界纪律（建议写入团队规范）

- **core 不直接调用平台 API**：`localStorage`、`window`、`Notification`、`navigator`、`fetch('/api')` 都只能通过端口。
- **core 不判断平台**：只读能力描述符（`platform.kind` / `perfTier` / `hasVault`），不写 `if (isAndroid)`。
- **core 不假设存储同步/无限/不失败**。
- **壳不复制业务逻辑**：降级只改表现与能力开关，不改数据语义；禁止在壳里再实现一套复习调度或 KB 存储。
- **端侧特例必须有测试或验收项**，否则视为未完成。

---

## 5. 各端验收标准

### 5.1 通用门禁

- `npm run lint`、`npm run build`、`npm test` 全绿（当前基线：47 文件 / 804+ 用例）。
- 新增端口必须有 Web 实现（no-op 或降级）+ 至少一个单测。
- 不破坏既有 localStorage key 的读取兼容（旧数据可直接打开）。

### 5.2 Web

| # | 验收项 | 验证方式 |
|---|---|---|
| W1 | 双标签同开会话，A 写入后 B 在 2s 内收到更新或明确提示刷新 | 手动：两标签交替发送；DevTools 观察 |
| W2 | 存储写满时顶部横幅出现，且可导出数据 | DevTools 填充配额后发送消息 |
| W3 | 有进行中请求时关闭标签，出现离开确认 | 手动关闭标签 |
| W4 | 中文输入法选词按 Enter 不误发送 | 手动：拼音输入「你好」按 Enter 选词 |
| W5 | 移动浏览器刘海/底部手势条不遮挡输入区 | 真机或 DevTools 设备模拟 + 安全区覆盖 |
| W6 | 刷新后会话、卡片、产物、复习进度完整 | 手动刷新 + 对比导出 |

> 现状预判：W1、W3、W4、W6（Live2D 模型缓存）可能不通过，属于本文提出的待修项，不是回归。

### 5.3 Windows

| # | 验收项 | 验证方式 |
|---|---|---|
| N1 | 点关闭按钮 → 最小化到托盘，进程保留；托盘点击恢复 | 任务管理器确认进程；托盘交互 |
| N2 | 第二次启动不新开实例，激活已有窗口 | 双击两次；检查进程数 |
| N3 | 进行中任务在关窗后继续，完成后系统通知 | 发起长任务 → 关窗 → 等待通知 |
| N4 | 数据目录（`%APPDATA%\<app>`）存在会话/卡片文件；清 WebView2 缓存后数据仍在 | 删除缓存目录后重启检查 |
| N5 | 通知出现在 Action Center，点击聚焦到对应会话 | 系统通知中心 |
| N6 | 全局快捷键唤起 ≤150ms，与输入法冲突时可改键 | 手动 + 计时 |
| N7 | 125%/150% DPI 下文字清晰、无裁切 | 系统缩放切换 |
| N8 | 睡眠唤醒后 Live2D 恢复（WebGL 上下文重建），不黑屏 | 手动睡眠 1 分钟后唤醒 |
| N9 | 自动更新 N-1 → N 后数据与设置不丢 | 安装旧版 → 升级 |

### 5.4 macOS

| # | 验收项 | 验证方式 |
|---|---|---|
| M1 | 红绿灯关闭窗口不退出进程；Dock 点击恢复；`Cmd+Q` 退出前确认进行中任务 | 手动 |
| M2 | 菜单栏包含新建会话/设置/复习/退出，键位与菜单一致 | 手动 |
| M3 | 全屏 + 刘海机型内容不被遮挡；红绿灯不压标题 | 14/16 寸真机或模拟 |
| M4 | Keychain 有条目，`localStorage` 中无明文 API key | `security find-generic-password -s <service>`；DevTools |
| M5 | 公证包首次打开无 Gatekeeper 拦截；通知可达 | `spctl -a -vv`；签名包安装 |
| M6 | 长任务期间 App Nap 不中断（声明 activity） | 后台挂 5 分钟观察完成时间 |
| M7 | 拖拽 `.md` 到窗口可导入知识库 | 手动 |

### 5.5 Android

| # | 验收项 | 验证方式 |
|---|---|---|
| A1 | Android 16 / targetSdk 37 下 edge-to-edge：状态栏、导航栏、挖孔不遮挡输入框与发送键 | 真机（Android 15/16）+ 手势导航 |
| A2 | 软键盘弹出时输入框可见，页面不被顶飞 | 手动切换输入法 |
| A3 | 返回键/返回手势关闭面板或抽屉，不直接退出应用 | 手动 |
| A4 | 从最近任务划掉：长任务给出明确「已中断/可继续」或由前台服务继续（二选一，取决于 D5） | `adb shell am kill <pkg>` |
| A5 | 通知权限拒绝仍可复习；开启后提醒误差 ≤10 分钟 | 系统设置切换权限；等待调度 |
| A6 | 旋转/分屏不丢草稿与进行中状态 | 手动旋转 + 分屏 |
| A7 | 弱网/切换 Wi-Fi↔移动数据不产生重复消息 | 开发者选项网络模拟 |
| A8 | 低端机（≤4 核/≤4GB）Live2D 默认关闭或 ≤30fps，无 OOM | `adb shell dumpsys meminfo <pkg>` |
| A9 | 分享文本/图片到 Lumia 能进入新会话（P2） | 相册/浏览器分享 |

### 5.6 平台差异验证方式汇总

| 端 | 工具/命令 |
|---|---|
| 通用 | `npm run check`；Vitest 单测；Lighthouse |
| Web | DevTools → Application → Storage（配额/占用）、Performance（长任务）、设备模拟 |
| Windows | WebView2 版本（`edge://version` 或安装目录）、任务管理器、系统通知设置、DPI 缩放 |
| macOS | `codesign -dv --verbose=4`、`spctl -a -vv`、`security find-generic-password`、活动监视器 |
| Android | `adb shell am kill`、`adb shell dumpsys meminfo`、`adb shell settings put system font_scale`、开发者选项「不保留活动」、网络链路模拟 |

---

## 6. 分期建议与风险

### 6.1 阶段 0：先验证三个高风险假设（不写业务代码）

| # | 假设 | 验证内容 | 失败时的退路 |
|---|---|---|---|
| S1 | 壳内存储可替换且迁移安全 | 做一个 100 行 spike：同步 façade + 异步后端 + 旧 key 迁移，跑现有 `srs`/`kb` 单测 | 退回「localStorage + 定期导出 + 明确警告」，不做大库 |
| S2 | Android 后台/旋转下的任务与状态 | 真机跑 30s 长任务，切后台/旋转/划掉，记录丢什么 | 明确「离开即中断」，做恢复入口 |
| S3 | Android WebView 的 Live2D 与 insets | 低端机跑 Live2D 30fps + Android 16 edge-to-edge 注入 | Live2D 默认关闭；insets 用壳兜底 |

阶段 0 的产出是**数据与结论**，不是可发布功能；任一假设失败要回调本矩阵。

### 6.2 阶段 1–4（顺序建议）

1. **阶段 1（端口化，不影响 Web）**：`storage` façade、`secret`、`platform`（perfTier/insets 抽象）、`transport.proxyBase`。Web 行为不变，作为回归基线。
2. **阶段 2（桌面壳）**：窗口/托盘/单实例、原生通知、文件 pick/save、导出目录、stdio MCP、自动更新、签名/公证流水线。
3. **阶段 3（Android 壳）**：insets 注入、返回键、通知渠道与复习提醒、分享接收、Live2D 降级、前台服务（若 D5 通过）。
4. **阶段 4（差异化）**：KB 文件夹库（桌面）、置顶角色窗、键盘评分、产物导出 PDF。

每阶段结束跑全端验收表 + `npm run check`，不接受「只有一端验证过」。

### 6.3 风险登记

| 风险 | 影响 | 缓解 |
|---|---|---|
| 签名/公证/商店上架成本被低估 | 桌面无法正式分发，Android 更新受阻 | 阶段 2 前确认证书、账号、预算与责任人 |
| Android 后台被杀导致长任务全丢 | 用户信任崩塌 | 阶段 0 先验证；不承诺做不到的事，UI 明说 |
| 桌面 WebView 数据被清 | 全量数据丢失 | storage 端口落盘 + 首启引导导出 + 自动备份（现有 Notion 通道） |
| Live2D 模型版权 | 法务风险 / 商店下架 | 不随包分发，在线拉取，设置内可清理缓存 |
| 代理单点（Cloudflare Worker） | 搜索/图片/Live2D 资源不可用 | `proxyBase` 可配置；桌面/Android 支持自建代理；错误文案区分「网络」与「代理」 |
| 双壳（Tauri + Capacitor）维护成本 | 迭代变慢 | 端口收敛在 core，壳只做能力实现；共享验收清单 |
| 存储迁移丢数据 | 不可逆事故 | 迁移只增不删、失败保留旧数据、迁移前后各跑一次导出对比 |
| 通知权限/审核（Android 13+、Play 政策） | 提醒不可用或上架被拒 | 非精确调度；权限拒绝有应用内兜底；前台服务用途写清楚 |

### 6.4 需要团队裁决的问题（本文无法单方面决定）

1. 「长任务后台继续」是否作为产品承诺？（决定 D5、Android 前台服务、桌面防睡眠）
2. 桌面/Android 的数据落盘位置与 Web 不同，是否接受并配套「迁移 + 导出」？（决定 D1/D3）
3. KB 文件夹库是否进 V1？（差异化最大、冲突策略最复杂）
4. 桌面 stdio MCP 是否开放？若开放，安全审查与责任边界谁定？
5. 桌面分发渠道与签名/公证预算谁承担？（决定阶段 2 能否收尾）

---

## 附录 A：代码证据索引

| 事实 | 位置 |
|---|---|
| localStorage 集中（411 处，约 89 key） | `src/lib/*.ts`、`src/components/*.tsx` |
| 存储写失败提示通道 | `src/lib/storageGuard.ts` |
| 会话/产物/卡片存储 | `src/lib/srs.ts`、`src/lib/artifacts.ts`、`src/lib/kb.ts`、`src/lib/study.ts` |
| 同步写 + 修订号重试（局部） | `src/lib/srs.ts`（`kimo_study_cards_rev`） |
| MCP 仅 HTTP/SSE | `src/lib/mcp/types.ts:1-6`、`src/lib/mcp/client.ts:76-84` |
| 低性能判定与流式节流 | `src/lib/perf.ts:14`、`src/lib/perf.ts:46` |
| Live2D 懒加载/单例/降级 | `src/lib/live2dCore.ts:1-50`、`:997`（visibilitychange） |
| 业务事件总线（页内） | `src/lib/avatarEvents.ts` |
| Agent checkpoint（10 分钟 stale） | `src/lib/agent/checkpoint.ts:27-30` |
| 面板懒加载 | `src/components/AIChat.tsx:149-155` |
| 移动断点 1024 | `src/components/AIChat.tsx:1801-1810` |
| 输入框 Enter 发送（无组合态判断） | `src/components/AIChat.tsx:5464-5469` |
| 仅支持 `.md` 附件 | `src/components/AIChat.tsx:5451-5457` |
| KB 导入/导出（input + 下载） | `src/components/AgentPanel.tsx:697-799`、`src/lib/kb.ts:32` |
| 卡片导入/导出 | `src/components/StudyWorkspace.tsx:118`、`:283` |
| 产物 iframe sandbox | `src/components/ArtifactDetail.tsx:439-444` |
| TTS 缓存（IndexedDB + LRU） | `src/lib/ttsCache.ts:1-30` |
| Notion 备份（密钥不同步） | `src/lib/backupSync.ts:1-20`、`:41` |
| 代理路由 | `worker.js:74`、`:143`、`:212`、`:289`、`:403`、`:444`、`:524` |
| safe-area 使用 | `src/index.css:351-357`、`src/components/*.tsx`（14 处） |
| viewport 配置 | `index.html`（`viewport-fit=cover`、`interactive-widget=resizes-content`） |

## 附录 B：平台能力对照（实现选型参考）

> 版本信息以 2026-12 现状为准：Tauri 2.13.x、Capacitor 9（targetSdk 37）。实施前需核对各自官方支持矩阵。

| 能力 | Web | Tauri 2（Win/macOS） | Capacitor 9（Android） |
|---|---|---|---|
| 系统通知 | Notification API（页面存活） | 官方 notification 插件 | `@capacitor/local-notifications` |
| 本地存储 | localStorage / IndexedDB | store/SQL 插件或自写 Rust | Preferences / SQLite 插件 / 自写 |
| 安全存储 | 无（明文） | OS Keychain（Rust `keyring` / Stronghold） | Keystore/EncryptedSharedPreferences（社区插件或自写） |
| 文件 | `<input file>` / 下载 | fs + dialog 插件 | Filesystem + Share + SAF |
| 托盘 / 全局快捷键 | 不支持 | 官方 plugin（tray / global-shortcut） | 不支持 |
| 窗口创建/置顶 | 不支持 | 官方 window API | 不支持（可用系统分屏） |
| 后台任务 | 无 | Rust 侧线程/异步任务 | 前台服务（需原生实现） |
| 系统栏/安全区 | CSS env | 自绘标题栏 | SystemBars（Capacitor 8+ 内置）+ insets |
| stdio 子进程 | 不支持 | Rust `Command` | 不支持 |
| 自动更新 | 部署即更新 | 官方 updater（需签名） | Play 商店 / APK 分发 |

## 附录 C：术语

- **端（client）**：一个可分发的客户端形态（Web/Win/macOS/Android）。
- **core**：与平台无关的领域逻辑与运行时（会话、Agent、KB、SRS、插件协议）。
- **壳（shell）**：Tauri / Capacitor / 浏览器容器，负责系统能力实现。
- **端口（port）**：core 依赖的抽象能力接口，由壳或 Web 适配器实现。
- **完整做 / 降级做 / 不做**：见 3.1 判定规则；降级的硬约束是语义不变。
- **端侧最优解**：在该端系统惯例下最自然的形态，不要求与其它端一致。

---

### 参考（平台事实核对）

- Tauri Core Releases（2.13.0，2026-11-28）：https://tauri.app/release/core/
- Tauri 2.13 公告（2026-12-07）：https://tauri.app/blog/tauri-2.13/
- Capacitor Android targetSdk 对照（9.x → 37）：https://capacitorjs.com/docs/android/setting-target-sdk
- Android 16（API 36）强制 edge-to-edge：https://developer.android.com/about/versions/16/behavior-changes-16
