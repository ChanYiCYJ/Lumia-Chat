# Lumia core 跨端设计系统备忘录

> 范围：Windows / macOS / Android + 作为其他产品基座（Lumia Project）。
> 性质：设计思考与规范建议，**不含代码改动**；实现由前端开发工程师落地。
> 依据：本仓库 `src/index.css`、`src/lib/theme.tsx`、`src/components/ui.tsx`、`src/lib/live2dCore.ts`、`src/lib/perf.ts` 的现状盘点。

---

## 0. 一句话结论

**"纸感低饱和 + 语义色命名"这层可以整体外带；真正阻碍跨端的是三处未 token 化的东西——字号、层级、布局断点，以及一层掩盖了真实语义的旧色阶兼容层。** 先把这三件事归一化，再谈抽 core；否则抽出去的是 Web 的历史包袱，三端各承受一次。

建议的答案不是"一套 token 全平台照抄"，而是 **四层结构 + 极小的平台覆写面**：语义层稳定，平台层只允许改 6 类变量（字号、密度、动效预算、层级映射、浮起方式、交互提示），组件层只认 `layout / density / capability` 三个属性。

---

## 1. 现状盘点（决定"能不能复用"的事实）

| 维度 | 现状 | 跨端结论 |
| --- | --- | --- |
| 语义色 | 17 个语义变量（bg/surface/sunken/line/fg/accent/brand/status），亮暗同名覆写 `index.css:10-72` | **可直接复用**，命名质量高 |
| 旧色阶兼容层 | 约 200 个 gray/blue/indigo/violet/sky/emerald/amber/red 值重映射到自然色系 `index.css:95-260+` | **不外带**，是最大技术债 |
| 圆角 | 5 档 `--radius-sm/control/card/sheet/pill` = 8/12/20/26/999 | **直接复用**，这是品牌辨识最强的载体 |
| 阴影 | 3 档 soft/card/float，亮暗两套 | 复用，但桌面需换表达方式（见 §2） |
| 字体 | 单个 `--font-sans`，Manrope 走 Google Fonts CDN `index.html:24-30` | 复用字体栈，**必须改自托管** |
| 字号 | **无 token**。任意值 250+ 处：`text-[11px]`×126、`[10px]`×73、`[13px]`×32、`[12px]`×22、`[9px]`×16、`[11.5px]`×15、`[10.5px]`×12… | **必须先新建**，跨端第一阻塞项 |
| 间距 | 无 token，直接用 Tailwind 4px 基数 | 复用基数，补密度档 |
| 层级 | **无 token**。散落 z-10/20/30/40/50 与 z-[60/70/71/80/81/95/97/100/110] | **必须先新建**，桌面窗口化必崩 |
| 断点 | Tailwind 默认，仅 9 处 `lg:`（侧栏、Agent 面板、Insight 面板） | 换成容器查询 + 显式 layout 模式 |
| 布局常量 | 侧栏 280px（`AIChat.tsx:5967`）、面板 300–520px（`AIChat.tsx:2041-2053`）、正文 72ch/34rem | 提为布局 token |
| 动效 | `--ease-soft/standard` + `--dur-quick/base/slow` = 160/240/360ms，20+ keyframes | 复用，加平台档位 |
| 暗色 | `.dark` class + `@custom-variant dark`，三态 auto/light/dark（`theme.tsx`） | 复用；桌面需接系统外观事件 |
| 可访问性 | 有 `:focus-visible` 统一描边；`prefers-reduced-motion` 有但**两处重复且参数冲突**（`index.css:1562` 0.001ms / `chat.css:110` 0.01ms）；**零 `@media (hover: hover)`** | 复用焦点规范，补 hover 能力查询 |
| 色值泄漏 | CSS 内仍有 182 个唯一硬编码 hex + 20 处 rgba（Milkdown 段最集中，含残留蓝 `index.css:1193`） | 抽取前清掉，否则三端继承 |
| Mantine | 是依赖但 src 内**无直接引用**，仅经 `@blocknote/mantine` 间接生效 | 不建第二套主题系统，只做 BlockNote 映射 |

**对比度实测**（当前 token 值，WCAG 2.1）：

