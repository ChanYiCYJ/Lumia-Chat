# LAEE-20261216-2000 · Stage 3 · lumia-chat 四 PR 合并次序与冲突矩阵

> 性质：**只读研究**。未 push、未合并、未部署、未修改任何 PR 分支或 `main`、未切换工作区仓库分支。
> 全部实验在 `/tmp/laee2000/`（bare mirror + 临时 worktree）内完成，实验产物不进仓库、不进 `main`。
> 执行环境：Node v22.23.4 / npm 10.9.9 / git 2.47.3；`gh` 未登录（改用匿名 https fetch，仓库可匿名读）。

---

## 0. 事实核对（实际取证，非引用）

| 项 | 本文实测 | 备注 |
| --- | --- | --- |
| `main` | `208e232` | 与扫描结论一致 |
| PR #16 `fix/photo-image-search` | `3f7e15e`（1 commit，2 文件） | 一文件为 `worker.js`，一文件为新增测试 |
| PR #17 `chore/laee-doc-fact-alignment` | `926b5ae`（1 commit，12 文件） | 含 `worker.d.ts`、`docs/evolution/2026-12-16-laee-r1.md`、`.github/workflows/ci.yml` |
| PR #18 `fix/hide-thinking-chain` | `7cff6a6`（1 commit，5 文件） | 含 `AIChat.tsx`、`thinkingCache.ts` + 2 个新测试 |
| PR #19 `fix/live2d-ui-issues` | `8dca302`（**5 commits**，**23 文件 = 6 源码 + 17 截图**） | 见下方修正 |
| 无 PR 分支 `fix/live2d-ui-fixes` | `f93d094`（1 commit "feat: update workspace"，8 文件 +150/−26） | 与 #19 重叠 5 文件 |
| 各 PR 与 main 的 merge-base | 全部 = `208e232` | 无交叉变基，四者互为平行分支 |

**两处需要修正既有口述事实：**

1. **#19 的截图是 17 张（2.02 MiB），不是 11 张。** 23 文件 = 6 个源码/文档 + 17 张 PNG（`docs/ui-fixes/after/` 10 张、`before/` 7 张）。
2. **测试基线不是 55 文件 / 867 用例，而是 69 文件 / 1041 用例**（本节实测 `main`）。867/55 是更早的历史值；#17 本身就在把文档改成 69/1041（`README.md:185`、`docs/agent-architecture-audit.md` 等）。因此门禁数字应以 69/1041（main）为基线。

`main` 实测基线：`npm ci` 506 包；lint 233 文件 / 53 warnings / 0 errors；`tsc -b && vite build` 通过；test `Test Files 69 passed (69)` / `Tests 1041 passed (1041)`。

---

## 1. 文件集与两两交集矩阵

`git diff --name-status main...<head>` 的文件集（`A/M/D` 完整清单可从镜像复现）：

| PR | 文件数 | 主要落点 |
| --- | --- | --- |
| #16 | 2 | `worker.js`、`src/lib/__tests__/photoImageSearch.test.ts`(新增) |
| #17 | 12 | `worker.js`(仅注释)、`worker.d.ts`、`README.md`、`docs/*.md`×8、`docs/evolution/2026-12-16-laee-r1.md`(新增)、`.github/workflows/ci.yml`(注释) |
| #18 | 5 | `src/components/AIChat.tsx`、`ThinkingBlock.tsx`、`thinkingCache.ts`、`components/__tests__/ThinkingBlock.test.tsx`(新增)、`components/__tests__/thinkingCache.test.ts`(新增) |
| #19 | 23 | `AIChat.tsx`、`Live2DBackground.tsx`、`Live2DLoading.tsx`、`Live2DStage.tsx`、`src/lib/live2dCore.ts`、`live2dCoreImpl.ts` + 17 张 PNG |
| old-fix | 8 | `AIChat.tsx`、`Live2DBackground.tsx`、`Live2DLoading.tsx`、`Live2DStage.tsx`、`SettingsTab.tsx`、`ui.tsx`、`src/lib/live2d.ts`、`live2dCoreImpl.ts` |

交集（`comm -12`）：

