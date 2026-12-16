# Chat Agent 设计参考评估与原型第一版

- 基线：`lumia-chat` `main` @ `94b03cc`（Merge pull request #20 from ChanYiCYJ/feat/knowledge-retrieval-2）
- 分支：`feat/chat-agent-design-prototype`
- 交付物：本文 + [`chat-agent-prototype.html`](./chat-agent-prototype.html)（单文件可点击原型）+ [`screenshots/`](./screenshots/)（真实界面截图与原型截图）
- 范围声明：本次只做评估与原型，**未改动任何生产业务代码**；原型不接业务数据、不冒充已实现功能。

---

## 0. 结论摘要

1. **可借鉴对象不是 tonenote 的皮肤，而是它的约束方式**。Tone UI v1.2 的价值在于把"字号下限、圆角阶梯、动效时长、z 轴阶梯"写成可检查的硬规则，并且真的用 schema 文件（`packages/tokens/src/schema/motion.ts`）兜住。Still 已有的 token 分层（L0/L1）比它更细，缺的是**执行侧的一致性检查**，而不是再抄一套颜色。
2. **artideck 不是组件库**。它是 coding-agent 的 skills/harness 包 + 一个专有 artifacts 应用，许可证是"Artideck License 1.1"（GitHub 识别为 `NOASSERTION`，非 OSI 开源）。它的 `skills/design-system`、`skills/interface-craft` 可以作为**方法论参考**，但代码、文案、素材、模板一律不复制。
3. **"100% 对齐 tonenote" 不可行且不建议**。三条硬冲突：色相（暖米/鼠尾草绿 vs Tone 的中性冷调）、字号阶梯（Still 12/13/15/19/23 vs Tone 12 起 + 15 正文）、圆角（Still 8/12/20/26 vs Tone 6/10/16/22）。100% 对齐等于换皮重做，会推翻已通过的 `visual-style-assessment.md` 结论与全部组件类名。
4. **建议对齐比例：规则 35–45%、视觉皮肤 0–10%、组件库 0%**。具体取哪 35–45% 见 §9。
5. **原型把"技能"页明确标为提议**。当前 `SettingsTab.tsx:31` 的 `SHOW_INTEGRATIONS = false`，插件与集成入口在界面上不可见；Web 端也不拥有 SkillHub 生命周期（归 `Lumia-agent`）。所以原型中的技能页只能表达"状态展示 + 调用入口 + 空态"，不能画成安装/卸载商店。

---

## 1. 方法

1. 读代码定位真实布局常量与状态分支，不以印象设计（见 §2 每条结论后的文件行号）。
2. 用本地 fake key + 演示用 localStorage 数据起站点，**不联网**，截真实界面（桌面 1440×900、移动 390×844）。截图仅填充演示数据，不含真实凭据。
3. 两个参考仓库完整 clone 到 `/tmp`，读 LICENSE、README、design 文档、token schema 与关键组件源码，不执行其构建。
4. 所有"参考了 tonenote"的结论都标注了对应的 Tone 规范条目；AI 推测内容单独标 `[推测]`，不写成官方设定。

### 截图清单（真实界面）

| 文件 | 视口 | 内容 |
| --- | --- | --- |
| `01-chat-desktop-light.png` | 1440×900 | 对话空态：头像、botName、3 个建议胶囊 |
| `02-chat-desktop-conversation.png` | 1440×900 | 有消息 + 鉴权失败结构化错误块 |
| `02b-chat-desktop-dark.png` | 1440×900 | 暗色对话 |
| `03-settings-desktop-light.png` | 1440×900 | 设置页上半（模型 API / Notion / 知识视图 / 头像） |
| `03b-settings-desktop-lower.png` | 1440×900 | 设置页下半（通用 / 搜索源 / TTS） |
| `04-agent-panel-live2d.png` | 1440×900 | Agent 面板 → Live2D tab（未开启，空态） |
| `04b-agent-panel-artifacts.png` | 1440×900 | Agent 面板 → 产物 tab |
| `05-kb-desktop-light.png` | 1440×900 | 知识库树 + 编辑器 |
| `06-chat-mobile-light.png` | 390×844 | 移动对话 |
| `07-sidebar-mobile-light.png` | 390×844 | 移动抽屉侧栏 |
| `08-settings-mobile-light.png` | 390×844 | 移动设置页 |

