# Lumia Chat 桌面 Agent 改造实施文档

> 文档用途：**可直接交给编码 Agent 执行的施工规范**。  
> 读者：负责实现的 AI Agent 或工程师。  
> 基线代码：`lumia-chat`（React 19 + Vite 8 + TypeScript 6 + `@earendil-works/pi-agent-core@1.5.2`）。  
> 资料核对日期：2026-12-14。外部依赖版本变化快，实施时以 `npm view` 与官方文档为准。

---

## 0. 给执行 Agent 的硬性约束

开始写代码前必须先读完本节。以下规则优先级高于文档中的任何示例细节。

1. **不重写现有 Web 应用。** 现有页面、路由、Live2D、知识库、产物、待办、学习、Anki、Notion、MCP(HTTP) 必须继续在浏览器中正常工作。
2. **不新增 Agent 框架。** 继续使用 `pi-agent-core`；不要引入 LangChain、AutoGen、CrewAI 或第二套 Agent 循环。
3. **不引入 Rust。** 第一版使用 Electron；Tauri 不在本次范围内。
4. **不把 Node 能力暴露给 renderer。** 禁止设置 `nodeIntegration: true`，禁止关闭 `contextIsolation`，禁止关闭 `sandbox`，禁止暴露 `require`、`process`、通用 `exec`。
5. **所有本地能力以主进程为权威。** renderer 传来的 `permission`、`cwd`、`path`、`command` 都必须重新校验；renderer 的确认弹窗只是交互，不是安全边界。
6. **每个任务结束后必须通过：** `npm run lint`、`npm run build`、`npm test`。桌面构建另跑 `npm run build:desktop`。
7. **不得改动与本任务无关的文案、样式、组件结构。**
8. **不得把密钥写入日志、审计文件、工具结果或错误消息。**
9. **遇到与本文件冲突的现状代码，以「保持 Web 行为不变」为最高优先级，并在 PR/变更说明中记录偏差。**
10. **一次只完成一个阶段（见 §14）。** 不要跨阶段提前实现未要求的 UI 或功能。

---

## 1. 目标与非目标

### 1.1 目标

在 macOS 与 Windows 上提供可安装的桌面应用，使 Agent 能：

- 打开并绑定一个本地工作区目录；
- 读取、搜索、创建、修改工作区内的文件；
- 执行一次性命令（构建、测试、Git、脚本），并返回结构化结果；
- 提供人类可手动操作的交互式终端（PTY）；
- 在桌面端直接连接 **stdio 型 MCP 服务**，不再要求用户先运行 `supergateway`；
- 对写文件与执行命令进行审批、审计与撤销；
- 与现有 Web 版共享同一套 Agent 逻辑、插件与 UI。

### 1.2 非目标（本次不做）

- Tauri 版本；
- 多 Agent 协作、子 Agent、计划模式；
- 云端同步、团队协作、插件市场；
- 自动更新通道（先手动安装，签名与升级放到最后阶段）；
- 远程工作区 / SSH 开发；
- 容器沙箱执行（只预留接口，不实现）；
- 移动端；
- 对现有 Web 版做视觉改版。

---

## 2. 现状基线（实现前必须确认的事实）

### 2.1 已具备的能力

| 能力 | 位置 | 说明 |
| --- | --- | --- |
| Agent 循环 | `src/lib/agent/piRunner.ts` | 组装 `Agent`、事件订阅、轮次/工具预算、收尾、中断、usage 统计 |
| 模型适配 | `src/lib/agent/piLlm.ts` | OpenAI 兼容 `/chat/completions` → pi `StreamFn`，支持原生 tool calling |
| 工具装配 | `src/lib/agent/plugins/index.ts` | 自动发现 `*Plugin.ts`，聚合成工具、提示词、守卫、UI 元数据 |
| 插件协议 | `src/lib/agent/plugins/types.ts` | `AgentPlugin` / `ToolContext` / `ToolUi` |
| 工具结果约定 | `src/lib/agent/plugins/shared.ts` | `ok(text, details)` 与 `fail(message)` |
| 浏览器 MCP | `src/lib/mcp/client.ts` | Streamable HTTP 与旧 SSE，含超时与友好错误 |
| MCP 配置 | `src/lib/mcp/types.ts` | `McpTransport = "http" | "sse"`，`McpServerConfig` |
| MCP 插件 | `src/lib/agent/plugins/mcpPlugin.ts` | 动态生成 `mcp_<server>_<tool>` 工具 |
| 会话入口 | `src/components/AIChat.tsx` | 调用 `runAgentTurn(...)`，注入 `toolContext` |
| 本地代理 | `worker.js` | Cloudflare Worker：Notion / DeepSeek / 图片 / Live2D / 后端反代 |

### 2.2 已确认的缺口

1. `ToolContext` 里虽然有 `permission?: "read" | "write" | "auto"`，但 `AIChat.tsx` 调用处**没有传**；`piRunner` 只用硬编码 `WRITE_TOOLS` 做只读拦截。
2. `ToolContext` 没有 `runId`、`signal`，本地工具无法取消长命令。
3. 浏览器端 MCP 只有 HTTP/SSE，stdio 必须靠外部桥接。
4. 项目没有任何 Electron / 原生构建配置；`package.json` 无桌面依赖。
5. 现有前端大量使用相对路径 `/api/...`，桌面端必须解决同源与 CORS 问题（见 §5.4）。
6. 前端大量使用 `localStorage` 存储配置与密钥（`base64` 混淆，不是加密）。

---

## 3. 总体架构

### 3.1 进程与信任边界

```mermaid
flowchart TB
  subgraph Main["Electron 主进程（权威）"]
    LocalServer["LocalServer<br/>静态资源 + /api 反代"]
    Policy["PolicyEngine<br/>权限 / 路径 / 审批"]
    ToolHost["ToolHost<br/>Pi 本地工具"]
    Proc["ProcessManager<br/>spawn / 超时 / 进程树"]
    Pty["PtyManager<br/>node-pty"]
    McpStdio["McpStdioManager"]
    Audit["AuditStore<br/>userData/audit.jsonl"]
    Secrets["safeStorage"]
    LocalServer --> Policy
    Policy --> ToolHost
    Policy --> Proc
    Policy --> Pty
    Policy --> McpStdio
    Policy --> Audit
    Policy --> Secrets
  end

  subgraph Renderer["Renderer（现有 React 应用，沙箱）"]
    UI["AIChat / AgentPanel / 新增 TerminalPanel"]
    Runner["piRunner"]
    LocalPlugin["localPlugin"]
    Bridge["window.lumiaDesktop"]
    UI --> Runner --> LocalPlugin --> Bridge
  end

  Bridge -->|"IPC invoke / event"| Policy
  LocalServer -->|"http://127.0.0.1:port"| Renderer
  ToolHost --> Workspace["用户授权的工作区"]
  Proc --> Shell["zsh / bash / PowerShell"]
  Pty --> Shell
  McpStdio --> McpChild["stdio MCP 子进程"]
```

### 3.2 关键决策（必须按此实现）