| 组合 | 交集文件 | 数量 |
| --- | --- | --- |
| #16 × #17 | `worker.js` | 1 |
| #18 × #19 | `src/components/AIChat.tsx` | 1 |
| #16 × #18、#16 × #19、#17 × #18、#17 × #19 | — | 0 |
| old-fix × #19 | `AIChat.tsx`、`Live2DBackground.tsx`、`Live2DLoading.tsx`、`Live2DStage.tsx`、`live2dCoreImpl.ts` | 5 |
| old-fix × #18 | `AIChat.tsx` | 1 |

---

## 2. 冲突矩阵（文本冲突 vs 文件重叠但可自动合并）

判定方法（三重取证）：
1. `git merge-tree --write-tree <A> <B>` 两两判冲突（rc=1 即真冲突）；
2. 24 种合并排列全部用 `merge-tree --write-tree` + `commit-tree` 串成链（模拟连续 4 次合并）；
3. 在 `/tmp/laee2000/work` 用真实 `git merge --no-ff` 按推荐顺序连续合并 4 次，再 `git diff --check`。

### 2.1 四个已通过 PR 两两结果

| | #16 | #17 | #18 | #19 |
| --- | --- | --- | --- | --- |
| **#16** | — | 文件重叠 1（`worker.js`）<br>**无文本冲突** | 无交集 | 无交集 |
| **#17** | 同上 | — | 无交集 | 无交集 |
| **#18** | 无交集 | 无交集 | — | 文件重叠 1（`AIChat.tsx`）<br>**无文本冲突** |
| **#19** | 无交集 | 无交集 | 同上 | — |

**结论：四个 PR 之间真实文本冲突数 = 0。** 两处"文件重叠但可自动合并"的 hunk 位置：

| 文件 | 分支 A 的 hunk（新文件行） | 分支 B 的 hunk | 最近间距 | 语义关系 |
| --- | --- | --- | --- | --- |
| `worker.js` | #16：`@@ +288,115`（新增 wikimedia/duckduckgo 两个函数）、`@@ +700,22` / `+723,7` / `+732` / `-733,56` / `+735`（photo 分支重写） | #17：`@@ +874,4`（SPA 回退的 **注释** 改口径） | ≈139 行 | 完全不相关：#17 只改注释，#16 改 photo 分支实现 |
| `AIChat.tsx` | #18：`311`、`554-590`、`629-634`、`2137-2139`、`2745-2762`、`3581`、`4019`、`5362-5433`（思考链/ThinkingBlock 传参/immersive 列表渲染） | #19：`489-492`、`2942-2996`、`5222-5304`、`6370-6393`（CollapsibleBody 滚动、isNearBottom、沉浸消息区、设置页标题） | 最近 ≈177 行（#18@2759 vs #19@2942） | 互不覆盖；#18 改"思考块"，#19 改"滚动/高度/标题" |

补充证据：24 种合并排列 **全部 CLEAN**（每条链 4 次合并都无冲突），说明次序选择只取决于工程语义，不取决于 git。

### 2.2 与无 PR 分支 `fix/live2d-ui-fixes` 的关系（关键差异）

| 组合 | 结果 |
| --- | --- |
| old-fix × 四个 PR 的"四合一树" | **真冲突 4 个文件**：`AIChat.tsx`、`Live2DBackground.tsx`、`Live2DLoading.tsx`、`Live2DStage.tsx`（`merge-tree` rc=1，输出 stage 1/2/3 blob） |

即：**old-fix 与 #19 是"同一批 UI 问题的两套实现"**，不是"新旧版本"，一旦 #19 落地，old-fix 无法直接合并（4 文件真冲突），只能重做。

---

## 3. 推荐合并顺序

**#17 → #16 → #18 → #19**（四者均以 `main = 208e232` 为基，顺序互换对 git 无影响；下序为工程风险最优）

