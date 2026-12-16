# P1 · Token 分层与一致性收尾

> 分支：`feat/visual-p1`（基于 `feat/visual-chat-hierarchy`）｜未推送、未合并、未部署
> 范围：token 抽取、对比度、hover / reduced-motion 一致化。**不改布局结构、不动 Live2D 运行时与 BlockNote 内嵌样式。**

---

## 1. Token 分层（`src/index.css`）

采用 `@theme static`，保证**所有 token 都会输出到产物**（普通 `@theme` 会把未使用的变量 tree-shake 掉，导致 `var(--space-block)` 在运行时变成 undefined）。

### L0 原始值（唯一允许写裸像素的地方）

| 组 | 值 |
| :--- | :--- |
| 字号 | `--fs-12` `--fs-13` `--fs-15` `--fs-19` `--fs-23` |
| 间距 | `--space-1/1-5/2/2-5/3/4/5/6/8` = 4/6/8/10/12/16/20/24/32px |
| 圆角 | `--r-8/10/12/16/20/22/26/full` = 8/10/12/16/20/22/26/999px |

### L1 语义（组件只允许用这层）

| 类别 | Token → L0 | 用途 |
| :--- | :--- | :--- |
| 字号 | `--text-meta` → 12 / `--text-sub` → 13 / `--text-body` → 15 / `--text-title-sm` → 19 / `--text-title` → 23 | 元信息 / 次级 / 正文 / 区块标题 / 页面标题 |
| 间距 | `--space-row` → 6 / `--space-field` → 10 / `--space-block` → 16 / `--space-section` → 24 | 行内 / 字段 / 块 / 分区 |
| 圆角 | `--radius-sm` → 8 / `control` → 12 / `card` → 20 / `sheet` → 26 / `pill` → 999 | 控件 / 卡片 / 浮层 / 胶囊 |
| 层级 | `--z-base/sticky/content/dropdown/backdrop/modal/popover/toast` = 0/10/20/30/40/50/60/70 | 已在 P0 收敛，本次未改 |
| 动效 | `--dur-quick/base/slow` 160/240/360ms、`--dur-press-in/out` 90/230ms、`--ease-soft/standard` | 已在 P0 建立，本次统一了组件侧引用 |

产物验证：`.text-meta{font-size:var(--text-meta)}`、`--text-meta:var(--fs-12)`、`--space-block:var(--space-4)` 均出现在 `dist/assets/index-*.css`。

### 字面量替换（80 处 → 0）

| 原值 | 替换为 | 处数 |
| :--- | :--- | ---: |
| `text-[13px]` | `text-sub` | 34 |
| `text-[12px]` | `text-meta` | 22 |
| `text-[13.5px]` | `text-sub`（半像素归整） | 9 |
| `text-[12.5px]` | `text-meta`（半像素归整） | 7 |
| `text-[15px]` | `text-body`（含 `fontSizeCls` 的 base 档） | 5 |
| `text-[23px]` | `text-title` | 2 |
| `text-[19px]` | `text-title-sm` | 1 |

`grep -rho 'text-\[[0-9.]*px\]' src` → **空**。`text-xs`（=12px）保留，语义上等价 `text-meta`，新代码优先用 token。

### 动效参数统一（52 处）

`duration-150`(14) / `duration-200`(24) → `duration-[var(--dur-quick)]`；`duration-300`(14) → `duration-[var(--dur-base)]`。剩余时长只来自 token，不再有 150/200/300 的散装值。

---

## 2. 对比度（数值取自构建产物 `dist/assets/index-*.css` 的真实变量）

### 浅色（背景 `#f7f6f2` / 卡片 `#fffdf9` / 凹陷 `#efede5`）

| Token | 值 | bg | surface | sunken | 目标 | 结论 |
| :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| `fg` | `#2c2e2b` | 12.67 | 13.49 | 11.69 | 4.5 | ✅ |
| `fg-muted` | `#5f615a` | 5.81 | 6.18 | 5.36 | 4.5 | ✅ |
| `fg-faint` | `#6b6c66` | 4.90 | 5.22 | 4.52 | 4.5 | ✅ |
| `accent` | `#5c6b58` | 5.25 | 5.59 | 4.84 | 4.5 | ✅ |
| **`danger`（改）** | `#8f5d55`（原 `#9b6961`） | **5.02** | 5.35 | **4.64** | 4.5 | ✅（原 4.23/3.91 不达标） |
| **`warning`（改）** | `#a67c37`（原 `#b0853f`） | **3.49** | 3.72 | **3.22** | 3（图形） | ✅（原 sunken 2.86 不达标） |
| `warning-strong` | `#8a6420` | 4.95 | 5.27 | 4.57 | 4.5 | ✅ |
| `success-strong` | `#4a6b56` | 5.50 | 5.86 | 5.08 | 4.5 | ✅ |
| `border-control` | `#8f8d86` | 3.07 | 3.27 | — | 3（控件） | ✅ |
| `line` | `#e7e4db` | 1.18 | — | — | 装饰 | 仅分隔线，不用于控件边界 |

### 暗色（背景 `#1c211e` / 卡片 `#232926` / 凹陷 `#2a312c`）