| 组合 | 值 | 比值 | 判定 |
| --- | --- | --- | --- |
| 亮 fg / bg | #2c2e2b / #f7f6f2 | 12.67 | 通过 |
| 亮 fg-muted / surface | #7c7e77 / #fffdf9 | **4.05** | 正文不达标（本就用于 10–12px） |
| 亮 fg-muted 70% / surface | #a3a49e | **2.47** | 严重不达标（`AIChat.tsx` 实际使用） |
| 亮 fg-muted 50% / surface | #bebeb8 | **1.84** | 严重不达标 |
| 亮 warning / surface | #b0853f | **3.30** | 正文不达标 |
| 暗 fg-muted / surface | #a3aba3 / #232926 | 6.29 | 通过 |
| 暗 fg-muted 70% / surface | #7d847e | **3.86** | 不达标 |
| 暗 line / bg | #333b35 / #1c211e | 1.41 | 分割线近乎不可见 |

结论：**这套色系"观感没问题、可用性不达标"**。跨端会把 4.05 和 2.47 同时复制三份，且 Windows 低 DPI + 小字号会让问题显性化。归一化阶段必须先把 muted 修到 ≥4.5。

---

## 2. Token 复用矩阵：可直接复用 / 按平台调整 / 不要外带

### A. 直接复用（值可微调，名称与语义不变）

- **17 个语义色**：`bg / surface / surface-raised / sunken / line / line-strong / fg / fg-muted / accent / accent-soft / brand / on-brand / success / warning / danger / lavender / sand`
- **圆角 5 档**：8 / 12 / 20 / 26 / pill —— 跨端最稳的识别符号，Android 上刻意**不**对齐 Material 3 的 12/16/28，这是品牌选择
- **缓动 2 条 + 时长 3 档**（`--ease-soft`、`--ease-standard`、160/240/360）
- **字体栈顺序**（Manrope → Inter → system → PingFang/YaHei）
- **焦点规范**：`:focus-visible` 2px accent 描边 + 2px offset（`index.css:317`），直接成为三端统一契约
- **内容宽度**：72ch 正文 / 34rem 表单列

### B. 按平台调整（同一 token 名，不同 profile 值）

| token 组 | Web | 桌面（Win/mac） | Android |
| --- | --- | --- | --- |
| 字号阶梯 | 现有密度 | 整数字号，禁用 .5px | body/meta +1px，行高 +1 |
| 密度 | 1.0 | 0.92（更紧的行/工具条） | 1.0，但**命中区独立于密度** |
| 命中区 | 40px 现状可接受 | ≥28px 行 / 32px 控件 | **≥48dp**（当前 h-10=40 不达标） |
| 浮起方式 | shadow 三档 | 以 1px 描边为主 + 轻阴影（原生窗口自带 chrome，重阴影显脏） | sheet 用 surface + scrim，少用 shadow-float |
| 动效时长 | 160/240/360 | 160/240/360 | 140/200/300（触屏更快的体感） |
| 动效降级 | reduce-motion | + 窗口遮挡/最小化/电池 | + 后台/低端档 |
| 层级 | 现有散值收敛 | 需映射到窗口与系统菜单 | 需映射到 sheet/dialog/IMM |
| 字体来源 | 自托管 woff2 + 系统中文字 | 随包内置字体文件 | 系统 Noto/Roboto + 内置拉丁 |

### C. 不要外带

1. **旧色阶兼容层**（`--color-gray-*` … `--color-red-*`）：它是"让旧页面不改也能变好看"的补丁，语义为 0。带进 core 等于把 Web 的偶然值变成平台规范。
2. **Milkdown 段的硬编码 hex**（182 个）：属于另一套并行编辑器的遗留，不是设计语言。
3. **`z-[71]/[81]/[97]/[110]` 这类局部调音值**：只能作为映射前的原料。
4. **`text-[9px]/[10.5px]/[11.5px]` 等半像素字号**：在 125%/150% 缩放下变成 11.25/13.1/14.4px 的非整数，Windows 上直接发虚。
5. **`isLowPerfDevice` 的 UA 兜底判定**（`perf.ts:27-35`）不应作为跨端能力判据，只保留"设备档位"语义。

### D. 需要新建的 token（P0 范围）

```text
类型：--text-display/title/body-lg/body/meta/micro  （每个都带 --leading-*）
      建议基线（web/桌面 → 移动）：
      display 23/30 → 24/32
      title   17/24 → 18/26
      body-lg 15/24 → 16/26
      body    14/22 → 15/24
      meta    12/17 → 13/19
      micro   10.5/15（仅限非语义装饰：页脚、时间戳）→ 移动 11/16
      规则：micro 承载的信息不得是唯一入口；低于 11px 不承载语义。

层级：--layer-base 0 / raised 10 / sticky 100 / panel 200 / sheet 300
      / modal 400 / toast 500 / tooltip 600 / system 900
      现有 40+ 处散值唯一映射到这几档。

布局：--layout-sidebar 280px / --layout-inspector-min 300px / --layout-inspector-max 520px
      / --layout-content 72ch / --layout-form 34rem

密度：--density-scale（0.92 / 1.0）；--hit-min（32px / 48px）与密度解耦

能力：--motion-tier（full/lite/reduced/frozen）；--character-tier（l0..l4）
```