---

## 2. 现状走查（可复用组件与真实约束）

### 2.1 页面骨架

| 项 | 实现位置 | 实际值 |
| --- | --- | --- |
| 侧栏宽度 | `src/components/AIChat.tsx:6210` | `w-[280px]`，折叠为 `w-0 opacity-0` |
| 对话列 | `src/components/AIChat.tsx:5310` | `max-w-3xl` = 768px，桌面 `px-8 py-8`、移动 `px-4 py-5` |
| 助手正文 | `src/components/AIChat.tsx:617` | `max-w-[72ch]`，与 `--max-article-width` 一致 |
| 输入框容器 | `src/components/AIChat.tsx:5644` | `rounded-sheet`（26px）+ `shadow-soft`，focus 时转 `shadow-card` |
| 顶栏 | `src/components/AIChat.tsx:5006` | 汉堡 / 品牌 / Agent 入口，`z-sticky` |
| 消息区滚动容器 | `src/components/AIChat.tsx:5303` | `absolute inset-0 overflow-y-auto`，非虚拟列表 |

### 2.2 值得保留的既有设计

- **空态三胶囊**（`AIChat.tsx:949-986`）：`EMPTY_PROMPTS` 三条，`rounded-pill` + `shadow-soft`，hover 上移 1px、箭头右移 0.5、active `scale-[0.99]`。这是全站最接近 "克制动效" 的地方，原型沿用同一手感，不换成卡片网格。
- **结构化错误块**（`AIChat.tsx:740-800`）：一句事实 + 一句可执行动作 + 两个按钮（`打开设置` / `重试`），并按 `errorKind`（auth / network / other）切换文案与按钮。原型沿用该三段式，不引入 toast 报错。
- **思考块**（`ThinkingBlock.tsx`）与**来源行**（`AIChat.tsx:704`，≥2 条才出现，域名截断 42%）：信息密度控制得好，不要改。
- **Agent 面板 tab 记忆**（`AgentPanel.tsx` 顶部 `AGENT_TAB_KEY`）：`artifacts / kb / edit / settings / live2d`，刷新回到上次 tab。
- **设置页分区**（`SettingsTab.tsx`，`Section` 在 191 行）：模型 API / Notion / 统一知识视图（实验）/ 头像 / 通用 / 搜索数据源 / MCP 服务 / 插件与集成 / 音频 TTS。`插件与集成` 被 `SHOW_INTEGRATIONS = false`（31 行）关掉，**当前不可见**。
- **知识库树**（`KbPageTree.tsx:217`）：Notion 式页面树 + 块编辑器（懒加载，异常降级纯文本 textarea，见 `AgentPanel.tsx` 的 `KbEditorBoundary`）。
- **Live2D 舞台**（`Live2DStage.tsx:274`）：沉浸模式下消息区限高 `36dvh`（横屏 `32dvh`），给人脸安全区让位。

### 2.3 现存问题（原型里要避免的）

| 问题 | 证据 | 影响 |
| --- | --- | --- |
| 全局 token 与组件内手写值并存 | `index.css` 有 `--dur-*`，但仍有 `animate-[kfade_0.3s_ease-out]`（`AIChat.tsx:5322`、`5222`） | 0.3s 不在任何阶梯里，降级规则也管不到 |
| 三个 `text-2xl` 直接写死 | `AIChat.tsx:5340`、`6377` | 绕过 12/13/15/19/23 阶梯，`text-2xl` 实际 24px，与 `--text-title` 23px 差 1px |
| 字号阶梯与 Tone 不同 | `--text-title: 23px` vs Tone heading 22/26 | 直接照搬 Tone 组件会错位 |
| 设置页是全屏页而非浮层 | `AgentPanel` 复用 `initTab="settings"` | 设置打开即离开对话上下文，这是架构事实，原型不改变 |
| 技能入口不可见 | `SHOW_INTEGRATIONS = false` | 原型必须有"提议 / 未实现"标注，否则等于画假功能 |

---

## 3. 参考一：tonenote（Tone UI）