| 序 | PR | 理由 |
| --- | --- | --- |
| 1 | **#17** `926b5ae` | 只改文档/注释/`worker.d.ts`（`worker.js` 8 行全是注释，`ci.yml` 1 行注释）。先落 = 先把"事实基线"（69/1041、Vite engines、SPA 缓存头口径、`PIXIV_CLIENT_ID/SECRET` 类型声明）对齐，后续 worker 类改动才有可信参照；且它是**唯一会动 `worker.d.ts`** 的分支，先落可避免与 #16 的 `worker.js` 改动在评审时互相干扰（#16 的测试 `import worker from "../../../worker.js"` 正是靠 `worker.d.ts` 拿类型）。风险最低，先落可为后续 PR 的 CI 提供干净基线。 |
| 2 | **#16** `3f7e15e` | 与 #17 同改 `worker.js` 但 hunk 相距 ≈139 行、无冲突；放在 #17 之后，是为了让"注释口径已对齐的 worker.js"作为底稿，避免 #17 的注释在 #16 的大段重写后位置漂移后再改一次。这是四个里唯一改**线上边缘层运行逻辑**的 PR，单独落一个 commit 便于回滚与线上验证。 |
| 3 | **#18** `7cff6a6` | 与 #19 唯一重叠是 `AIChat.tsx`，且 hunk 相距 ≈177 行；把"小、纯逻辑、带 2 个新测试"的 #18 放在体积最大的 #19 之前，可在 #19 引入 23 文件/截图之前先取得一次干净的全绿基线（失败可快速二分）。同时 #18 改了 `thinkingCache` 的导出名（`loadThinking`→`loadThinkingMs`），全仓无其他分支消费该模块，先落不会造成他分支失效。 |
| 4 | **#19** `8dca302` | 最大（5 commit / 23 文件），含 17 张 2.02 MiB 截图。最后落 = 移动端沉浸态与 Live2D 核心改动在"最终树"上做人工点验；也让前 3 个 PR 不受其视觉层改动干扰。<br>**建议把 #19 的第 5 个 commit（`8dca302`，纯截图）拆出/暂缓**：17 张 PNG 会永久进历史（+2.02 MiB），且仓库内**没有任何 md 引用** `docs/ui-fixes/`（grep 全仓无引用），`dist` 也不包含（实测 `dist` 4.2 MB、无 `ui-fixes` 产物），对构建零影响，仅是历史体积成本。若保留，建议后续补一个索引页或 `docs/ui-fixes/README.md` 让截图有归属。 |

**不推荐**的顺序：#16 先于 #17 —— 无技术冲突，但会让 #17 的 `worker.js` 注释 hunk 行号下移（约 +115 行），评审时噪音更大，且 `worker.d.ts` 的事实对齐晚于消费它的测试落地，语义上不划算。

---

## 4. `fix/live2d-ui-fixes`（f93d094）覆盖核对结论

**结论：未被 #19 完全覆盖，且不可直接合并（4 文件真冲突）。不要删除前先补入下列 3 类改动。**

| old-fix 文件 | 改动内容 | #19 中是否有对应 | 判定 |
| --- | --- | --- | --- |
| `src/lib/live2d.ts` (+48) | 新增 `LIVE2D_POSTER_CACHE_KEY`、`readPosterMap/loadCachedPoster/saveCachedPoster`（LRU 24 条）——"上次用过的角色贴图 URL"缓存 | **#19 完全没碰这个文件** | **未覆盖 · 需补入**（若产品仍要"首开先出立绘") |
| `src/lib/live2dCoreImpl.ts` (+8/−1) | `startLoad` 拿到 `posterUrl` 时 `saveCachedPoster(clean, posterUrl)` | 无（#19 只改 `loadModel` 幂等、`fadeOutOldModel` 时机、首帧 `alpha`） | **未覆盖 · 需补入**（随上条） |
| `src/components/Live2DLoading.tsx` | 新增 `poster` prop：立绘铺满、文案下沉/上移 | 无（#19 改为 `bg-bg/95` 并新增 `Live2DSwitching` 轻提示组件） | **未覆盖 + 真冲突** → 需按 #19 版本重做 |
| `src/components/Live2DBackground.tsx` | 计算 `loadingPoster` 并传给 `Live2DLoading` | 无（#19 改为 `hasFrame` + 首次整块 / 切换轻提示、错误态底部胶囊） | **未覆盖 + 真冲突** |
| `src/components/Live2DStage.tsx` | loading 条件放宽为 `status !== "ready" && status !== "error"` + `poster` | **部分等价**：#19 用 `hasRenderedModel()` 区分"首次加载/切换角色"，覆盖了"切换时别用整块遮罩"这一意图；`poster` 部分仍未覆盖 | **部分等价 + 真冲突** |
| `src/components/AIChat.tsx` | ① `live2dImmersive` 追加 `&& mainView === "chat"`<br>② 展开上限 `min(34dvh,480px)`<br>③ 消息区 `max-h-[42dvh]` + **内层再滚动**<br>④ 设置页标题列对齐 | ②③ 被 #19 的相反设计**替代**（#19 取消内层滚动、统一交外层、`36dvh/32dvh`）；④ #19 用"内层 `mx-auto max-w-3xl` 包裹"实现，**效果等价**；① **#19 未覆盖**（#19 只给 `agentHint` 加了 `mainView === "chat"`，`live2dImmersive` 定义仍是 `l2dEnabled && !agentOpen && isMobile`） | ①**未覆盖 · 需补入**；②③ 以 #19 为准（丢弃）；④ 等价（丢弃） |
| `src/components/ui.tsx` | `Switch` 有 `sub` 时 `items-start` + 开关 `mt-0.5` + 内容 `flex-1`（多行说明不再把开关挤到段落中间） | #19 未碰 | **未覆盖 · 需补入**（设置页实测问题） |
| `src/components/SettingsTab.tsx` | 1 行文案："不改现有存储"→"不改变现有存储" | #19 未碰 | 未覆盖，纯文案，**可丢弃** |