| 编号 | 决策 | 理由 |
| --- | --- | --- |
| D1 | Agent 循环继续运行在 **renderer**，工具执行在 **main** | 改动最小；现有 `piRunner`、插件、UI 全部复用 |
| D2 | 主进程启动 **loopback HTTP 服务**，同时托管 `dist` 静态资源与 `/api` 反代；窗口加载 `http://127.0.0.1:<port>` | 现有代码全部使用相对路径，无需改上百处 fetch；同源无 CORS；可复用 `worker.js` |
| D3 | 本地工具通过 **IPC 桥**调用主进程，主进程重新做权限判断 | renderer 不可信，安全边界必须在 main |
| D4 | **一次性命令**用 `spawn`，**交互终端**用 `node-pty`，两条通道分离 | 命令需要退出码/超时/结构化结果；PTY 用于人类交互 |
| D5 | 交互 PTY **不是 Agent 工具**（默认不暴露给模型） | 防止模型接管人类终端；后续如需再单独立项 |
| D6 | stdio MCP 只在桌面端启用，HTTP/SSE 继续走现有浏览器客户端 | 保留 Web 能力，避免重写 `mcp/client.ts` |
| D7 | 密钥在桌面端通过 `safeStorage` 加密，Web 保留原逻辑 | 不破坏 Web，桌面提升安全性 |
| D8 | 构建方式：renderer 继续用 Vite；main/preload 用独立 esbuild 脚本 | 不改造现有前端构建链 |

### 3.3 为什么不用 `file://` 直接加载

`file://` 下：

- 相对 `/api/...` 请求无 host，全部失效；
- `localStorage` 的 origin 在 `file://` 下行为不一致；
- 资源路径、fetch、CORS 都需要额外适配。

因此采用 D2 的 loopback 方案。**加载 URL 必须是 `http://127.0.0.1:<随机端口>`，不得使用 `file://`。**

---

## 4. 目录与文件清单

### 4.1 新增文件

```text
electron/
  main.ts                 # 应用入口：窗口、生命周期、服务启动
  preload.ts              # contextBridge，仅暴露窄接口
  ipc.ts                  # channel 常量、handle 注册、sender 校验
  local-server.ts         # loopback HTTP：静态资源 + /api 反代（复用 worker.js）
  policy.ts               # PolicyEngine：权限决策（纯函数优先）
  workspace.ts            # 工作区、路径规范化、越界检查
  tool-host.ts            # 基于 Pi Coding Agent 的本地工具执行
  process-manager.ts      # spawn、超时、输出截断、进程树终止
  pty-manager.ts          # node-pty 生命周期
  mcp-stdio.ts            # 本地 MCP 子进程管理
  audit.ts                # 审计写入与脱敏
  secrets.ts              # safeStorage 封装
  types.ts                # 主进程共享类型
scripts/
  build-electron.mjs      # esbuild 打包 main/preload
src/lib/desktop/
  bridge.ts               # 能力检测 + 类型化调用封装
  types.ts                # 与主进程共享的 IPC 类型（唯一事实来源）
src/lib/agent/plugins/
  localPlugin.ts          # 桌面本地工具插件（fs / shell）
src/components/
  TerminalPanel.tsx       # xterm.js 终端
  WorkspaceBar.tsx        # 当前工作区、权限、终端入口
  ApprovalDialog.tsx      # 审批弹窗
src/types/
  desktop.d.ts            # window.lumiaDesktop 类型声明
src/lib/__tests__/
  desktopPolicy.test.ts   # 路径与权限矩阵单测
  localPlugin.test.ts     # 使用 mock bridge 的工具层测试
tests/e2e/
  desktop.spec.ts         # Playwright Electron 冒烟（阶段 5）
electron-builder.yml      # 打包配置
```

### 4.2 修改文件

| 文件 | 修改内容 |
| --- | --- |
| `package.json` | 增加依赖、`main` 字段、`build:desktop`、`dev:desktop`、`dist:*` 脚本；`engines` 保持 |
| `vite.config.ts` | 增加 `mode === "desktop"` 时的 `base: "./"` 与 `build.outDir`（可选，仅供静态服务） |
| `src/lib/agent/plugins/types.ts` | `ToolContext` 增加 `runId?`、`signal?`、`workspaceRoot?`、`desktop?`；`AgentPlugin` 增加 `writes?` |
| `src/lib/agent/piRunner.ts` | 传入 `runId`/`signal`；只读拦截改为 `WRITE_TOOLS ∪ plugin.writes()` |
| `src/components/AIChat.tsx` | 传 `permission`、`runId`、`signal`；挂载审批回调与桌面工作区状态 |
| `src/components/AgentPanel.tsx` | 新增 `terminal` 页签（仅桌面端显示） |
| `src/components/SettingsTab.tsx` | 新增「桌面 / 工作区 / 终端 / 审计」入口 |
| `src/lib/mcp/types.ts` | `McpTransport` 增加 `"stdio"`；配置增加 `command`、`args`、`cwd`、`env` |
| `src/lib/mcp/store.ts` | 读取旧配置时的字段迁移（不破坏旧数据） |
| `src/lib/agent/plugins/mcpPlugin.ts` | stdio 服务改走 `bridge.mcp`；命名与错误提示调整 |
| `src/components/McpSettings.tsx` | 增加 stdio 表单与桌面能力提示 |

### 4.3 不得修改

- `src/lib/agent/piLlm.ts` 的流式与工具协议逻辑（除必要类型外）。
- `src/lib/contextMode.ts` 的裁剪语义。
- `src/lib/live2d*`、`src/lib/artifacts.ts`、`src/lib/kb*`、`src/lib/study*` 等业务存储。
- `worker.js` 的现有路由行为（可以新增导出，但不能改变已有响应）。

---

## 5. 依赖与构建

### 5.1 依赖清单

| 包 | 位置 | 用途 |
| --- | --- | --- |
| `electron` | devDependencies | 桌面运行时 |
| `electron-builder` | devDependencies | 打包 macOS / Windows |
| `esbuild` | devDependencies | 打包 main/preload |
| `@earendil-works/pi-coding-agent` | dependencies | 本地文件与命令工具实现 |
| `node-pty` | dependencies | PTY |
| `@xterm/xterm`、`@xterm/addon-fit` | dependencies | 终端 UI |
| `@modelcontextprotocol/client` | dependencies | stdio MCP |
| `playwright` | devDependencies（阶段 5） | Electron E2E |

**版本策略：**

1. `@earendil-works/pi-coding-agent` 必须与 `pi-agent-core@1.5.2` 兼容。安装前执行 `npm view @earendil-works/pi-coding-agent versions --json`，选择一个同时依赖 `pi-agent-core@1.5.2` 或至少 `^1.5.0` 的版本，并写死精确版本（不带 `^`）。
2. 安装后必须检查 `node_modules/@earendil-works/pi-coding-agent/package.json` 的 `peerDependencies` / `dependencies`，把结果记录到变更说明。
3. 若找不到兼容版本：**不要强行安装**，改为在 `electron/tool-host.ts` 内用 Node `fs` + `child_process` 实现最小工具集（read/ls/find/grep/write/edit/bash/powershell），并在文档中标注偏差。

### 5.2 package.json 目标形态（示意，不要求逐字一致）

```json
{
  "main": "dist-electron/main.js",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "build:renderer:desktop": "vite build --mode desktop",
    "build:electron": "node scripts/build-electron.mjs",
    "build:desktop": "npm run build:renderer:desktop && npm run build:electron",
    "dev:desktop": "npm run build:electron && electron .",
    "dist:mac": "npm run build:desktop && electron-builder --mac",
    "dist:win": "npm run build:desktop && electron-builder --win"
  }
}
```

`dev:desktop` 第一版允许「先构建再启动」，不要求 HMR。热更新放到后续优化，不要阻塞主任务。

### 5.3 main / preload 构建要求

`scripts/build-electron.mjs`：

- `entryPoints`: `electron/main.ts`、`electron/preload.ts`
- `platform: "node"`、`format: "cjs"`（preload 在沙箱下必须为 CJS）
- `external`: `electron`、`node-pty`、`@earendil-works/pi-coding-agent`（原生或含动态 require 的包不能打进 bundle）
- 输出：`dist-electron/main.js`、`dist-electron/preload.js`
- `sourcemap: true`