| 项 | 结论 |
| --- | --- |
| 仓库 | `realchendahuang/tonenote` |
| 版本 / commit | Tone UI v1.2 / `d6f19ab`（2026-12-16 有推送） |
| 热度 / 维护 | 314 stars；近期活跃，文档（`DESIGN.md` 295 行）与 token schema 同步更新 |
| 许可证 | **MIT**（`LICENSE` 为 MIT 全文） |
| 可商用 | 可以，保留版权与许可声明即可；无 copyleft、无商标附加条款 |
| 技术栈 | React + TypeScript + Tailwind v4；token 分包在 `packages/tokens`，schema 化（`motion.ts` 等）；组件走 registry 分发（shadcn 风格，复制进项目而非装包） |
| 设计语言 | 中性冷调、90/9/1 配色（90% 中性 / 9% 结构 / 1% 强调）、12px 字号硬下限、正文 15px、字重只允许 400/500/600、图标 1.5px 描边、玻璃只用于 overlay（3 个原语） |
| 圆角 | 6 / 10 / 16 / 22 / pill |
| 控件 | Switch 40×22 |
| z 轴 | base 0 / sticky 20 / header 30 / dock 40 / modal 50 / popover 60 / toast 70 / tooltip 80 |
| 动效 | 时长 75/90/110/160/220/300/440ms；press 非对称 90ms 入 / 230ms 出；spring：snappy 240、tactile 290、fluid 260、gentle 370；ease-out `cubic-bezier(.23,1,.32,1)`；exit `cubic-bezier(.4,0,1,1)`；press scale .98 / .95 / .99；`prefers-reduced-motion` 为真 0ms 而非缩短 |
| 对话实现 | `registry/systems/brands/tone/modules/ai.tsx` 中 `ToneChatThread`，列宽 `max-w-[740px]` |

### 3.1 可借鉴

- **动效时长收敛到有限集合**，并把 press 做成非对称（进快出慢）。Still 已有 `--dur-press-in: 90ms / --dur-press-out: 230ms`，但只有 160/240/360 三档，缺 75ms（hover 变色）与 440ms（大面积布局变化）。建议补两档，见 §8。
- **`prefers-reduced-motion` 时给 0ms 而不是 150ms**。这是"降级"与"稍微快一点"的区别，Tone 做对了。
- **z 轴只允许固定阶梯**。Still 已经收敛到 8 档，但代码里仍有 `z-[var(--z-sticky)]` 被复用到消息区、顶栏、composer 三处（`AIChat.tsx:5291/5303/5520`），语义上应该分别是 `content / sticky / dock`。这是**结构借鉴**而非皮肤借鉴。
- **字号下限写进规范文本**（12px），并明确"标题不用 24/28 自由发挥"。Still 的 `text-2xl`（24px）越界就是反例。
- **玻璃只用在浮层**（overlay-only glass）。Still 目前几乎没有玻璃，若要加，按此约束只允许 popover / modal / toast 三层。

### 3.2 不可直接复制

- Tone 的组件源码是 MIT，法律上可复制，但**技术上不可直接搬**：它绑定 Tone 的 token 命名（`--tone-*`）、6/10/16/22 圆角与 22/26 标题字号，搬进来会与 Still 的 `rounded-control/card/sheet` 和 23px 标题打架。
- Tone 的 registry 分发模式（复制组件到项目）与 Still 现有"组件直接写在 `src/components`"的组织方式不同，引入会制造两套来源。
- Tone 的示例文案、演示内容不进入本仓库。

### 3.3 与 Still 冲突

| 维度 | Tone | Still（现状） | 冲突级别 |
| --- | --- | --- | --- |
| 色相 | 中性冷调 + 单一强调 | 暖米底 `#f7f6f2` + 鼠尾草绿强调 `#5c6b58` + 深林绿 brand `#243b32` | 高（换肤级） |
| 标题字号 | 22 / 26 | 19 / 23 | 中 |
| 圆角 | 6/10/16/22 | 8/12/20/26 | 中（差 2–4px，视觉可辨） |
| 字重 | 400/500/600 | 400/500/600 + 少量 `font-semibold`（一致） | 无 |
| 对话列宽 | 740px | 768px | 低（可不改） |
| 字号下限 | 12px | 12px（`--fs-12`） | 无 |
| 正文 | 15px | 15px | 无 |

结论：**规范层高度同构，皮肤层高度异构**。这正是"规则可对齐、皮肤不必对齐"的依据。

---

## 4. 参考二：artideck