---

## 3. 桌面与移动：共用什么、分开什么

### 3.1 共用内核（必须一致，改动需三端评审）

- 视觉基因：色相关系、圆角语言、间距节奏、字体层级**比例**、图标描边粗细、阴影/描边的"轻"取向
- 组件解剖与状态命名：`default / hover / active / selected / focus-visible / disabled / loading / error / empty`
- 信息架构：会话 → Agent 面板 → 知识库 / 学习 / 设置，**同一套命名与同一套层级顺序**
- 反馈语义：成功/警告/危险 三色 + 三档 toast + 一次确认原则
- 文字与文案：同一字符串表，不因端改口吻

### 3.2 分开定义（各自一份规范，禁止互相"顺手复用"）

| 主题 | 桌面 | 移动 |
| --- | --- | --- |
| 布局 | 三栏可调：侧栏 280 折叠、主区、Inspector 300–520 可拖拽 | 单栏 + 底部 sheet（现 `AIChat.tsx:6054`），一次只一层 |
| 导航 | 常驻侧栏 + 快捷键；折叠后 `inert` 保留挂载 | 抽屉 + 手势返回 + 系统返回键 |
| 窗口 | 最小尺寸、拖拽区、窗口状态持久化、mac 菜单栏 / Win 标题栏 | 无窗口概念；安全区 + 键盘 inset（已有 `viewport-fit=cover`、`interactive-widget=resizes-content`） |
| 指针 | hover 预反馈、右键上下文菜单（当前全库缺失）、拖拽（现有 KB 树/Artifact/面板手柄） | 长按替代右键；hover 样式必须被 `@media (hover:hover)` 隔离，否则触屏出现"粘住"的高亮 |
| 键盘 | ⌘/Ctrl+K 命令面板、⌘Enter 发送、Esc 逐层关闭、Tab 焦点环全覆盖、可拖拽分割线可聚焦 | 仅软键盘；`Enter` 行为跟随用户偏好 |
| 命中区 | 28–32px，鼠标精度可接受 | 48dp，且相邻控件间距 ≥8dp |
| 滚动 | 可见滚动条、`scrollbar-gutter: stable` 防跳动 | 惯性滚动 + `overscroll-contain`（已有） |
| 多实例 | 多窗口 / 常驻托盘伴侣模式 | 单实例 |
| 系统集成 | 系统外观、通知、开机自启、文件拖入 | 分享、通知、深链、生物识别 |

**判定信号要改**：现在布局靠视口宽度（`lg:`）。桌面窗口可任意缩放，且 Inspector 是**用户拖拽**决定的，视口宽度不是正确信号。规范上要求：**布局模式由 `layout` 显式传入（mobile / desktop），面板内部用容器查询**，`lg:` 只作为 Web 回退。

### 3.3 关键组件状态补充（现状缺口）

| 组件 | 桌面必须补 | 移动必须补 |
| --- | --- | --- |
| 会话项 | hover 预览、右键菜单、重命名快捷、拖拽排序、键盘上下 + Enter | 滑动删除/置顶、长按菜单 |
| 消息气泡 | 文本选择、复制/引用快捷键、悬停工具条 | 长按复制、点按展开 |
| 输入框 | 多行自适应 + ⌘Enter、@ 提及、拖入文件 | 键盘抬起后可视区重算、语音入口 |
| Agent 面板 | 拖拽手柄 4px 命中 + `cursor-col-resize`、双击复位、键盘调整宽度 | sheet 全高 90%、下拉关闭、手势不与内部滚动冲突 |
| 表格/长文 | 列宽拖拽、横向滚动条 | 卡片化降级或横向滑动 + 边缘渐隐提示 |

---

## 4. Live2D 与动效：性能边界与降级

### 4.1 现有机制（可直接作为 cross-platform 基线）

`live2dCore.ts` 已具备的分层能力，建议原样提升为"角色运行时契约"：