**残留问题（已用代码路径核实）**：`AIChat.tsx` 的 `chatBody`（`const chatBody = (...)`，含 `{live2dImmersive && <Live2DBackground/>}`）在 `layout` 里被 `<div>{chatBody}{mainView !== "chat" && <全屏子页/>}</div>` 复用，即手机沉浸态下打开"知识库/设置/学习库"时，Live2D 背景仍在子页下方持续挂载并渲染（#19 只修了引导气泡溢出）。**#19 合入后这条仍是已知缺陷**，建议从 old-fix 抽出来单独做一个小 PR（`mainView === "chat"` 一行），不要整分支合并。

**old-fix 处置建议（不执行）**：分支**不能直接合**（4 文件真冲突）也**不能直接删**（立绘缓存 + Switch 对齐 + 沉浸态子页门禁 3 类未覆盖改动会丢）。建议拆成 2 个小 PR：① `feat(live2d): 立绘 URL 缓存（首开先出图）`；② `fix(ui): 设置页 Switch 对齐 + 沉浸态仅在对话页挂载 Live2D`；AIChat 的高度/滚动方案以 #19 为准。

---

## 5. 合并门禁清单

### 5.1 公共门禁（每个 PR 合并前都要跑，且都要在**其自身 head** 上跑）

| # | 命令 | 预期证据 | 失败处理 |
| --- | --- | --- | --- |
| G1 | `npm ci`（Node ≥22.12；CI 用 24，本地实测 22.23.4） | `added 506 packages`，无 lockfile 变更（四个 PR 均未改 `package.json`/`package-lock.json`） | 锁文件漂移 → 停，确认是否有人手改 lock；不要用 `npm install` 打补丁 |
| G2 | `npm run lint`（oxlint） | `Found 53 warnings and 0 errors.`（main 233 文件） | 出现 **error** 必挡；warning 增加要说明来源（基线 53，不许"顺手"清理无关 warning） |
| G3 | `npm run build`（`tsc -b && vite build`） | 构建成功；`dist` ≈4.2 MB；`chunks > 500kB` 警告为既有，非失败 | `tsc` 报错优先查 `worker.d.ts` 与 TS6 严格项；不许 `// @ts-ignore` 糊 |
| G4 | `npm test`（`vitest run`，`--no-experimental-webstorage`） | 见下表**精确数字** | 按用例定位；**禁止**放宽断言 / `skip` / 删测试 |
| G5 | `git diff --check <base>...<head>` | 无空白错误、无冲突标记 | 有 → 打回分支 |
| G6 | 合并后 `main` 上再跑一遍 G2–G4（push 触发 `ci.yml`） | `ci.yml` 的 check job 绿（`npm ci/lint/build/test`，node 24） | 红 → 立即 revert 该合并提交，不要在其上叠修 |

实测测试数字（本次全部实际跑过）：

| 目标 | 文件数 / 用例数 |
| --- | --- |
| `main` 208e232（基线） | **69 / 1041** |
| #16 | **70 / 1049** |
| #17 | **69 / 1041** |
| #18 | **71 / 1050** |
| #19 | **69 / 1041** |
| 四合一（推荐顺序合并后） | **72 / 1058**（69+3 文件、1041+8+9 用例，严格可加） |

### 5.2 各 PR 追加门禁