| 项 | 结论 |
| --- | --- |
| 仓库 | `Innei/artideck` |
| commit | `92d8c87`（2026-12-16 有推送） |
| 热度 / 维护 | 1253 stars；活跃 |
| 许可证 | **"Artideck License 1.1"**，GitHub 侧识别为 `NOASSERTION`，**不是 OSI 认可的开源许可** |
| 可商用 | **需法务确认，默认按"不可商用"处理**。许可证含 Schedule A 限制方清单（含 ByteDance/Trae、Tencent、Alibaba 等），若使用主体落入清单则许可不授予；另禁止商标使用；管辖法为中国法 |
| 形态 | **不是组件库**。是 coding-agent 的 skills / harness 包：`skills/design-system`、`skills/interface-craft` 等，给 agent 读的"设计方法与检查清单"；另有一个 artifacts 应用，属专有实现 |
| 技术栈 | 以 Markdown skill + 脚本/harness 为主，不是可 `npm i` 的 UI 包；artifacts 应用为独立 Web 应用 |
| 设计语言 | 面向"产出物"的排版与版式约束（标题层级、行宽、留白、数据密度），偏文档/演示稿，不是聊天界面语言 |

### 4.1 可借鉴（方法论层）

- **把设计规范写成 agent 可执行的检查项**（"行宽不超过 X"、"标题层级不得跳级"、"禁止 9/10/11px"）。这与 Still 的 L0/L1 token 思路互补：token 管取值，检查项管用法。
- **`interface-craft` 的"少即是多"取向**：一次只让一个元素动，动效服务于状态变化而非装饰。与 Still 的克制原则一致。
- **skills 作为纯文本交付**：可审查、可 diff、可版本化，不需要引入代码依赖。

### 4.2 不可直接复制

- **任何代码、脚本、模板、文案、素材。** 许可证非 OSI，且限制方清单可能覆盖使用主体，复制风险不可控。
- **artifacts 应用的交互与视觉**：属专有实现，不能作为"对标截图"直接复刻。
- **skill 文本原文**：即使只是 Markdown，也属许可覆盖内容；只能读后用自己的话重写，且不照抄结构标题。

### 4.3 与 Still 冲突

- artideck 面向"生成一份成品文档/演示"，信息密度与版式自由度高；Still 是**长驻工作台 + 对话流**，需要的是稳定、低干扰的常驻界面。把 artideck 的排版语言搬进对话页会显著提高视觉噪声。
- artideck 的 skill 体系是"给 agent 的指令"，不是"给人看的界面"。若借鉴，落点是**规范文档与检查脚本**，不是 UI 组件。

---

## 5. 三类清单汇总

| 可借鉴 | 不可直接复制 | 与 Still 冲突 |
| --- | --- | --- |
| Tone 的动效时长集合与 press 非对称 | Tone 组件源码（token 命名/圆角/字号绑定） | Tone 的中性冷调色相 vs Still 暖米+鼠尾草 |
| `reduced-motion = 0ms` 的真降级 | Tone registry 分发模式（与现有组织方式冲突） | Tone 22/26 标题 vs Still 19/23 |
| z 轴固定阶梯 + 语义化命名 | Tone 示例文案与演示内容 | Tone 6/10/16/22 圆角 vs Still 8/12/20/26 |
| 字号硬下限写进规范并被检查 | artideck 代码/脚本/模板/素材 | artideck 文档式高密度排版 vs 常驻对话界面 |
| overlay-only glass 的三原语约束 | artideck artifacts 应用交互 | artideck skill 原文（许可覆盖） |
| artideck 的"规范即检查项"方法论 | artideck Schedule A 限制方带来的商用不确定性 | — |
| artideck 的"一次只动一个元素"取向 | — | — |

---

## 6. 信息架构

### 6.1 现状（已实现）

```
对话页 /chat
├─ 侧栏 280px：品牌 / 新建对话 / 会话列表 / 知识库入口 / 设置 / 主题
├─ 顶栏：汉堡 · 品牌 · Agent 入口
├─ 消息区 max-w-3xl：空态(3 胶囊) | 消息流 | 流式 | 错误块
└─ composer：附件/知识库选择 · 输入 · 发送 · 语音

Agent 面板（右侧/全屏）
├─ 产物 artifacts
├─ 知识库 kb（树 + 块编辑器）
├─ 编辑 edit
├─ 设置 settings（= 全屏设置页，9 个 Section）
└─ Live2D live2d（开关开启才出现）

独立页
├─ 知识库页
├─ 学习/复习（StudyWorkspace）
└─ 插件页 PluginsPage（入口被 SHOW_INTEGRATIONS 关闭）
```