`BrowserWindow` 必须：

```ts
webPreferences: {
  preload: path.join(__dirname, "preload.js"),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webviewTag: false,
}
```

### 5.4 本地服务器（D2 落地细节）

`electron/local-server.ts` 职责：

1. 监听 `127.0.0.1`，端口传 `0` 让系统分配，启动后取 `server.address().port`。
2. 静态资源：把 `dist/` 作为根目录，`/` → `index.html`，未命中且无扩展名 → 回退 `index.html`（SPA）。
3. 路径安全：解析后的真实路径必须位于 `dist` 内，拒绝 `..` 穿越。
4. `/api/*`、`/static/*`：把 Node `IncomingMessage` 转成 Web `Request`，调用 `worker.js` 的 `default.fetch(request, env)`，再把 `Response` 写回。
5. 防 DNS rebinding：校验 `Host` 头必须是 `127.0.0.1:<port>` 或 `localhost:<port>`，否则 403。
6. 不对外网开放：只 `listen` 在 `127.0.0.1`，不监听 `0.0.0.0`。
7. 环境变量通过 `env` 传入，不在前端暴露。

`worker.js` 需要做的最小改动：确认其默认导出为 `{ fetch }`；若当前是 `export default { fetch }` 则无需改；若为函数式导出，新增一个命名导出 `handleRequest`，**不改变现有行为**。

> Web 部署（Cloudflare）不受影响：仍然由 `wrangler` 使用 `worker.js`。

### 5.5 Vite 桌面模式

`vite.config.ts` 增加：

```ts
export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  // 其余保持原样
}));
```

注意：`base` 只影响构建产物引用路径；由于用 loopback 服务托管，`"./"` 与 `"/"` 都能工作，但 `"./"` 更稳。不要改动 `server.proxy`。

---

## 6. 类型契约（唯一事实来源）

以下类型放在 `src/lib/desktop/types.ts`，主进程与 renderer 共用。**实现时以此为准，不要各自定义重复类型。**

```ts
// ---------- 基础 ----------
export type DesktopPlatform = "darwin" | "win32" | "linux";
export type PermissionMode = "read" | "write" | "auto";
export type RiskLevel = "read" | "write" | "execute" | "system";

export interface WorkspaceInfo {
  /** 绝对路径（已 realpath） */
  root: string;
  /** 展示用名称 */
  name: string;
  /** 授权时间 */
  grantedAt: number;
}

// ---------- 文件 ----------
export interface FsReadInput {
  path: string;
  offset?: number;
  limit?: number;
  /** 字节上限，默认 256KB */
  maxBytes?: number;
}

export interface FsReadResult {
  path: string;
  content: string;
  /** 是否因大小被截断 */
  truncated: boolean;
  /** 总字节数（未截断时等于 content 长度） */
  size: number;
}

export interface FsListInput {
  path?: string;
  depth?: number;
  /** 默认 500 */
  limit?: number;
}

export interface FsEntry {
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size?: number;
}

export interface FsWriteInput {
  path: string;
  content: string;
  /** true 时要求文件已存在 */
  mustExist?: boolean;
}

export interface FsEditInput {
  path: string;
  oldText: string;
  newText: string;
  /** 默认 false；true 时替换全部匹配 */
  replaceAll?: boolean;
}

export interface FsChangeResult {
  path: string;
  /** 变更前内容快照 id，用于撤销 */
  backupId?: string;
  bytesWritten: number;
  created: boolean;
}

// ---------- 命令 ----------
export interface ExecInput {
  command: string;
  /** 相对工作区或绝对路径，默认工作区根 */
  cwd?: string;
  timeoutMs?: number;
  /** 传给模型的输出上限，默认 32KB */
  maxOutputBytes?: number;
  /** runId 用于审计与取消 */
  runId: string;
  toolCallId: string;
}

export interface ExecResult {
  exitCode: number | null;
  signal?: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  /** 实际执行目录（绝对路径） */
  cwd: string;
}

export interface ExecChunk {
  toolCallId: string;
  stream: "stdout" | "stderr";
  text: string;
}

// ---------- PTY ----------
export interface PtyCreateInput {
  cwd?: string;
  shell?: string;
  args?: string[];
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
}

export interface PtySessionInfo {
  id: string;
  pid: number;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  createdAt: number;
}

export interface PtyDataEvent {
  id: string;
  data: string;
}

export interface PtyExitEvent {
  id: string;
  exitCode: number;
  signal?: number;
}

// ---------- 审批 ----------
export type ApprovalDecision = "allow_once" | "allow_session" | "deny";

export interface ApprovalRequest {
  id: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  risk: RiskLevel;
  /** 一行摘要，给弹窗标题 */
  title: string;
  /** 结构化详情，给弹窗正文 */
  detail: {
    command?: string;
    cwd?: string;
    path?: string;
    diff?: string;
    reason?: string;
  };
  /** 超时毫秒，默认 60_000 */
  expiresAt: number;
}

export interface ApprovalResponse {
  id: string;
  decision: ApprovalDecision;
}

// ---------- MCP stdio ----------
export interface McpStdioConfig {
  id: string;
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

// ---------- 审计 ----------
export interface AuditRecord {
  at: number;
  runId: string;
  toolCallId?: string;
  toolName: string;
  risk: RiskLevel;
  workspace: string;
  cwd?: string;
  command?: string;
  path?: string;
  approval?: ApprovalDecision | "auto";
  exitCode?: number | null;
  timedOut?: boolean;
  cancelled?: boolean;
  error?: string;
  durationMs?: number;
}

// ---------- 错误 ----------
export type DesktopErrorCode =
  | "NO_WORKSPACE"
  | "OUTSIDE_WORKSPACE"
  | "DENIED_BY_POLICY"
  | "APPROVAL_TIMEOUT"
  | "APPROVAL_DENIED"
  | "TIMEOUT"
  | "CANCELLED"
  | "NOT_FOUND"
  | "TOO_LARGE"
  | "UNSUPPORTED"
  | "SPAWN_FAILED"
  | "INTERNAL";

export interface DesktopError {
  code: DesktopErrorCode;
  message: string;
  /** 可展示给用户的补充信息，不含密钥 */
  hint?: string;
}
```

### 6.1 桥接口

```ts
// src/lib/desktop/types.ts
export interface DesktopBridge {
  readonly version: string;
  readonly platform: DesktopPlatform;
  readonly proxyBaseUrl: string;

  workspace: {
    current(): Promise<WorkspaceInfo | null>;
    pick(): Promise<WorkspaceInfo | null>;
    clear(): Promise<void>;
  };

  fs: {
    read(input: FsReadInput): Promise<FsReadResult>;
    list(input: FsListInput): Promise<FsEntry[]>;
    write(input: FsWriteInput): Promise<FsChangeResult>;
    edit(input: FsEditInput): Promise<FsChangeResult>;
    undo(backupId: string): Promise<void>;
  };

  shell: {
    exec(input: ExecInput): Promise<ExecResult>;
    cancel(toolCallId: string): Promise<void>;
    onOutput(cb: (chunk: ExecChunk) => void): () => void;
  };

  pty: {
    create(input: PtyCreateInput): Promise<PtySessionInfo>;
    write(id: string, data: string): Promise<void>;
    resize(id: string, cols: number, rows: number): Promise<void>;
    close(id: string): Promise<void>;
    onData(cb: (e: PtyDataEvent) => void): () => void;
    onExit(cb: (e: PtyExitEvent) => void): () => void;
  };

  mcp: {
    listTools(cfg: McpStdioConfig): Promise<McpToolInfo[]>;
    callTool(
      cfg: McpStdioConfig,
      tool: string,
      args: Record<string, unknown>,
    ): Promise<{ text: string; isError: boolean }>;
    stop(id: string): Promise<void>;
  };

  approval: {
    onRequest(cb: (req: ApprovalRequest) => void): () => void;
    respond(res: ApprovalResponse): Promise<void>;
  };

  secret: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
}
```