| Token | 值 | bg | surface | sunken | 目标 |
| :--- | :--- | ---: | ---: | ---: | :--- |
| `fg` | `#efeee8` | 14.05 | 12.75 | 11.48 | ✅ |
| `fg-muted` | `#b4bcb4` | 8.39 | 7.62 | 6.86 | ✅ |
| `fg-faint` | `#a3aba3` | 6.93 | 6.29 | 5.66 | ✅ |
| `accent` | `#a8b8a0` | 7.80 | 7.08 | 6.37 | ✅ |
| `danger` | `#d09a91` | 6.78 | 6.15 | 5.54 | ✅ |
| `warning` / `warning-strong` | `#d0a86a` / `#e0bd85` | 7.38 / 9.17 | 6.70 / 8.32 | 6.03 / 7.49 | ✅ |
| **`border-control`** | `#7a7c72` | **3.85** | **3.50** | — | ✅（控件 ≥3） |
| `line` | `#333b35` | 1.41 | — | — | 仅分隔线 |

同时清理：`text-warning`（文字用）→ `text-warning-strong`；`bg-fg-muted/35`（状态点，35% 透明度低于 3:1）→ `bg-border-control`。全仓已无 `text-fg-muted/NN` 透明度写法。

---

## 3. hover 与 reduced-motion

### hover 能力

- Tailwind 4 的 `hover:` 变体在产物里已经编译为 `@media (hover:hover)`（`dist` 中 14 处），所以组件内的 `hover:` 类**天然只对指针设备生效**。
- 手写 CSS 里 7 条会改变视觉的 `:hover` 规则补上了同样的守卫（避免触屏"点完仍高亮"粘连）：
  `.card-hover:hover`、`.markdown-body a:hover`、`.markdown-body img:hover`、`.kimo-kb-tree-row:hover`、`.kimo-kb-tree-chev button:hover`、`.kimo-kb-tree-act:hover`、`.kimo-kb-tree-menu button:hover` / `.danger:hover`、`.kimo-kb-tree-row:hover .kimo-kb-tree-actions`。
- `:focus-within` 从 hover 选择器里拆出来独立生效，键盘用户仍能看到行内操作按钮。
- 未处理：`::-webkit-scrollbar-thumb:hover`（原生滚动条）与 `.milkdown a:hover`（编辑器样式，属 P1 之外，避免碰编辑器内嵌样式）。

### prefers-reduced-motion

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
    transition-delay: 0ms !important;   /* 新增：清掉残留 delay，避免"等半天才切" */
    scroll-behavior: auto !important;
  }
  /* 例外：进度类动画是信息而不是装饰，放慢而不是停掉 */
  .animate-spin, .animate-pulse { animation-duration: 2s !important; animation-iteration-count: infinite !important; }
}
```

统一为 `0.01ms`（原先 `0.001ms` 与 `animate-spin` 冲突且会被压缩到不可见），并新增 `transition-delay` 归零。

---

## 4. 验证

| 检查 | 结果 |
| :--- | :--- |
| `npm run lint` | **0 error / 53 warning**（与改动前一致） |
| `npm test` | **56 文件 / 876 用例全绿** |
| `npm run build` | 通过 |
| 字号字面量 | `text-[Npx]` **0 处** |
| 运行时字号集合（对话页 / 设置页，`getComputedStyle` 采样） | `{12, 13, 14, 24}`，**<12px = 0** |
| 产物体积 | `index.js` 891.42 kB / gzip **291.42**（P1 前 890.95 / 291.44，−0.02）；`index.css` 114.37 / **20.80**（+0.06，来自 `@theme static` 全量输出） |

---

## 5. 改动文件（16）

`src/index.css`（token 分层 + 对比度 + hover/reduced-motion）、`src/components/` 下 15 个文件：
`AIChat`、`AgentPanel`、`ArtifactDetail`、`ArtifactList`、`ChatPreferences`、`ConsentPage`、`KbPicker`、`LearningCard`、`LocalApiForm`、`LocalApiModal`、`PluginsPage`、`ReviewSession`、`StudyChatCard`、`ThinkingBlock`、`ui.tsx`（均为字号 token / 时长 token / 语义色文字档替换，无结构改动）。

## 6. 未完成项

| 项 | 原因 | 建议 |
| :--- | :--- | :--- |
| `rounded-t-[24px]`（2 处，`KbPicker`）未换 token | `KbPicker.test.tsx:85/144` 断言了该字面量，改 token 需同步测试 | 与知识库外壳改版（P1 后续）一起改并更新测试 |
| `.milkdown a:hover`、`::-webkit-scrollbar-thumb:hover` 未加 hover 守卫 | 前者属编辑器内嵌样式（与 BlockNote 同性质，约定不碰），后者是原生控件 | 保持现状 |
| 间距 token 尚未在组件里全面启用 | 全仓只剩 2 处任意间距（`mt-[3px]`），批量替换收益低、回归面大 | 新代码一律用 `gap-x-*` 或 `--space-*`；旧代码随触点逐步替换 |
| 浅色 `fg-faint` 在 sunken 上仅 4.52:1 | 已达标但余量小 | 若后续加深 sunken 需重算，或该场景改用 `fg-muted` |
| 字号 token 只有 5 档（12/13/15/19/23） | 14px（`text-sm`）仍走 Tailwind 默认，未纳入阶梯 | 如需完全收敛，可加 `--text-section` → 14 并替换 `text-sm`（涉及面大，单独立项） |