### 6.2 原型提议（标注"提议"的部分均未实现）

```
一级导航（4 项）
├─ 对话   现状已实现，只做视觉与动效校准
├─ 角色   现状 = Agent 面板 Live2D tab + 角色设定；提议提升为一级
├─ 技能   现状不可见；提议为"只读状态展示 + 调用入口"，生命周期归 Lumia-agent
└─ 设置   现状 = 全屏设置页；原型保持全屏，不做抽屉化改造
```

原则：
- **不新增第 5 个一级入口**。知识库仍在侧栏与 Agent 面板内，不做一级导航。
- **"技能"不做商店**。Web 端不执行 Shell、不做安装/卸载/更新，只展示 Agent 宿主回报的状态。[团队规范](../../README.md) 已明确能力归属 `Lumia-agent`。
- **设置不改成浮层**。`AgentPanel` 复用 `initTab="settings"` 是架构事实，改成浮层是重构而非设计。

---

## 7. 关键页面规格

标注约定：`[已实现]` 有代码依据；`[提议]` 原型新增、未实现；`[推测]` AI 推断，待验证。

### 7.1 对话页

| 区域 | 规格 | 依据 |
| --- | --- | --- |
| 侧栏 | 280px；折叠动画 `width + opacity`，`--dur-base` | `AIChat.tsx:6210` |
| 对话列 | 768px；桌面内边距 32px，移动 16/20px | `AIChat.tsx:5310` |
| 空态 | 头像 72px 圆 + 名称（19px 起，现状 24px 待收）+ 一句说明 + 3 个建议胶囊，顶部留白 14vh | `AIChat.tsx:5332-5352` |
| 用户气泡 | 右对齐，`rounded-card`，`bg-sunken` | — |
| 助手消息 | 左对齐无气泡，正文 15px / 行高 1.7 / `max-w-[72ch]` | `AIChat.tsx:617` |
| 流式 | 末条助手消息逐字追加；`ThinkingBlock` 展示推理耗时；来源行 ≥2 条才出现 | `AIChat.tsx:704` |
| 错误 | 三段式（事实 + 动作 + 按钮组），`border-danger/25`、`bg-danger/[0.06]`；auth 时给"打开设置" | `AIChat.tsx:740-800` |
| composer | `rounded-sheet` 26px，`p-1.5 pl-2`，focus-within 边框转 accent 45% + `shadow-card` | `AIChat.tsx:5644` |

状态矩阵：

| 状态 | 触发 | 界面表现 | 可执行动作 |
| --- | --- | --- | --- |
| 空态 | 无消息 | 头像 + 3 胶囊 | 点胶囊直接发送 |
| 加载首包 | 已发送、未收到首 token | 末条助手位显示思考块（不铺骨架屏） | 停止 |
| 流式 | 收到 delta | 逐字追加 + 滚动跟随 | 停止 |
| 完成 | 流结束 | 来源行 / 操作条淡入 | 重试、复制、朗读 |
| 错误-auth | 401/403 | 错误块 + "打开设置" | 打开设置、重试 |
| 错误-network | 超时/断网 | 错误块 + "检查网络或代理后重试" | 重试 |
| 错误-other | 其他 | 错误块 + "稍后重试" | 重试 |

### 7.2 角色页 `[提议]`

- 现状能力：Live2D 舞台 + 角色设定（`buildLorePrompt` / `loadLore`）+ 语音（TTS 后端 / 浏览器兜底）。
- 原型只做"角色卡 + 舞台预览 + 设定入口"三块，**不新造角色编辑器**。
- 沉浸模式消息区限高 `36dvh`（横屏 `32dvh`），舞台在下方/背景，人脸安全区不被遮挡（`AIChat.tsx:5293`）。
- 状态：未开启 Live2D 时给空态（与 `04-agent-panel-live2d.png` 一致），不显示黑屏 canvas。

### 7.3 技能页 `[提议，未实现]`