`src/types/desktop.d.ts`：

```ts
import type { DesktopBridge } from "../lib/desktop/types";
declare global {
  interface Window {
    lumiaDesktop?: DesktopBridge;
  }
}
export {};
```

`src/lib/desktop/bridge.ts`：

```ts
export const isDesktop = (): boolean =>
  typeof window !== "undefined" && !!window.lumiaDesktop;

/** 非桌面环境返回 null；调用方必须处理 null */
export function desktop(): DesktopBridge | null {
  return typeof window !== "undefined" ? window.lumiaDesktop ?? null : null;
}
```

---

## 7. IPC 协议

### 7.1 Channel 表

统一前缀 `lumia:`。请求/响应使用 `ipcMain.handle` / `ipcRenderer.invoke`；推送使用 `webContents.send`。

| Channel | 方向 | 说明 |
| --- | --- | --- |
| `lumia:workspace:current` | R→M | 当前工作区 |
| `lumia:workspace:pick` | R→M | 打开系统目录选择 |
| `lumia:workspace:clear` | R→M | 取消授权 |
| `lumia:fs:read` | R→M | 读文件 |
| `lumia:fs:list` | R→M | 列目录 |
| `lumia:fs:write` | R→M | 写文件（需审批） |
| `lumia:fs:edit` | R→M | 精确替换（需审批） |
| `lumia:fs:undo` | R→M | 按备份恢复 |
| `lumia:shell:exec` | R→M | 执行命令（需审批） |
| `lumia:shell:cancel` | R→M | 取消命令 |
| `lumia:pty:create/write/resize/close` | R→M | 终端控制 |
| `lumia:mcp:listTools/callTool/stop` | R→M | stdio MCP |
| `lumia:approval:respond` | R→M | 提交审批结果 |
| `lumia:secret:get/set/remove` | R→M | 密钥 |
| `lumia:event:exec-output` | M→R | 命令增量输出 |
| `lumia:event:pty-data` | M→R | 终端输出 |
| `lumia:event:pty-exit` | M→R | 终端退出 |
| `lumia:event:approval-request` | M→R | 发起审批 |

### 7.2 统一响应包络

所有 `handle` 返回：

```ts
type IpcResult<T> = { ok: true; data: T } | { ok: false; error: DesktopError };
```

renderer 侧统一解包：`ok === false` 时抛出 `DesktopIpcError`，`localPlugin` 捕获后转成 `fail(message)`，让模型看到可读原因。

### 7.3 sender 校验（必须实现）

每个 handler 第一步：

```ts
function assertSender(event: IpcMainInvokeEvent): void {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win !== mainWindow) throw denied("未知窗口");
  const url = event.senderFrame?.url ?? "";
  if (!url.startsWith(localBaseUrl)) throw denied("非法来源");
}
```

`localBaseUrl` 即 `http://127.0.0.1:<port>`。禁止接受 `file://`、`devtools://`、外部域。

### 7.4 超时与取消语义

| 操作 | 默认超时 | 取消方式 | 超时后行为 |
| --- | --- | --- | --- |
| `fs:*` | 10s | 不支持 | 返回 `TIMEOUT` |
| `shell:exec` | 参数指定，默认 120s，上限 30min | `shell:cancel` / run 中止 | 终止进程树，返回 `timedOut: true` |
| `pty:*` | 无 | `pty:close` | 不适用 |
| `mcp:listTools` | 20s | 不支持 | 返回 `TIMEOUT` |
| `mcp:callTool` | 60s | 不支持 | 返回 `TIMEOUT` |
| 审批 | 60s | 窗口关闭 / run 中止 | 视为 `deny` |

---

## 8. 权限引擎

### 8.1 权限矩阵

| 操作 | read | write | auto |
| --- | --- | --- | --- |
| 工作区内读文件 / 列目录 | 允许 | 允许 | 允许 |
| 工作区内写 / 编辑 | **拒绝** | 需审批 | 允许（仍受保护路径约束） |
| 工作区外读 | 拒绝 | 需审批 | 需审批 |
| 工作区外写 | 拒绝 | 拒绝 | 需审批 |
| 一次性命令（工作区内 cwd） | 拒绝 | 需审批 | 低风险白名单自动放行，其余审批 |
| 一次性命令（工作区外 cwd） | 拒绝 | 需审批 | 需审批 |
| 提权 / 系统级命令 | 拒绝 | 拒绝 | 拒绝 |
| 交互 PTY | 用户手动创建 | 用户手动创建 | 用户手动创建 |
| stdio MCP 写工具 | 拒绝 | 需审批 | 需审批 |

`read` 模式下 `localPlugin` 不应向模型暴露 `fs_write` / `fs_edit` / `run_command`（连工具声明都不出现），而不是只靠拦截。原因：模型看到不可用工具会反复重试。

### 8.2 决策算法（`electron/policy.ts`）

```ts
export interface PolicyInput {
  mode: PermissionMode;
  risk: RiskLevel;
  workspaceRoot: string;
  targetPath?: string;
  cwd?: string;
  command?: string;
  toolName: string;
}

export type PolicyDecision =
  | { kind: "allow"; reason: string }
  | { kind: "ask"; title: string; reason: string }
  | { kind: "deny"; reason: string };
```

判定顺序（不可调换）：

1. **无工作区** → `deny(NO_WORKSPACE)`。
2. **系统保护路径**（见 8.3）→ `deny`。
3. **路径越界**（见 8.4）→ 按矩阵处理（`read` 模式一律 `deny`；`write/auto` 模式 `ask` 或 `deny`）。
4. **命令命中硬拒绝规则**（见 8.5）→ `deny`。
5. **按 §8.1 矩阵** 得出 `allow / ask / deny`。
6. `auto` 模式下命中**只读白名单**（见 8.6）→ `allow`。
7. 其余 → `ask`。

### 8.3 保护路径（硬拒绝）

无论何种权限，以下路径的写入与命令执行一律拒绝：

- 工作区外且非用户显式授权目录；
- 用户主目录本身（`~`）、`~/.ssh`、`~/.aws`、`~/.config`（macOS 为 `~/Library`）、`~/Documents`（仅当工作区不是它时）；
- 系统目录：`/System`、`/Library`（macOS）、`C:\Windows`、`C:\Program Files*`（Windows）；
- `.git/hooks`、`.git/config`（防止持久化执行）；
- 应用自身数据目录：`app.getPath("userData")` 内的密钥与审计文件；
- 符号链接解析后的真实路径落在上述任意一项。

### 8.4 路径校验（`electron/workspace.ts`）

必须实现 `resolveInWorkspace(root, inputPath): { abs: string } | DesktopError`：

1. 若 `inputPath` 是相对路径，拼到 `root`。
2. `path.resolve` 归一化。
3. `fs.realpath`（文件不存在时对父目录 realpath 后拼接，防止新建文件越界）。
4. macOS 注意大小写不敏感：比较时统一 `toLowerCase()`。
5. Windows 注意盘符大小写、UNC 路径、junction / reparse point：`realpath` 后重新比较。
6. 判定 `abs === root || abs.startsWith(root + path.sep)`，否则 `OUTSIDE_WORKSPACE`。
7. 拒绝包含 NUL 字节的路径。