| PR | 追加命令 | 预期证据 |
| --- | --- | --- |
| #16 | `npm run dev:worker`（8787）后 `curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8787/api/image/search?q=cat&type=photo&limit=2'` + `curl -s ... \| head -c 400` | 两源都失败时 **HTTP 503** 且 body 含 `sources`/`failures`/`error.code=photo_sources_unavailable`；至少一源可用时 200 且 `items` 有值。**本次已在四合一树上实跑：`/api/image/search -> 503`，body 为 `{"items":[],"sources":{"wikimedia":"failed","duckduckgo":"failed"},"failures":{...},"error":{"code":"photo_sources_unavailable",...}}`** |
| #16 | `curl` 动漫分支回归 `/api/image/search?q=初音&type=anime&limit=2` | 仍走 safebooru/pixiv 分支，不因本次重构退化（注意：见 §6 的 UI 侧残留） |
| #17 | 读 diff 人工核对"文档新写的数字/口径" | 抽查已实测：① `/` 的 `Cache-Control: public, max-age=0, must-revalidate` + `ETag`（本地 worker 实跑确认，与 #17 新注释一致）；② `node_modules/vite/package.json` 的 `engines = ^20.19.0 \|\| >=22.12.0`（与 `ci.yml` 新注释一致）；③ 69/1041 与实际一致。<br>**遗留**：`docs/kb-refactor-assessment.md` 附录 B"本次实测输出摘要"仍是 `Test Files 55 / Tests 867`、`lint 185 files`（历史快照，未标"历史"），建议 #17 顺手加一句"历史快照"再合。 |
| #18 | 人工：一段真实对话 + 触发"思考"的模型 | 思考中只出现"正在思考…"状态行；正文到达后状态行让位；结束后显示"已思考 N 秒"；**DOM/localStorage 中不再出现思考原文**；老会话（`kimo_*thinking*` 旧缓存）不崩 |
| #19 | 人工点验 4 个 issue 的 before/after（`docs/ui-fixes/` 17 张图） + 移动端真机 | 切换角色不丢请求、切换不遮画面、首帧不空白；沉浸消息区可滚动/不跳动；设置页标题与卡片同列；引导气泡不溢出到子页（见 §6 残留） |
| #19 | 体积审计 | 截图 17 张 / 2.02 MiB 是否入库、是否拆 commit / 是否 `git gc` 前先进 `docs/` —— 需产品决策 |

### 5.3 需要用户批准的动作（我不会执行）

- 合并到 **`main`（受保护分支）**：#16/#17/#18/#19 的 merge / squash / rebase 策略需你拍板；
- 是否允许 **2.02 MiB 截图** 永久进入 `main` 历史（建议只留 after 关键 4–6 张或拆到 PR 描述）；
- 是否现在就把 old-fix 拆成 2 个小 PR（会新增分支与评审面）；
- 合并涉及的 push / 部署（`npm run deploy:cf`）——**同一动作链条里的 push 与 deploy 都不做**。

---

## 6. 合并后回归风险面