- 只读视图：技能名 / 来源（SkillHub、ClawHub、其他 Provider）/ 状态（未安装、已安装、需更新、错误）/ 版本。
- 主操作只有一个：「在 Agent 中打开」/「询问 Agent」。安装、更新、卸载一律**不放在 Web**。
- 必须显示的边界提示：
  - Web 不执行 Shell；
  - 技能生命周期由 `Lumia-agent` 宿主负责；
  - 当前 `SHOW_INTEGRATIONS = false`，此页为提议，接口未实现。
- 空态文案："还没有可展示的技能。技能由桌面 Agent 安装与管理。"——不写"去商店逛逛"。

### 7.4 设置页

- 保持全屏页；左侧（桌面）分区锚点，右侧内容；Section 之间 24px（`--space-section`）。
- 分区沿用现状 9 项，`插件与集成` 保持隐藏并标注原因。
- 表单项：label 13px / 说明 12px `fg-faint` / 控件高 36–40px；错误提示用 `danger-strong`，不用红色边框闪烁。
- 危险操作（清空会话、重置 token）需二次确认（复用 `ConfirmDialog`）。

---

## 8. 动效规范

### 8.1 现状 vs 建议

| 令牌 | Still 现状 | 建议 | 理由 |
| --- | --- | --- | --- |
| `--dur-quick` | 160ms | 160ms（不变） | 已够用 |
| `--dur-base` | 240ms | 240ms（不变） | — |
| `--dur-slow` | 360ms | 360ms（不变） | — |
| `--dur-hover` | 无 | **新增 75ms** | hover 变色/位移，需比 160 更快才不"拖" |
| `--dur-panel` | 无 | **新增 440ms** | 侧栏折叠、设置页进出等大面积布局变化 |
| `--dur-press-in` | 90ms | 90ms（不变） | 与 Tone 一致 |
| `--dur-press-out` | 230ms | 230ms（不变） | 与 Tone 一致 |
| `--ease-soft` | `cubic-bezier(.22,1,.36,1)` | 不变 | 与 Tone `cubic-bezier(.23,1,.32,1)` 差异不可辨，不换 |
| exit 缓动 | `--ease-standard` `cubic-bezier(.4,0,.2,1)` | **新增 `--ease-exit` `cubic-bezier(.4,0,1,1)`** | 退出要"加速离开"，标准曲线会显得黏 |
| press scale | 仅胶囊 `0.99` | 统一 `0.98`（卡片/按钮）/ `0.95`（小图标按钮） | 现有值过轻，按压反馈不足 |
| reduced-motion | 未见统一处理 | **全局 `0ms`** | 不是缩短，是取消 |

### 8.2 分层规则

| 层级 | 允许的动效 | 时长 | 禁止 |
| --- | --- | --- | --- |
| L0 背景/舞台 | Live2D 自身呼吸、背景渐变 | 由模型驱动 | 不与 UI 动效抢注意力 |
| L1 布局 | 侧栏折叠、设置页进出、面板展开 | 440ms `--ease-soft` | 不用 spring，不做回弹 |
| L2 内容 | 消息进入 `kfade`、错误块出现、来源行淡入 | 240ms | 不做逐条 stagger 超过 60ms 间隔 |
| L3 控件 | hover 75ms、press 90/230ms | 75 / 90 / 230 | 不做阴影脉冲、不做边框闪烁 |
| L4 反馈 | toast、复制成功、语音播放指示 | 160ms 进 / 360ms 出 | 不叠加多个 toast |

约束：
- 同一时刻**只允许一个 L1 或 L2 动效在跑**；L3 不阻塞 L1。
- 所有动效只能改 `transform` / `opacity` / `width`（仅侧栏）/ `background-color`。禁止动画 `height`、`box-shadow`、`filter`。
- 流式追加不做"打字机光标闪烁"以外的装饰；光标用 1px 竖线，`opacity` 呼吸 1.2s。
- 滚动跟随用 `scrollTop` 直接定位，不做 `scroll-behavior: smooth`（长会话会拖）。

### 8.3 降级

| 条件 | 行为 |
| --- | --- |
| `prefers-reduced-motion: reduce` | 所有时长 0ms，`transform` 归零；保留状态变化本身 |
| `navigator.hardwareConcurrency <= 4` 或已开省电 | 关闭 L1 动效，L2 降为纯淡入 120ms（既有 `isLowPerfDevice` 可复用，`src/lib/perf.ts`） |
| Live2D 开启且正在说话 | L2/L4 动效减半，避免与口型抢帧 |
| 后台标签页 | 暂停所有非必要动效，回到前台一次性恢复 |