- DPR 钳制：沉浸 1.5 / 普通 2 / 低端 1（`live2dCore.ts:507-513`）
- 低端档：`antialias:false` + `ticker.maxFPS=30`（`:518-520`）
- 低端档关闭动作与表情，仅保留事件驱动（`:871`、`:909`）
- ticker 仅在"有容器 + 页面可见 + 不忙"时运行（`:978-1000`）
- `sharedTicker:true` 保证口型与渲染同帧（`:504`）——这条是正确性，不是性能，**不可作为降级项**
- 纹理 404 → 透明 PNG 兜底（`:473-483`），加载失败给出重试而非无限 loading

### 4.2 建议的 5 档能力阶梯

| 档位 | 参数 | 适用 | 表现取舍 |
| --- | --- | --- | --- |
| **L0 Full** | DPR≤2，AA on，60fps | 桌面独显 / 高端 Web | 待机动作 + 全表情 + 口型 + 轻微呼吸 |
| **L1 Balanced** | DPR≤1.5，AA off，45–60fps | 桌面核显 / 高端手机 | 全表情 + 口型，待机动作降频 |
| **L2 Lite**（现低端档） | DPR1，AA off，30fps，无待机动作 | 中低端 Android / 老设备 | 仅事件表情 + 口型（口型是反馈，保留） |
| **L3 Poster** | 无 canvas，静态立绘 + 3–5 张表情图切换 | 低端设备 / WebGL 上下文反复丢失 / 电池 <20% | 表情仍由业务事件驱动（复习成功/失败） |
| **L4 None** | 无角色，纯排版身份 | 极端降级 / 企业部署 / "不要角色"的用户偏好 | 需另设计非角色视觉锚点，避免界面显得空 |

触发顺序：用户偏好 > reduce-motion > 设备档 > 运行时信号（FPS<24 持续 3s、canvas 面积 >1.2M px、加载 >8s、上下文丢失 2 次、窗口遮挡、电池低）。

### 4.3 三端性能边界

| | 桌面（Win/mac） | Android |
| --- | --- | --- |
| GPU | 充裕，但笔记本有功耗/发热与"静音风扇"诉求 | 弱 GPU + 透明画布 fill-rate 是主要瓶颈 |
| 关键风险 | 窗口遮挡/最小化**不一定触发 `visibilitychange`**，ticker 会白跑 | WebView 切后台易丢 WebGL 上下文；1080×2400 全屏透明画布极贵 |
| 建议 | 渲染可给到 L0；接窗口 occlude/blur；电池模式降到 L1/L2 30fps；支持"陪伴模式"大尺寸展示 | 直接起步 L2；把 canvas 逻辑尺寸封顶（约 1.2M px）再 CSS 缩放；监听 `webglcontextlost` 并重建；角色与消息列表分层合成，不叠加 |
| 资产 | 随包内置模型/贴图，离线可用 | 首屏只加载必要贴图，表情图懒加载；禁止在弱网下阻塞首屏 |

**降级必须预置静态海报**：现在的失败态是"加载失败 + 重试"（`Live2DBackground.tsx`），L3 应直接落到一张品牌立绘（可复用 `public/lumia-avatar.png` 的构图语言，但需要专门的半身立绘），而不是让用户看到空白或错误。

### 4.4 动效边界

- **必须保留**（信息性）：sheet/modal 进出、列表插入淡入、打字指示、焦点移动、progress
- **可降级**（装饰性）：`backdrop-blur`（12+ 处，Android 上单项最贵，lite 档改实色 scrim）、粒子/呼吸光、视差、角色待机动作
- **必须关闭**：reduce/frozen 档下所有持续动画，包括角色 idle
- **统一源**：两处 `prefers-reduced-motion` 合并为一处；建议 `--motion-tier` 由 JS 能力检测写入根节点，CSS 与 React 共用同一开关（现在 CSS 与业务逻辑各判一次）
- **时长上界**：任何过渡 ≤360ms，进出场 ≤300ms，超时必须说明理由

---

## 5. 三端"一致但不生搬"：分层与治理

### 5.1 四层结构（建议抽 core 的分层）

```text
L0 Primitive   原始色阶 / 间距基数 / 圆角 / 缓动 / 字体度量
                不含语义，不上屏，仅被 L1 引用
L1 Semantic    17 语义色 + 6 字号角色 + 8 层级 + 3 浮起 + 密度 + 动效预算
                ★ 这是"Lumia 设计语言"的本体，跨端完全一致
L2 Platform    web/desktop/mobile 三个 profile，只允许覆写 6 类：
                字号绝对值、密度、命中区、浮起表达、动效预算、层级映射
L3 Skin        品牌皮肤（Lumia 与未来产品）：只换 L1 的值，不换结构
L4 Component   只消费 L1–L3；组件内允许的差异只有 layout / density / capability 三个 prop
```