| 模块 | 变化 | 可能行为改变 | 人工点验关键路径 |
| --- | --- | --- | --- |
| **边缘层 `/api/image/search`（#16）** | 新增 `wikimediaSearch`/`duckduckgoSearch`；响应新增 `sources`/`failures`；两源全失败改为 **503 + `photo_sources_unavailable`**；Wikimedia UA 改为描述性 UA、加 150ms 退避重试一次；`fetch` → `fetchT(…,8000)` | ① 契约变化：老前端若判 `res.ok` 会在 503 时整段失败；② **前端目前仍看不到错误原因**：`src/lib/imageApi.ts` 的 `fetchImageJson` 对非 2xx 直接 `return null` → `searchViaProxy` 返回 `[]` → 回退 `searchWikimediaDirect`（浏览器直连，会撞同样的限流）→ 用户仍看到"没有搜到图片"。即"暴露上游失败"只在 worker API 层生效，**未贯通到 UI**（残留，建议后续把 `failures` 透出到工具错误文案）；③ 超时从无超时变 8s×2 次，最坏 16s+ 后 503（受 worker CPU/时长限制影响，需观察线上 5xx 率） | Agent 里 `image_search`（photo / product）；上游限流时（可用本地：`dev:worker` + curl）；anime 分支不受影响需回归一次 |
| **文档/声明（#17）** | 纯 md + 注释 + `worker.d.ts` 两个可选字段 | 无运行时变化；`worker.d.ts` 增加 `PIXIV_CLIENT_ID/SECRET`（`worker.js` 早已读取这两个 env，属补齐声明，非新行为） | 仅需 review 文案；抽查数字/口径（见 5.2） |
| **思考链（#18）** | `thinkingCache` 由"原文 + 耗时"改为"仅耗时"；`ThinkingBlock` 去掉 `text`；`AIChat` 用 `liveThinking: boolean` | ① 老数据（已存思考原文的 localStorage）不再显示——**这是目的（OOC 原文不进 DOM/存储）**，但用户可能觉得"历史思考记录消失"；② `upsertAssistant` 首帧即关闭思考状态行，若模型"边想边说"会导致状态行提前消失；③ 展开交互从"可读原文"变为"只有一行耗时" | 对话：思考→正文→结束；失败重试；切换会话；刷新后历史消息；移动端沉浸态下的思考行 |
| **Live2D 核心（#19）** | `loadModel` 幂等放宽（同模型 loading/ready 早退，不同模型放行）；`fadeOutOldModel()` 从"下载前"移到"新模型就绪后"；首帧 `alpha=1`（有旧模型才淡入）；新增 `hasRenderedModel()` 导出 | ① 切换角色期间旧模型保持可见 → 好处是不空白，风险是**旧模型停留更久**（网络慢时"点了没反应"的感知变强，但有 `Live2DSwitching` 提示）；② 并发点选多个角色时以最后一次请求为准（`modelLoadId` 丢中间态 + 回收贴图），需确认无显存泄漏；③ 首次加载不淡入 → 可能出现"直接出现"而非渐变（有意为之） | 设置页 / 对话页切换角色、连续快速点选、断网/慢网、WebGL 上下文丢失后的恢复、`auto` 随机角色、静态立绘兜底 |
| **聊天滚动/布局（#19）** | `CollapsibleBody` 展开不再内滚（`overflow-visible` + 只保留折叠 maxHeight）；沉浸消息区 `36dvh/32dvh` + 外层滚动，`isNearBottom` 阈值沉浸态 16px；新增 `ResizeObserver` 跟底；设置页标题列对齐；`agentHint` 加 `mainView === "chat"` | ① 非沉浸态长文展开后由外层单容器滚动，若外层不是滚动容器会"展开后看不全"（需实测桌面长回复 + 代码块）；② 沉浸态阈值 16px 更敏感，轻微上滑即停止跟随（预期）；③ `ResizeObserver` 只在沉浸挂载，卸载需断开（已 `disconnect`） | 桌面：展开/折叠超长回复、代码块横向滚动、搜索卡片；手机：沉浸态上滑阅读、键盘弹起、横屏、320px 窄屏、切换会话后是否仍跟底 |
| **设置页（#19 + old-fix 未覆盖项）** | #19 只改标题对齐；`Switch` 多行说明的开关对齐**仍未修**（old-fix 独有） | 移动端"统一知识视图"开关仍可能视觉偏移 | 设置页移动端 375/320，逐项开关 |
| **沉浸态子页（残留）** | #19 未改 `live2dImmersive` 定义 | 手机沉浸下打开 知识库/设置/学习库，Live2D 仍在子页下方挂载并跑一整个 WebGL 循环（白耗 + 边缘可能透出） | 手机：对话页 → 打开设置/知识库 → 观察是否仍渲染角色、返回后是否正常 |

---

## 7. 实际执行的命令与关键输出（全部只读，除 `/tmp` 内实验分支）