---

## 9. 组件映射

| Tone / artideck 能力 | Still 现有对应 | 决策 |
| --- | --- | --- |
| `ToneChatThread`（740px） | 对话列 `max-w-3xl` + 正文 `72ch` | **不改宽度**，只校准内边距 |
| Tone 按钮（press .98/.95） | `ui.tsx` 与散落 button class | 收敛按压值，不新建组件 |
| Tone Switch 40×22 | 设置页开关 | 维持现状尺寸，只统一 focus ring |
| Tone z 阶梯（8 档） | `index.css` 8 档（base/sticky/content/dropdown/backdrop/modal/popover/toast） | 保留 Still 命名，修正误用（消息区/顶栏/composer 各归其位） |
| Tone overlay glass（3 原语） | 无 | **不引入**；若未来需要，只允许 popover/modal/toast |
| Tone 字号硬下限 | `--fs-12` 已存在 | 补一条 lint/检查项，禁止 `text-2xl` 等越界类 |
| Tone spring 四档 | 无 | 不引入；Still 用 cubic-bezier 已足够，避免与 Live2D 抢帧 |
| artideck `design-system` skill | 本文 + `visual-style-assessment.md` | 借鉴"规范即检查项"，用自己语言重写 |
| artideck `interface-craft` skill | 无 | 只取"一次只动一个元素"原则，不引代码 |
| artideck artifacts 应用 | 无 | **不复刻**；产物能力已在 `ArtifactList` / `ArtifactDetail` |

---

## 10. 落地成本

工作量用 S/M/L 表示（S ≈ 单文件小改、M ≈ 跨 3–5 文件、L ≈ 涉及状态机或新页面），不给时间估计。

| 项 | 范围 | 工作量 | 风险 |
| --- | --- | --- | --- |
| P0 动效令牌补齐（75/440/`--ease-exit`） | `src/index.css` + 调用点替换 | S | 低；纯 token |
| P0 按压值统一 0.98/0.95 | `AIChat.tsx` 空态胶囊、错误块按钮、`ui.tsx` | S | 低 |
| P0 z 轴语义修正（sticky→content/dock） | `AIChat.tsx` 三处 | S | 低，但需回归浮层遮挡 |
| P0 `text-2xl` → `text-title` | `AIChat.tsx:5340/6377` | S | 低；会小 1px，需截图对比 |
| P1 字号/圆角越界检查项 | 新增脚本或 lint 规则 | M | 中；需定义豁免清单 |
| P1 移动端 composer 安全区与键盘遮挡回归 | `AIChat.tsx` | M | 中；依赖真机 |
| P2 角色页一级化 | 路由 + 侧栏 + `Live2DStage` 复用 | L | 高；涉及导航结构，需先确认产品 |
| P2 技能页只读视图 | 新页面 + Agent 通信接口（当前无接口） | L | **高；后端未实现，不可先做 UI** |
| P2 设置分区锚点 | `SettingsTab.tsx` | M | 低 |

明确不做：
- 不引入 Tone 组件源码；
- 不引入 artideck 任何内容；
- 不做玻璃拟态；
- 不把设置改成浮层；
- 不在 Web 端做技能安装/卸载。

---

## 11. "100% 对齐 tonenote" 的风险结论

**结论：不可行，且不建议。**

| 风险 | 具体表现 |
| --- | --- |
| 推翻已定视觉 | `visual-style-assessment.md` 已确认暖米底 + 鼠尾草绿的对比度结论（fg 12.7:1、muted 5.8:1 等）；换 Tone 冷调需重算全部对比度，`accent-soft` 上的 4.59:1 会重新跌回不达标 |
| 类名与 token 全面重写 | 现有 `--text-title: 23px` / `rounded-card: 20px` 与 Tone 的 22/26、6/10/16/22 全不对齐，等于全站改类名 |
| 与 Live2D 视觉冲突 | Live2D 角色偏暖色，冷调 UI 会让舞台"贴上去"，破坏既有"角色在工作台里"的设定 |
| 动效体系冲突 | Tone 用 spring（240/290/260/370ms），Live2D 说话时已经在跑 60fps 动画；加 spring 会明显掉帧 |
| 维护成本 | 每次 Tone 升级都要重新对齐，而它仍在活跃迭代（v1.2、近期提交） |
| 收益低 | 用户感知最强的是**响应速度、错误可恢复、状态清晰**，不是 4px 圆角差 |