**硬性规则**：
- 组件内禁止出现 `isMobile`、`Platform.OS`、`navigator.userAgent` 分支；平台差异必须上抬到 profile 或 capability。
- L2 只允许 **覆写值**，不允许新增 token 名——否则每加一端就多一套词汇。
- token 只增不删；删除与改名走 major 版本 + codemod。

### 5.2 "同观感"到底同什么

**同（可量化校验）**：语义色对比度区间、字号比例关系、圆角与间距节奏、层级顺序、组件状态数量与命名、动效性格（低回弹、ease-soft）、文案。

**不同（允许且应该）**：绝对字号、行高、密度、命中区、导航模型、浮起表达（阴影 vs 描边）、滚动与手势、过渡时长、hover 语义、窗口 chrome、角色的出场方式与占比。

**一条判据**：「把三端截图去色后叠在一起，信息层级应当能对上；彩色并排看，密度与交互提示应当明显不同。」能对上说明 token 层正确；看不出差异说明只是照抄，没有适配。

### 5.3 治理机制

1. **单一真源**：`tokens.json` → 生成 CSS 变量 + TS 类型（后续可扩 Swift/Kotlin）。禁止在组件里写死值。
2. **PR 门禁**：新增/修改颜色必须附对比度计算；改字号必须附 125%/150%/200% 缩放截图；改层级必须过"sheet + modal + toast 同时存在"的叠层用例。
3. **视觉回归**：3 组视口 × 2 DPR（360×2 / 1280×1.25 / 1440×2）+ 亮暗 = 12 张基线。
4. **变更分级**：token 值微调（minor）/ 新增 token（minor）/ 删改 token（major + 迁移期双发）。
5. **文档形态**：每个组件一页，写清 anatomy、8 个状态、三端差异点、禁用场景——对应到 `src/components` 的具体组件与 props，而不是概念图。

---

## 6. 边界（明确不做什么）

1. **不做换皮式重设计**：P0 只做归一化，观感应基本不变；视觉改版单独立项。
2. **不引入第二套主题系统**：不接 Mantine `ThemeProvider`、不全量映射 Material 3 tokens；只做 BlockNote/Mantine ↔ L1 的**最小映射**（编辑器内圆角、色、字号三类）。
3. **不改 vendored 运行时**：`public/lib/live2d*.min.js` 不动；所有性能收益只能来自配置（DPR/FPS/AA/分层）与资源策略。
4. **不承诺像素级一致**：承诺的是层级、节奏、色彩关系、组件行为一致；不承诺逐像素对齐。
5. **不在本期替换 Live2D 渲染技术**：桌面/移动仍以 WebView 内 pixi 6 为实现，只定义"角色能力契约"（输入：emotion/motion/speak；输出：ready/loading/error + capability），为未来原生渲染留口。
6. **不迁移存储层**：localStorage 只加 adapter 接口（`get/set/remove/subscribe`），不改数据结构。
7. **不带旧色阶进 core**：core 里出现 `bg-blue-500` 视为不合规。
8. **体积敏感改动需前端评估**：字号/层级 token 化≈零成本；自托管字体、L3 立绘、第二套 profile 都需先出打包体积对比。

---