**单测必须覆盖：** `..` 穿越、绝对路径注入、符号链接指向外部、Windows 盘符大小写、macOS 大小写、新建文件父目录越界。

### 8.5 命令策略

字符串黑名单**只作为辅助**，不作为唯一防线。实现两个列表：

**硬拒绝（任何模式）：**

- `sudo`、`su`、`doas`、`runas`
- `rm -rf /`、`rm -rf ~`、`rm -rf *`（在根或家目录）
- `diskutil eraseDisk`、`mkfs`、`format`
- `shutdown`、`reboot`、`halt`
- `reg delete`、`bcdedit`、`netsh firewall`
- `curl ... | sh`、`wget ... | sh`、`iex(irm ...)`（下载即执行）
- 写入 `~/.ssh/authorized_keys`
- `chmod 777 /`、`chown -R /`

**只读白名单（`auto` 模式可自动放行，仍需工作区内 cwd）：**

- `git status`、`git diff`、`git log`、`git show`、`git branch`（不带 `-D`）
- `ls`、`pwd`、`cat`、`head`、`tail`、`wc`、`file`、`which`
- `node --version`、`npm --version`、`python --version`
- `npm test`、`npm run lint`、`npm run build`（视为可自动放行的构建命令，但要求工作区内）
- `tsc --noEmit`