**建议对齐比例：**

| 维度 | 建议比例 | 具体内容 |
| --- | --- | --- |
| 规则对齐 | **35–45%** | 动效时长集合、press 非对称、reduced-motion 0ms、z 轴语义、字号硬下限、overlay-only glass 约束 |
| 视觉皮肤对齐 | **0–10%** | 仅取"90/9/1 的信息层级分配"这一条原则；色相、圆角、字号一律保持 Still |
| 组件库对齐 | **0%** | 不引入任何 Tone 组件源码或 registry |
| 方法论借鉴（artideck） | 仅文字结论 | 规范即检查项、一次只动一个元素 |

判断标准：**凡是"约束"就对齐，凡是"外观"就保留**。

---

## 12. 原型说明

文件：[`chat-agent-prototype.html`](./chat-agent-prototype.html)（单文件，内联 CSS/JS，无外链、无网络请求）。

用法：
- 顶部工具条切换 **视口**（桌面 1440 / 移动 390）、**主题**（亮/暗）、**状态**（空态/加载/流式/错误/正常），左侧切换 **对话 / 角色 / 技能 / 设置**。
- `M` 键切换移动视口，`D` 键切回桌面，`R` 键切换 reduced-motion 模拟，`A` 键开关标注层。
- 标注层（默认开）在每个模块右上角标 `来源: 代码行号` / `提议` / `未实现`，所有非现状内容都带标签。
- 原型内所有文本都是占位或来自现有代码的文案，**不接业务数据**；`发送` 只会播放本地假流式，不产生网络请求。

覆盖范围：

| 维度 | 覆盖 |
| --- | --- |
| 视口 | 1440×900、390×844 |
| 导航 | 对话 / 角色 / 技能 / 设置 |
| 状态 | 空态、加载（思考块）、流式、错误（auth/network）、正常 |
| 主题 | 亮 / 暗（对应当前 token） |
| 降级 | `prefers-reduced-motion: reduce` 与手动 R 开关 |
| 标注 | 数据来源、提议/未实现、边界提示 |

原型截图（可直接用于评审）：

| 文件 | 视口 | 内容 |
| --- | --- | --- |
| `screenshots/prototype-desktop-chat-empty.png` | 桌面 | 对话空态 + 3 个建议胶囊 |
| `screenshots/prototype-desktop-chat-normal.png` | 桌面 | 正常对话：思考块、列表、来源行 |
| `screenshots/prototype-desktop-chat-loading.png` | 桌面 | 加载：思考块 + 等待首个 token |
| `screenshots/prototype-desktop-chat-error.png` | 桌面 | 错误：鉴权失败三段式错误块 |
| `screenshots/prototype-desktop-character.png` | 桌面 | 角色页：舞台、人脸安全区、角色卡 |
| `screenshots/prototype-desktop-skills.png` | 桌面 | 技能页：提议横幅、只读列表、空态 |
| `screenshots/prototype-desktop-settings.png` | 桌面 | 设置页：锚点 + 分区表单 |
| `screenshots/prototype-desktop-dark.png` | 桌面 | 暗色对话 |
| `screenshots/prototype-mobile-chat.png` | 移动 | 移动对话空态 |
| `screenshots/prototype-mobile-settings.png` | 移动 | 移动设置（单列） |
| `screenshots/prototype-mobile-skills.png` | 移动 | 移动技能列表（上下堆叠） |

未覆盖（明确不在本版）：
- 真实消息渲染（Markdown/代码高亮）；
- 知识库块编辑器；
- 学习/复习流程；
- 技能安装流程（设计上就不属于 Web）。

---

## 13. 待确认

1. "角色"提升为一级导航是否在产品范围内？当前它只是 Agent 面板的一个 tab。
2. 技能页只读视图依赖 Agent 宿主回报接口，**该接口尚不存在**；是否先只做空态？
3. `SHOW_INTEGRATIONS` 是否计划打开？若打开，设置页需要重新排版"插件与集成"分区。
4. 是否接受把 `text-2xl`（24px）收敛到 `--text-title`（23px）？会带来 1px 的视觉变化，需要设计确认。