## 7. 风险

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| R1 | 旧色阶兼容层被当作"设计系统"外带 | 三端继承 ~200 个无语义值，后续无法按平台调 | P0 退役 + codemod 到语义色，core 禁止引用 |
| R2 | 字号无 token（250+ 任意值，含 9–11.5px 半像素） | Windows/Android 字体度量不同 → 换行、截断、按钮高度全变；125% 缩放发虚 | 先建 6 级阶梯并把 .5px 归整；micro 只给装饰 |
| R3 | 对比度已不达标（muted 4.05、70% 时 2.47、warning 3.30） | 三端同时复制缺陷，移动端户外可读性差；合规风险 | 提 muted 到 ≥4.5 亮/≥6 暗；禁用 `/70`、`/50` 承载正文 |
| R4 | 层级无 token（40+ 散值到 z-110） | 桌面多窗口/系统菜单/常驻面板叠层错乱，且难以调试 | 8 档层级 + 叠层用例门禁 |
| R5 | 布局靠 `lg:` 视口断点，而 Inspector 宽度由用户拖拽 | 桌面窗口拉窄时布局与拖拽状态互相矛盾 | 显式 `layout` + 容器查询 |
| R6 | 缺 `@media (hover:hover)` | 触屏 hover 粘住（`hover:bg-sunken`），桌面缺 hover 预反馈 | CSS 与 Tailwind 变体各加一层能力查询 |
| R7 | Google Fonts CDN 依赖（`index.html:24-30`） | 离线桌面/移动首次渲染 FOUT、布局抖动；CJK 回退在 Android 上不同 | 自托管拉丁 + 明确 CJK 回退栈 + 显式行高；字体不等宽场景做 fallback 度量 |
| R8 | Live2D 依赖 bestdori 同源反代 | 桌面/移动若无同源代理，模型直接不可用 | 角色契约里把"资源不可达"作为一等状态；随包内置默认模型 |
| R9 | 无 WebGL 上下文丢失恢复 | Android 切后台回来黑屏/白块 | 监听 `webglcontextlost` → 重建或直接落 L3 立绘 |
| R10 | Mantine/BlockNote 与自有 token 双真源 | 编辑器内圆角/色与外壳不一致，改一处漏一处 | 只做最小映射并纳入回归基线 |
| R11 | 主包已 883 kB，再叠 profile 与字体 | 移动弱网首屏劣化 | 平台层按需引入；字体/立绘走独立 chunk；改动前出体积对比 |
| R12 | core 以源码共享则耦合、以 npm 则版本错配 | 多点改动互相打架 | 先定 tokens 包单一真源 + 版本语义，UI 包可后置 |

---

## 8. 阶段建议

### P0 归一化（前提，不做就等于把债务复制三份）
范围：字号 6 级阶梯、8 档层级、密度/命中区、hover 能力查询、reduce-motion 合并为单一源、对比度修复、旧色阶退役、硬编码 hex 清零、`tokens.json` 落地。
验收：`grep "text-\["` 仅剩白名单；无 `bg-(gray|blue|indigo|violet|sky|emerald|amber|red)-`；正文对比度 ≥4.5；CSS 体积不增；三端截图观感与现状一致。

### P1 抽 core 骨架
`packages/tokens`（JSON → CSS/TS）+ `packages/ui`（headless 原语，只暴露 `layout/density/capability`）。Web 侧保持单 CSS 入口；用容器查询替换 `lg:`；布局常量 token 化。
验收：Web 切到新包后视觉回归零 diff；组件内无平台分支。

### P2 桌面规范落地（Win/mac）
窗口 chrome 与最小尺寸、快捷键体系（⌘K/⌘Enter/Esc/Tab）、右键菜单、三栏可调与双击复位、hover 预反馈、系统外观同步、Live2D L0/L1 + 窗口遮挡暂停。验收：仅键盘可完成"新建会话 → 提问 → 打开 Agent → 改设置"；125%/150% 缩放下无模糊与小字截断。

### P3 Android 规范落地
单栏 + sheet 导航、48dp 命中区、手势/返回键、安全区与键盘 inset、长按替代右键、Live2D L2/L3 + 上下文丢失恢复 + 离线资源（字体/运行时/立绘）。验收：低端机（4 核/4GB）首屏可交互且角色档位不高于 L2；切后台 30s 回来不黑屏。

### P4 多产品与治理
L3 皮肤层、12 张视觉回归基线、变更分级与 codemod 机制、组件规范页（每组件 8 状态 × 3 端）。

**顺序理由**：P0 的所有项都会被三端各付一次成本，越晚做越贵；P1 之后 P2/P3 才能并行；P4 依赖前面形成的稳定词汇。

---

## 9. 需要与团队确认的前置问题

1. 桌面壳选型（Tauri / Electron / WebView2+WKWebView）——决定窗口 chrome、字体内置、Live2D 能否复用 WebView。
2. Android 是 WebView 复用同一套 core，还是原生 Compose 另建——决定 L2 平台层是"值覆写"还是"另写组件"。
3. Live2D 在桌面是否需要"陪伴模式"（常驻置顶大尺寸）——会反向影响 L0 的资源与功耗预算。
4. 各产品是否允许使用系统强调色（macOS/Android）——建议不允许，品牌色是识别核心；但系统级控件（菜单、滚动条）应交给系统。
5. 品牌是否要求"三端同一张脸"还是"同一家族三种性格"——当前建议后者，桌面偏工具、移动偏陪伴。