> 实现要求：白名单基于**解析后的 argv**（或规范化后的命令字符串）匹配前缀，不做子串匹配；含 `|`、`&&`、`;`、`>`、`` ` ``、`$(` 的复合命令一律不自动放行，转 `ask`。

### 8.6 审批生命周期

```mermaid
sequenceDiagram
  participant L as localPlugin(renderer)
  participant M as main
  participant D as ApprovalDialog
  L->>M: shell:exec(runId, toolCallId, command)
  M->>M: policy → ask
  M->>D: event approval-request
  D-->>M: approval:respond(allow_once)
  M->>M: 执行命令
  M-->>L: IpcResult<ExecResult>
```

规则：

- 审批 id 与 `runId + toolCallId` 绑定；`allow_once` 只对该次调用有效。
- `allow_session` 只对「同一工具 + 同一规范化参数 + 同一工作区」有效，会话结束失效。
- 60s 无响应 → `deny(APPROVAL_TIMEOUT)`。
- run 被中止 → 所有挂起审批立即 `deny`。
- 窗口关闭 / 应用退出 → 全部 `deny`。
- 弹窗必须展示：工具名、真实命令、真实 cwd、目标路径、diff 摘要（写文件时）。

---

## 9. 本地工具适配层

### 9.1 工具命名与暴露

| Agent 工具名 | 风险 | 说明 | 对应 Pi 工具 |
| --- | --- | --- | --- |
| `ws_read` | read | 读文件（带行/字节上限） | `createReadTool` |
| `ws_list` | read | 列目录 | `createLsTool` |
| `ws_find` | read | 按文件名查找 | `createFindTool` |
| `ws_grep` | read | 按内容搜索 | `createGrepTool` |
| `ws_write` | write | 覆盖写 / 新建 | `createWriteTool` |
| `ws_edit` | write | 精确替换 | `createEditTool` |
| `ws_exec` | execute | 一次性命令 | `createBashTool` / `createPowerShellTool` |

命名统一 `ws_` 前缀，避免与现有 `kb_*`、`todo_*`、`study_*`、`mcp_*`、`write_artifact` 冲突。

### 9.2 工具结果格式

必须复用 `shared.ts` 的 `ok` / `fail`：

```ts
return ok(
  `已写入 ${relPath}（${bytes} 字节）`,
  { path: relPath, bytes, backupId },
);
```

要求：

- **文本给模型看**，`details` 给 UI 用，必须可 JSON 序列化。
- 单次返回文本上限：读文件 32KB、命令输出 32KB、目录列表 200 条；超出必须截断并在文本中明确写「已截断」。
- 失败一律 `fail(message)`，消息必须包含：失败原因、路径/命令、可执行的下一步建议。**不得包含密钥、完整环境变量、绝对家目录路径（用 `~` 代替）。**
- 不得返回二进制内容；检测到二进制返回 `fail("二进制文件，不支持读取")`。

### 9.3 `localPlugin.ts` 实现要点

```ts
import type { AgentPlugin } from "./types";
import { ok, fail } from "./shared";
import { desktop, isDesktop } from "../../desktop/bridge";

const plugin: AgentPlugin = {
  id: "desktop-local",
  name: "本地工作区",
  priority: 10,
  // 只读模式下不暴露写工具
  tools: (ctx) => {
    const d = desktop();
    if (!d || !ctx.workspaceRoot) return [];
    const base = [readTool(d, ctx), listTool(d, ctx), findTool(d, ctx), grepTool(d, ctx)];
    if (ctx.permission === "read") return base;
    return [...base, writeTool(d, ctx), editTool(d, ctx), execTool(d, ctx)];
  },
  guard: (ctx) => {
    if (!isDesktop()) return "当前为 Web 版，本地工作区工具不可用。";
    if (!ctx.workspaceRoot) return "尚未选择本地工作区，请先在顶部选择项目目录。";
    return undefined;
  },
  writes: (name) => name === "ws_write" || name === "ws_edit",
  promptLines: () => `- 【本地工作区】可用工具：ws_read / ws_list / ws_find / ws_grep / ws_write / ws_edit / ws_exec。
- 操作前先确认路径位于工作区内；修改文件前先读取目标内容。
- 执行命令前说明目的；长命令请拆分为可验证的小步骤。
- 工具返回「已截断」时，缩小范围后重试，不要假设未显示的内容。
`,
  ui: {
    ws_read: { type: "本地文件" },
    ws_list: { type: "本地文件" },
    ws_find: { type: "本地文件" },
    ws_grep: { type: "本地文件" },
    ws_write: { type: "本地写入" },
    ws_edit: { type: "本地写入" },
    ws_exec: { type: "终端命令", tab: "terminal" },
  },
};

export default plugin;
```

注意：

- `tools()` 必须是**纯声明**（`plugins/index.ts` 会用空 ctx 探测一次），不要在声明期读 `ctx` 字段做副作用。
- 工具参数 schema 必须是合法 JSON Schema；`additionalProperties: false`。
- `ws_exec` 的 `execute` 接收 `(toolCallId, args)`，需把 `ctx.runId`、`ctx.signal` 传给桥。

### 9.4 `ToolContext` 与 `piRunner` 的最小改动

`src/lib/agent/plugins/types.ts`：

```ts
export interface ToolContext {
  // ...现有字段保持不变
  /** 本轮运行 id（桌面工具审计与取消用） */
  runId?: string;
  /** 用户中止信号（桌面工具透传给主进程） */
  signal?: AbortSignal;
  /** 桌面工作区根目录（Web 版为 undefined） */
  workspaceRoot?: string;
}

export interface AgentPlugin {
  // ...现有字段保持不变
  /** 声明哪些工具属于写操作（只读权限下统一拦截） */
  writes?: (toolName: string) => boolean;
}
```

`src/lib/agent/piRunner.ts` 改动：

1. 构造工具时注入 `runId` 与 `signal`：

```ts
const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const buildTools = () =>
  createAgentTools({
    ...toolContext,
    runId,
    signal,
    onArtifact: (artifact) => onArtifact?.(artifact),
  });
```

2. 只读拦截改为：

```ts
import { isWriteTool } from "./plugins";
if (toolContext.permission === "read" && isWriteTool(toolCall.name)) { ... }
```

3. `plugins/index.ts` 增加：

```ts
export function isWriteTool(name: string): boolean {
  if (WRITE_TOOL_NAMES.has(name)) return true;
  const owner = ensureToolIndex().get(name);
  return !!owner?.writes?.(name);
}
```

将原 `WRITE_TOOLS` 集合迁移到 `plugins/index.ts`（或新建 `plugins/writeTools.ts`），`piRunner.ts` 不再维护硬编码集合。

4. `AIChat.tsx` 调用处补传：

```ts
toolContext: {
  pageId,
  sessionId: activeId,
  mode: searchMode,
  webEnabled: searchMode !== "fast",
  permission: permissionMode,      // 来自现有「/ → 权限」状态；若目前没有，新增状态并持久化
  workspaceRoot: workspace?.root,
  signal: ctrl.signal,
  // ...其余保持不变
}
```

> 若当前 UI 没有权限切换入口：在 `/` 命令面板新增「权限：只读 / 标准 / 自动」，持久化到 `localStorage`，默认 `write`。**这是本任务唯一允许新增的交互入口**，不要重做设置页。

### 9.5 桌面端不注入本地工具的条件

以下任一成立时，`localPlugin.tools()` 返回 `[]`：

- `!isDesktop()`；
- 无工作区；
- `permission` 未定义（保守处理，等用户选择）。

---

## 10. 终端子系统

### 10.1 数据流

```mermaid
flowchart LR
  X["xterm.js (renderer)"] -->|"pty:write"| M["PtyManager (main)"]
  M -->|"node-pty"| S["shell"]
  S -->|"onData"| M
  M -->|"event pty-data"| X
```

### 10.2 主进程 `PtyManager`

- 每个会话 `id = pty_${Date.now()}_${rand}`。
- `create`：按平台选择 shell：
  - macOS：`process.env.SHELL || "/bin/zsh"`，`args: ["-l"]`；
  - Windows：优先 `pwsh.exe`（存在时），否则 `powershell.exe`；
  - 其他：`/bin/bash`。
- `cwd`：必须是已授权工作区（校验后使用），否则 `OUTSIDE_WORKSPACE`。
- 环境变量：`{ ...process.env, TERM: "xterm-256color", LANG: ... }`，但要移除应用自身密钥变量。
- `onData` → `webContents.send("lumia:event:pty-data", { id, data })`。
- 输出缓冲：主进程保留每会话最近 256KB 的环形缓冲，用于重连/刷新恢复；不写审计明文。
- `exit` → 广播 `pty-exit`，从 map 移除。
- `close` → `pty.kill()`；应用退出时全部关闭。
- 限制：最多同时 8 个会话，超出返回 `UNSUPPORTED`。

### 10.3 renderer `TerminalPanel.tsx`

要求：

- 使用 `@xterm/xterm` + `@xterm/addon-fit`；仅桌面端可渲染。
- `useEffect` 中创建 `Terminal` 与 `FitAddon`，`open(ref.current)`；窗口 resize 时 `fit()`。
- 输入：`term.onData((d) => bridge.pty.write(id, d))`。
- 尺寸：`fit()` 后调用 `bridge.pty.resize(id, term.cols, term.rows)`。
- 订阅 `pty.onData` / `pty.onExit`，组件卸载时取消订阅并 `close`。
- 关闭标签页 = 关闭会话，必须二次确认（避免误杀正在跑的任务）。
- 不把终端内容发送给模型；顶部明确标注「此终端仅你可见，Agent 不会读取输出」。
- 粘贴多行时提示可能直接执行。

### 10.4 `AgentPanel` 页签

现有页签类型为 `"artifacts" | "kb" | "edit" | "live2d" | "settings"`。新增 `"terminal"`：

- 仅 `isDesktop()` 时出现在页签列表；
- 未选择工作区时显示空状态与「选择工作区」按钮；
- 不改变现有页签的默认顺序与行为。

---

## 11. stdio MCP

### 11.1 配置扩展

`src/lib/mcp/types.ts`：

```ts
export type McpTransport = "http" | "sse" | "stdio";

export interface McpServerConfig {
  // ...现有字段
  transport: McpTransport;
  /** stdio 专用 */
  command?: string;
  args?: string[];
  cwd?: string;
}
```

迁移规则（`store.ts`）：

- 旧配置无 `transport` → `"http"`；
- 旧配置 `transport: "sse"` 保持不变；
- 只有桌面端且 `transport === "stdio"` 才调用 `bridge.mcp`；
- Web 端读到 `stdio` 配置时：禁用该服务并提示「stdio 仅桌面版支持」，**不要删除用户配置**。

### 11.2 主进程 `McpStdioManager`

- 使用 `@modelcontextprotocol/client` 的 stdio transport；若版本 API 不同，按该版本官方文档实现，并在变更说明记录实际 API。
- 连接生命周期：`connect → initialize → tools/list` 缓存 → `tools/call`；空闲 10 分钟断开。
- 每个 server id 一个子进程；重复调用复用连接。
- `stderr` 收集最近 8KB 用于错误提示，但**不回传给模型原文**，只给摘要。
- 退出/崩溃：标记状态，下次调用重连一次；仍失败返回可读错误。
- `env`：只传配置中显式给出的项 + 必要系统变量（`PATH`、`HOME`/`USERPROFILE`、`SystemRoot`），**不得全量透传 `process.env`**。

### 11.3 `mcpPlugin.ts` 改造

保持现有命名与 UI 不变，只替换调用实现：

```ts
import { mcpCallTool as httpCall, mcpListTools as httpList } from "../../mcp/client";
import { desktop, isDesktop } from "../../desktop/bridge";

async function listTools(server: McpServerConfig) {
  if (server.transport === "stdio") {
    const d = desktop();
    if (!d) fail("stdio MCP 仅桌面版支持");
    return d.mcp.listTools(toStdioConfig(server));
  }
  return httpList(server);
}
```

要求：

- stdio 工具同样进入现有风险体系：默认 `ask`，除非用户在该服务上选择「本次会话允许」。
- `mcp_refresh` 对 stdio 服务同样生效。
- 提示词中注明服务传输类型，便于模型判断失败原因。

---

## 12. 设置与界面改动

### 12.1 新增设置分组（`SettingsTab.tsx`）

仅桌面端显示「桌面」分组，包含：

1. **工作区**：当前路径、重新选择、取消授权；说明「Agent 只能访问此目录」。
2. **权限**：只读 / 标准 / 自动，与 `/` 面板共享同一状态源。
3. **终端**：默认 Shell（只读展示 + 覆盖输入）、最大会话数（固定 8，展示即可）。
4. **审计**：最近记录条数、打开审计文件所在目录、清空审计。
5. **MCP**：链接到现有 MCP 设置页，并提示 stdio 仅桌面可用。

### 12.2 `WorkspaceBar.tsx`

放在聊天输入区上方，桌面端显示：

- 未授权：「选择本地项目」按钮；
- 已授权：`📁 项目名`（hover 显示完整路径）+ 权限徽标 + 「终端」按钮；
- 路径过长时中间省略，不换行。

### 12.3 `ApprovalDialog.tsx`

- 使用现有 `ConfirmDialog` 风格（不要引入新的 UI 库）。
- 内容：标题、命令/路径、cwd、diff（最多 40 行）、三个按钮：拒绝 / 仅本次允许 / 本会话允许。
- 60 秒倒计时可见。
- 键盘：`Esc` = 拒绝，`Enter` = 仅本次允许（需焦点在弹窗内）。
- 同一时刻只展示一个；其余排队。

---

## 13. 密钥、审计与可观测性

### 13.1 密钥

- 桌面端新增 `secret:get/set/remove`，底层 `safeStorage.encryptString` / `decryptString`，落盘到 `userData/secrets.bin`（JSON + base64）。
- 若 `safeStorage.isEncryptionAvailable() === false`：退化为不落盘，仅内存保存，并在设置页提示。
- 迁移策略（**分阶段，默认不自动迁移**）：第一版只提供「导出/导入」按钮；自动迁移放到后续版本，避免破坏 Web 配置。
- 渲染进程不得拿到 `safeStorage` 对象，只能拿单个 key 的值。

### 13.2 审计

- 文件：`userData/audit.jsonl`，每行一个 `AuditRecord`。
- 写入时机：每次 `fs:write` / `fs:edit` / `shell:exec` / stdio MCP 写工具结束后。
- 脱敏：
  - 命令中的 `--token=...`、`-H "Authorization: ..."` 替换为 `***`；
  - 环境变量只记录键名，不记录值；
  - 文件内容不写入，只记录路径、字节数与 `backupId`。
- 轮转：单文件超过 5MB 时重命名为 `.1`，最多保留 2 个。
- UI：设置页可「打开所在目录」，不提供在线查看器（第一版）。

### 13.3 文件撤销

- 每次写/编辑前，将原文件复制到 `userData/backups/<backupId>`（新建文件记录 `created: true`）。
- `fs:undo(backupId)`：存在则覆盖回原路径；原本不存在则删除文件。
- 备份保留最近 100 个，超出按时间清理。
- 撤销本身也写审计。

---

## 14. 实施阶段与任务分解

每个任务都是**可独立提交**的粒度。按顺序执行，不要跳阶段。

### T0 依赖与骨架（0.5 天量级）

**产物：**

- 安装依赖，记录实际版本到 `docs/desktop-agent-implementation.md` 的变更说明或 PR 描述；
- 新增 `electron/main.ts`、`electron/preload.ts`、`scripts/build-electron.mjs`；
- `package.json` 增加 `main` 与脚本；
- 窗口能打开，加载 `http://127.0.0.1:<port>`，页面正常渲染。

**验收：**

- `npm run dev:desktop` 打开窗口，能看到现有首页；
- DevTools console 无报错；
- `window.lumiaDesktop` 存在且只包含约定字段；
- `npm run build`、`npm test` 仍通过。

### T1 本地服务器与 API 反代

**产物：**

- `electron/local-server.ts`：静态托管 + `/api` 反代 + Host 校验；
- 确认 `worker.js` 可被 Node 调用（必要时新增命名导出，不改行为）。

**验收：**

- 桌面端聊天可用（模型请求经本地反代）；
- 网页搜索、图片、Notion、Live2D 资源与 Web 版行为一致；
- 直接访问 `http://127.0.0.1:<port>/../../etc/passwd` 返回 404/403；
- 用非 `127.0.0.1` 的 Host 头请求返回 403。

### T2 工作区与只读工具

**产物：**

- `electron/workspace.ts`、`electron/policy.ts`（只实现 read 分支 + 路径校验）；
- `workspace:current/pick/clear`；
- `fs:read/list`；
- `src/lib/desktop/*`、`localPlugin.ts`（仅 4 个读工具）；
- `WorkspaceBar.tsx` 最小版本。

**验收：**

- 选择目录后，模型能读取文件并回答；
- 越界路径被拒绝且模型收到可读原因；
- 未选择工作区时工具不出现；
- 单测覆盖 §8.4 全部用例。

### T3 写入、审批与撤销

**产物：**

- `fs:write`、`fs:edit`、`fs:undo`；
- `ApprovalDialog.tsx`；
- 备份与审计；
- `ws_write` / `ws_edit` 工具；
- 权限状态与 `/` 面板入口。

**验收：**

- 只读模式下列表里没有写工具；
- 标准模式下写文件弹审批，拒绝后模型收到「用户拒绝」而不是崩溃；
- 审批超时按拒绝处理；
- 撤销能恢复原内容；
- 审计有记录且不含文件内容。

### T4 一次性命令

**产物：**

- `process-manager.ts`：`spawn`、超时、输出截断、进程树终止；
- `shell:exec` / `shell:cancel`；
- `ws_exec` 工具；
- 命令输出实时推送到工具卡。

**验收：**

- `npm test`、`npm run build` 能通过工具执行并返回正确退出码；
- 超时命令被终止，返回 `timedOut: true`；
- 用户中止 Agent 时命令被终止；
- 输出超过 32KB 被截断且模型可见提示；
- 硬拒绝列表命令无法执行（包括 `sudo`、`rm -rf ~`、`curl ... | sh`）。

### T5 交互终端

**产物：**

- `pty-manager.ts`；
- `TerminalPanel.tsx`、`pty:*`、事件通道；
- `AgentPanel` 新增 `terminal` 页签。

**验收：**

- macOS 与 Windows 各能打开终端并执行 `ls` / `dir`；
- `vim` / `top` 类全屏程序显示正常（允许人工目测）；
- 窗口缩放后尺寸正确；
- 关闭应用后无残留 shell 进程；
- 终端输出不进入模型上下文。

### T6 stdio MCP

**产物：**

- `mcp-stdio.ts`；
- `McpTransport` 扩展与配置迁移；
- `mcpPlugin.ts` 路由；
- `McpSettings.tsx` stdio 表单。

**验收：**

- 配置一个本地 stdio MCP（如 filesystem server）后能拉到工具列表；
- 调用工具成功；
- Web 端看到 stdio 配置时显示禁用提示且不崩溃；
- 子进程崩溃后提示可读，重试一次。

### T7 密钥加固

**产物：**

- `secrets.ts` 与 `secret:*`；
- 设置页导出/导入；
- 读取逻辑优先 `safeStorage`，回退旧 `localStorage`。

**验收：**

- 桌面端保存的 Key 在文件中不是明文；
- 关闭再打开应用仍可用；
- Web 端行为完全不变。

### T8 打包与分发

**产物：**

- `electron-builder.yml`；
- macOS / Windows 产物；
- 原生模块正确加载。

**验收：**

- 安装包在干净机器（或新用户账户）可启动；
- 终端与命令执行可用；
- `node-pty` 不报 ABI 错误；
- 应用不以管理员/root 运行。

### T9 文档与回归

**产物：**

- README 增加桌面版启动/构建/权限说明；
- 回归清单执行记录。

**验收：**

- §17 全部用例通过。

---

## 15. 测试计划

### 15.1 单元测试（vitest，无 Electron 依赖）

`src/lib/__tests__/desktopPolicy.test.ts`：

- 权限矩阵 7×3 = 21 个组合（见 §8.1）；
- 保护路径命中；
- 路径穿越、符号链接、大小写；
- 命令硬拒绝与只读白名单；
- 复合命令不自动放行。

`src/lib/__tests__/localPlugin.test.ts`：

- mock `window.lumiaDesktop`；
- 只读模式下工具数量与名称；
- 工具结果格式符合 `ok/fail`；
- 桥返回错误时转成可读 `fail` 消息；
- 未授权时不暴露工具。

`src/lib/__tests__/desktopAudit.test.ts`：

- 脱敏规则（token、Authorization、env）；
- 轮转逻辑。

### 15.2 集成测试（Node 环境，直接调用主进程模块）

- `resolveInWorkspace` + 真实临时目录（含 symlink）；
- `ProcessManager` 超时与进程树终止（用一个 sleep 子进程）；
- `BackupStore` 写入/撤销/清理。

### 15.3 E2E（Playwright Electron，阶段 5）

- 启动 → 选择工作区 → 发消息 → 触发读文件 → 校验结果卡片；
- 触发写文件 → 弹审批 → 允许 → 校验文件变化 → 撤销；
- 打开终端 → 输入 `echo hi` → 校验输出；
- 中止运行 → 校验无挂起进程。

### 15.4 跨平台手测矩阵

| 用例 | macOS arm64 | macOS x64 | Windows 11 |
| --- | --- | --- | --- |
| 启动与首页 | 必测 | 必测 | 必测 |
| 中文/空格/emoji 路径 | 必测 | 必测 | 必测 |
| 读大文件截断 | 必测 | 必测 | 必测 |
| 符号链接越界 | 必测 | 必测 | 必测（junction） |
| 命令超时/取消 | 必测 | 必测 | 必测 |
| PTY 全屏程序 | 必测 | 可选 | 必测 |
| stdio MCP | 必测 | 可选 | 必测 |
| 打包安装 | 必测 | 必测 | 必测 |

---

## 16. 安全审查清单（合并前逐项确认）

- [ ] `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`；
- [ ] preload 只暴露 `DesktopBridge`，无 `require` / `process` / `ipcRenderer` 透出；
- [ ] 每个 handler 校验 sender 与 frame URL；
- [ ] 路径全部经过 `resolveInWorkspace`；
- [ ] 命令执行不接受 renderer 传入的环境变量全量替换；
- [ ] 审批不可被 renderer 伪造（id 由主进程生成，一次性）；
- [ ] 窗口导航被拦截（`will-navigate` 只允许本地 base）；
- [ ] `setWindowOpenHandler` 一律 `deny`，外链走系统浏览器；
- [ ] CSP 不允许 `unsafe-eval`（现有 Vite 产物需实测）；
- [ ] 日志与审计无密钥；
- [ ] 应用退出时清理所有 PTY 与子进程；
- [ ] 远程 MCP 的 URL 仍走原有校验，不因桌面化放宽。

---

## 17. 验收标准（DoD）

### 17.1 功能

1. macOS 与 Windows 安装包均可启动，且无需用户预装 Node。
2. 选择工作区后，Agent 能读、搜、写、改文件，并执行测试命令。
3. 所有写操作与命令在执行前有明确审批（`auto` 模式仅对白名单自动放行）。
4. 交互终端可用，且与 Agent 命令通道互不影响。
5. stdio MCP 在桌面端可用，HTTP/SSE 在两端都可用。
6. 文件修改可撤销；命令可取消；超时有明确状态。
7. Web 版功能与改造前完全一致。

### 17.2 质量

1. `npm run lint`、`npm run build`、`npm test` 全绿。
2. 新增纯逻辑模块单测覆盖率 ≥ 80%（以 `policy`、`workspace`、`audit` 为主）。
3. 无新增 `any`（除已存在的兼容门面）。
4. 构建产物无 sourcemap 泄露到安装包（main 可保留，renderer 关闭）。

### 17.3 安全

1. 伪造 IPC 无法绕过只读模式。
2. 越界路径、符号链接、junction 均被拒绝。
3. 硬拒绝命令列表全部不可执行。
4. 审计与日志不含密钥。
5. 外部网页无法调用本地桥。

---

## 18. 风险与回滚

| 风险 | 触发信号 | 回滚/缓解 |
| --- | --- | --- |
| `pi-coding-agent` 与 core 版本不兼容 | 类型报错、工具结果结构不符 | 改用自实现最小工具集（T0 已给方案） |
| `node-pty` 打包失败 | 安装包内 `MODULE_NOT_FOUND` / ABI 错误 | 阶段 T8 前先做一次空壳打包验证；必要时终端功能降级为「不可用」并隐藏页签 |
| loopback 服务被本机其他程序访问 | 端口扫描 | 随机端口 + Host 校验 + 仅绑定 127.0.0.1；后续可加一次性 token |
| 命令审批疲劳导致用户全允许 | 审批量过大 | 细化只读白名单；提供「本会话允许」但限定参数 |
| 渲染进程 XSS 升级为本地执行 | 依赖漏洞 | 禁用远程内容、CSP、依赖审计、主进程二次校验 |
| 大仓库读文件/搜索拖慢 UI | 卡顿 | 主进程侧截断 + 分页 + 限制并发 |
| 备份目录膨胀 | 磁盘占用 | 100 份上限 + 大小上限 50MB/份 |

**整体回滚方式：** 桌面能力全部由 `isDesktop()` 与 `window.lumiaDesktop` 守卫，Web 构建不包含 Electron 依赖；如桌面端不可用，删除 `electron/` 与相关依赖即可恢复到当前状态，业务代码只需回退 `piRunner` 与 `types.ts` 的两处小改动。

---

## 19. 附录 A：IPC 错误码与用户提示

| code | 用户可见提示（中文） | 模型可见文本 |
| --- | --- | --- |
| `NO_WORKSPACE` | 尚未选择本地工作区 | 尚未选择本地工作区，请让用户先选择项目目录 |
| `OUTSIDE_WORKSPACE` | 该路径不在已授权的工作区内 | 路径越界：只允许访问工作区内文件 |
| `DENIED_BY_POLICY` | 当前权限模式不允许此操作 | 当前为只读权限，写操作已禁用 |
| `APPROVAL_TIMEOUT` | 审批超时，已取消 | 用户未在规定时间内确认，操作已取消 |
| `APPROVAL_DENIED` | 你拒绝了本次操作 | 用户拒绝了本次操作，请不要重复尝试相同命令 |
| `TIMEOUT` | 操作超时 | 操作超时，请缩小范围后重试 |
| `CANCELLED` | 已取消 | 用户已中止本次操作 |
| `NOT_FOUND` | 文件不存在 | 文件不存在，请先用 ws_list 确认路径 |
| `TOO_LARGE` | 文件过大 | 文件过大，请分段读取（使用 offset/limit） |
| `UNSUPPORTED` | 当前平台不支持 | 当前环境不支持该操作 |
| `SPAWN_FAILED` | 命令启动失败 | 命令启动失败，请检查命令是否存在 |
| `INTERNAL` | 内部错误 | 内部错误，请告知用户查看日志 |

---

## 20. 附录 B：交付物清单

编码 Agent 完成全部阶段后，仓库应包含：

1. `electron/` 全部模块 + `scripts/build-electron.mjs`；
2. `src/lib/desktop/` 类型与桥；
3. `src/lib/agent/plugins/localPlugin.ts`；
4. `src/components/{TerminalPanel,WorkspaceBar,ApprovalDialog}.tsx`；
5. `src/types/desktop.d.ts`；
6. 三个新增测试文件；
7. `electron-builder.yml`；
8. `README.md` 的桌面章节；
9. 一份 `docs/desktop-changes.md`（实际版本、偏差记录、已知问题）。

> 最后一条是**唯一允许新增的说明文档**；不要额外创建其他 Markdown。

---

## 21. 附录 C：最小可用检查命令

```bash
# 依赖与版本确认
npm ls @earendil-works/pi-agent-core @earendil-works/pi-coding-agent node-pty electron

# 静态检查
npm run lint
npx tsc -b --pretty false
npm test

# 桌面构建
npm run build:desktop

# 启动（构建后）
npm run dev:desktop

# 打包
npm run dist:mac   # 仅 macOS
npm run dist:win   # 仅 Windows
```

**判定通过的最低标准：** 以上命令在目标平台上无 error；桌面窗口可打开；`window.lumiaDesktop.platform` 与当前系统一致。