```bash
# 1) 取证：匿名可读仓库，无需凭据
git ls-remote https://github.com/ChanYiCYJ/lumia-chat.git        # 五个 head 与 main 全部匹配
git init --bare /tmp/laee2000/mirror
git fetch origin main fix/photo-image-search chore/laee-doc-fact-alignment \
                 fix/hide-thinking-chain fix/live2d-ui-issues fix/live2d-ui-fixes

# 2) 文件集 + 交集
git diff --name-status main...<head>      # 2 / 12 / 5 / 23 / 8 文件
comm -12 <setA> <setB>                    # 交集：#16×#17=worker.js；#18×#19=AIChat.tsx；其余 0

# 3) 冲突判定
git merge-tree --write-tree <A> <B>       # 6 组两两：全部 rc=0（无真冲突）
# 24 种排列链：merge-tree --write-tree + commit-tree 连续 4 次合并 → 24/24 CLEAN
git merge-tree --write-tree <四合一树> origin/fix/live2d-ui-fixes
#   → rc=1，冲突文件：AIChat.tsx / Live2DBackground.tsx / Live2DLoading.tsx / Live2DStage.tsx

# 4) 真实顺序合并（临时 worktree /tmp/laee2000/work，仅本地分支）
git clone --branch main /tmp/laee2000/mirror work && git checkout -b gate/merge-test main
git merge --no-ff --no-commit origin/fix/photo-image-search      → ea27c78
git merge --no-ff --no-commit origin/chore/laee-doc-fact-alignment → 44264ee
git merge --no-ff --no-commit origin/fix/hide-thinking-chain     → 44088df
git merge --no-ff --no-commit origin/fix/live2d-ui-issues        → d43501c
git diff --check main...HEAD                                     # exit 0，无冲突标记/空白错误
git diff --stat main...HEAD                                      # 40 files changed, 1171 insertions(+), 472 deletions(-)

# 5) 门禁（main 与四个 head 各自、以及四合一树都实跑）
npm ci                      # added 506 packages
npm run lint                # Found 53 warnings and 0 errors.（main 233 文件 / 四合一 236 文件）
npm run build               # tsc -b && vite build 成功，dist 4.2M
npm test                    # main 69/1041；#16 70/1049；#17 69/1041；#18 71/1050；#19 69/1041；四合一 72/1058

# 6) 边缘层冒烟（四合一树 + 本地 wrangler，仅 127.0.0.1）
npx wrangler dev --port 8787 --ip 127.0.0.1
curl -sI http://127.0.0.1:8787/            # 200, Cache-Control: public, max-age=0, must-revalidate, ETag
curl .../some/spa/route                    # 200 text/html（SPA 回退生效）
curl .../api/image/search?q=cat&limit=2    # 503 photo_sources_unavailable（上游被沙箱代理中断，正好覆盖降级分支）

# 7) 事实核对
node -e "console.log(require('vite/package.json').engines)"   # ^20.19.0 || >=22.12.0
git ls-tree -r -l fix/live2d-ui-issues -- docs/ui-fixes | ...  # 17 个 PNG，合计 2,113,794 B (2.02 MiB)
```

**未执行 / 未验证（不得当成已通过）：**

- 未 push、未 merge、未建任何远端分支、未 `wrangler deploy`、未改工作区仓库当前分支（仍在 `trae/agent-e8642eb326e944c1`）。
- 未连线上 Cloudflare（`/api` 真实后端 `API_BACKEND` 未配、`DEEPSEEK_API_KEY`/`PIXIV_REFRESH_TOKEN` 缺失），因此"线上 503 率""缓解上游限流效果"**未验证**。
- `main` 的分支保护规则与 required checks 无法读取（`gh` 未登录、api.github.com 受限），"受保护分支需批准"按团队规范推定。
- 未做真实浏览器/真机点验（Live2D 渲染、移动端滚动、设置页视觉），§6 的人工点验清单**尚待执行**。
- 未验证 old-fix 拆分后的两个小 PR 能否干净落地（仅论证了整分支不可直接合）。

---

## 8. 一页结论

1. **四个 PR 之间零真冲突**，24 种合并排列全部 CLEAN；两处文件重叠（`worker.js`、`AIChat.tsx`）均为"不同区域、可自动合并"。
2. **推荐顺序 #17 → #16 → #18 → #19**；#19 的 17 张截图（2.02 MiB、无 md 引用、不影响 `dist`）建议拆出或裁剪后再合。
3. 四合一树已实测：lint 0 error / build 通过 / **72 文件 1058 用例全绿**（严格等于 69+3 文件、1041+8+9 用例）；本地 worker 冒烟通过（`/` 200 命中 Asset 缓存头、SPA 回退 200、`/api/image/search` 降级 503 契约正确）。
4. **`fix/live2d-ui-fixes` 不可当作"已被 #19 覆盖"**：立绘 URL 缓存（`live2d.ts` + `live2dCoreImpl`）、`Switch` 多行说明对齐、`live2dImmersive` 子页门禁 3 类改动 #19 都没有；且整分支与 #19 有 4 文件真冲突。**不要删，先抽 2 个小 PR 补入。**
5. 合并本身是需要你批准的受保护分支动作；本报告全程只读，未触碰远端。
