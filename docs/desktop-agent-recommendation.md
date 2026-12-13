# Lumia Chat 桌面 Agent 与本地终端能力改造意见

> 文档性质：技术选型与实施建议，不包含代码改造。  
> 资料核对日期：2026-12-13。开源项目与 SDK 变化较快，正式实施时应锁定版本并重新核对对应文档。  
> 目标：保留现有 Web 版，同时提供可直接在 macOS、Windows 运行的桌面 Agent，支持文件读写、命令执行、交互终端、长任务、MCP 和权限审计。

## 1. 结论先行

### 1.1 推荐方案

**第一版采用：Electron + 现有 React/Vite 前端 + 现有 pi-agent-core 运行器 + Pi Coding Agent 工具层 + node-pty + xterm.js。**

具体决策如下：

| 决策项 | 推荐 | 原因 |
| --- | --- | --- |
| 桌面壳 | **Electron** | 主进程本身就是 Node.js，能直接承载现有 TypeScript、Pi SDK 和 node-pty；不需要先引入 Rust 或额外 sidecar。[[cite:1]](#source-1) [[cite:14]](#source-14) [[cite:6]](#source-6) |
| Agent 核心 | **保留现有 pi-agent-core / piRunner** | 当前已经具备工具循环、预算、事件流、插件和权限钩子，没有必要换成 LangChain、AutoGen 或另一套 Agent 框架。 |
| 编程工具 | **复用 `@earendil-works/pi-coding-agent` 的工具工厂** | 它与当前项目使用同一个 Pi 包体系，直接提供 `read / grep / find / ls / bash / powershell / edit / write` 等工具，且工具类型来自 `@earendil-works/pi-agent-core`。[[cite:3]](#source-3) |
| 一次性 Agent 命令 | **Node `spawn` 或 Pi bash/PowerShell 工具** | 更适合结构化返回退出码、超时、截断输出和取消状态，不应为了执行一条命令都创建 PTY。[[cite:5]](#source-5) |
| 交互式终端 | **`@xterm/xterm` + `node-pty`** | xterm.js 负责终端显示和输入，node-pty 负责真实伪终端；macOS、Windows 均可使用，Windows 现代版本走 ConPTY。[[cite:6]](#source-6) [[cite:7]](#source-7) |
| 权限与审计 | **主进程内强制执行，渲染进程只发起请求** | UI 的确认框不是安全边界；即使渲染进程被注入，主进程仍必须重新校验工作区、工具、命令和审批。Electron 官方也要求关闭渲染进程 Node 集成、启用隔离与沙箱、验证 IPC sender。[[cite:2]](#source-2) |
| 本地 stdio MCP | **在桌面主进程使用官方 MCP Client SDK** | 消除当前浏览器版必须经 `supergateway` 转 HTTP/SSE 的限制；现有远程 HTTP MCP 客户端可以继续保留。[[cite:8]](#source-8) |
| 密钥 | **逐步迁移到 Electron 主进程，使用 `safeStorage`** | macOS 使用 Keychain、Windows 使用 DPAPI；避免继续把桌面端的长期密钥只放在 renderer 的 localStorage。[[cite:9]](#source-9) |

### 1.2 不建议的路线

1. **不建议整体 fork OpenCode、Cline、Goose 或 OpenHands 后替换 Lumia。** 这会引入第二套会话、模型、工具、配置和 UI 状态，维护成本高于接入本地工具。
2. **不建议把 Node.js 能力直接暴露给 React renderer。** 不应启用 `nodeIntegration`，也不应提供无约束的 `exec(command)` IPC。
3. **不建议第一版同时维护 Electron 和 Tauri 两套壳。** 先完成一套安全边界和跨平台进程管理，再评估轻量化。
4. **不建议把“自动模式”设计成不再询问的全权限 Shell。** Shell 拥有当前用户的文件、进程和网络权限；命令文本扫描只能辅助，不能构成完整安全边界。[[cite:10]](#source-10)
5. **不建议为了“完整”而先做多 Agent、自动更新、插件商店或云端同步。** 当前最关键的新增能力是本地执行、权限、撤销、跨平台打包和可观测性。

### 1.3 Tauri 什么时候值得选

Tauri 是合理的第二选择，而不是错误选择。其 Core 进程拥有操作系统能力，WebView 负责 UI，并通过 IPC 通信；Windows 使用 WebView2、macOS 使用 WKWebView。[[cite:11]](#source-11) 如果后续最看重安装体积、系统 WebView 和 Rust 核心，可以评估迁移。

但对当前项目，Tauri 第一版会多出两项工作：

- Pi SDK、node-pty、MCP stdio 都更自然地运行在 Node 环境；Tauri 下通常需要 Rust 实现或 Node sidecar。
- 如果打包 Node sidecar，需要额外处理可执行文件、权限、平台架构和生命周期。Tauri 官方提供 Node.js sidecar 方案，说明这条路线可行，但它仍是新增的进程与发布边界。[[cite:12]](#source-12)

Cline 当前桌面实现采用 Tauri shell、Bun sidecar 和 Web 前端，也证明“轻量桌面壳 + JS Agent sidecar”可行，可作为后续 Tauri 方案的直接参考。[[cite:13]](#source-13)

---

## 2. 现有项目基础与真实缺口

### 2.1 可以直接保留的部分

当前项目不是从零开始：

- [`package.json`](../package.json) 已使用 React 19、Vite、TypeScript 和 `@earendil-works/pi-agent-core`。
- [`piRunner.ts`](../src/lib/agent/piRunner.ts) 已实现 Agent 循环、流式事件、工具预算、中断、上下文裁剪和 `beforeToolCall`。
- [`types.ts`](../src/lib/agent/plugins/types.ts) 已有统一 `AgentPlugin` / `ToolContext` 协议。
- [`index.ts`](../src/lib/agent/plugins/index.ts) 已支持插件自动发现、动态注册、工具守卫和提示词装配。
- [`mcp/client.ts`](../src/lib/mcp/client.ts) 已支持浏览器版 Streamable HTTP 与旧 SSE。
- 现有 `read / write / auto` 权限预设可以扩展，不必重新设计整套产品交互。

因此，**桌面化主要是增加一个本地运行时和操作系统能力适配层，而不是重做 Agent。**

### 2.2 当前必须补的缺口

| 缺口 | 当前状态 | 桌面版需要补充 |
| --- | --- | --- |
| 本地进程 | 浏览器无法直接创建子进程 | 主进程 ToolHost、ProcessManager、超时和进程树终止 |
| 文件系统 | 知识库与产物主要在 localStorage | 用户选择工作区、真实路径解析、读写、diff、备份 |
| stdio MCP | 需要手动运行 `supergateway` | 主进程直接启动和管理 MCP 子进程 |
| 交互终端 | 无 | xterm.js、PTY、resize、输入、输出、会话恢复或明确销毁 |
| 权限 | 主要是工具名集合和同步 guard | 异步用户审批、路径级策略、命令级策略、主进程强制校验 |
| 审计 | 主要是运行状态和工具回调 | 持久化命令、工作目录、审批人、退出码、文件变更和错误 |
| 发布 | Web / Cloudflare Workers | 原生依赖重建、macOS/Windows 签名、安装包和跨平台 CI |

### 2.3 一个需要优先调整的设计点

[`piRunner.ts`](../src/lib/agent/piRunner.ts) 中的 `WRITE_TOOLS` 是硬编码工具名集合。加入本地工具后，继续向集合里添加名称会逐步失控。

建议把工具风险声明放入插件或工具元数据，例如：

- `risk: "read" | "write" | "execute" | "network"`
- `scope: "ui" | "workspace" | "external" | "system"`
- `approval: "never" | "once" | "always"`

`beforeToolCall` 可以负责等待用户审批和改善 UI，但**主进程仍必须独立执行同一套或更严格的策略**。不能只靠 renderer 传入 `permission: "auto"` 就放行。

---

## 3. 需要新增的框架与依赖

### 3.1 必选项

| 层次 | 建议依赖/技术 | 用途 | 实施注意 |
| --- | --- | --- | --- |
| 桌面运行时 | `electron` | 窗口、主进程、原生能力、应用生命周期 | renderer 设置 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true` |
| 安全桥接 | Electron `contextBridge` / `ipcMain` / `ipcRenderer` | 暴露窄而明确的桌面 API | 不暴露通用 Node、任意文件路径或无策略的 Shell |
| 打包 | `electron-builder` 或 Electron Forge，二选一 | 生成 macOS / Windows 安装包 | 先用一个最小原生依赖样本验证完整发布链 |
| 本地 Agent 工具 | `@earendil-works/pi-coding-agent` | 复用 Pi 的读写、搜索、Bash、PowerShell 工具 | 与 `pi-agent-core`、`pi-ai` 锁定一组经过验证的兼容版本 |
| PTY | `node-pty` | 交互 Shell、ANSI、vim/top、Ctrl+C、resize | 原生模块，必须验证 Electron ABI 重建和安装包内加载 |
| 终端 UI | `@xterm/xterm`、`@xterm/addon-fit` | 终端渲染、输入和自适应尺寸 | xterm.js 不是 Shell，必须连接 PTY 后端 |
| MCP stdio | `@modelcontextprotocol/client` | 桌面端连接本地 MCP 子进程 | 当前 v2 为独立 client 包；实施时按其对应版本文档接入，不混用 v1/v2 示例 [[cite:8]](#source-8) |
| 密钥保护 | Electron `safeStorage` | 加密本地 API Key、MCP Token | Windows 上主要防止其他系统用户读取，并不等于能抵御同一用户下所有恶意进程 [[cite:9]](#source-9) |

### 3.2 可选，不应第一版全部引入

| 能力 | 可选方案 | 建议 |
| --- | --- | --- |
| 主进程/preload 构建 | 保留 Vite 并增加独立构建，或评估 `electron-vite` | 优先少改现有构建；不要为了桌面壳重写前端构建体系 |
| 文件监听 | `chokidar` | 只有需要实时刷新文件树、外部修改通知时再加 |
| Git 操作 | 系统 Git + 受控命令，或 `simple-git` | diff、status、checkpoint 优先复用系统 Git；不强制引入 Git 数据库库 |
| 本地数据库 | SQLite | 当会话、审计、文件索引规模确实超过 localStorage/JSONL 后再引入 |
| 沙箱执行 | Docker、OpenHands Agent Server、自有 VM | 作为“高风险任务”的可选执行后端，不要伪装成本地 PTY 已经有沙箱 |
| E2E | Playwright Electron | 用于真实桌面窗口、终端和审批流程的端到端测试 |

---

## 4. 开源 Agent 项目的复用价值比较

以下比较针对“**在现有 Lumia Chat 上增量增加桌面与终端能力**”，不是评价项目本身的优劣。

| 项目 | 可复用方式 | 能获得的能力 | 与本项目的适配判断 |
| --- | --- | --- | --- |
| **Pi Coding Agent** | npm 工具工厂；TypeScript SDK；长期运行时可走 RPC 子进程 | 与当前 core 同体系的本地工具、会话、压缩、事件、skills、扩展、SDK/RPC [[cite:3]](#source-3) [[cite:4]](#source-4) [[cite:14]](#source-14) | **首选。** 先做工具级复用；只有需要完整独立编程会话时再使用 SDK/RPC |
| **OpenCode** | `@opencode-ai/sdk` 连接本地 server；或作为独立 sidecar | 类型安全客户端、HTTP/OpenAPI、SSE 事件、会话和项目 API；权限支持 allow/ask/deny、路径与外部目录规则 [[cite:15]](#source-15) [[cite:16]](#source-16) [[cite:10]](#source-10) | **很好的完整替代后端，次优的增量工具来源。** 若采用，应明确切换 coding engine，不要与当前 runner 同时负责同一轮对话 |
| **Cline** | `@cline/sdk`；参考桌面 sidecar、diff/checkpoint、终端和审批实现 | SDK、自定义工具、hooks、MCP、长命令、文件修改审批、检查点；桌面代码采用 Tauri + Bun sidecar [[cite:13]](#source-13) | **适合作为交互和桌面架构参考。** 直接换引擎的收益低于 Pi，但 diff/checkpoint 和后台终端设计值得借鉴 |
| **Goose** | 通过 ACP 将 Goose 作为独立 Agent 后端；MCP 扩展 | Desktop/CLI、MCP、ACP stdio、模型与工具执行、权限请求 [[cite:17]](#source-17) | **适合委托完整 Agent，不适合轻量嵌入当前 TS runner。** 采用 ACP 前应定义 Lumia 插件和会话如何映射 |
| **Aider** | Python CLI；复用 repo map、Git 工作流和 architect/editor 思路 | 仓库符号地图、依赖图排序、按 token 预算选择重要代码上下文 [[cite:18]](#source-18) | **优先借鉴算法，不建议作为第一版桌面的主要运行时。** 会额外引入 Python 分发和另一套编辑协议 |
| **OpenHands / Agent Canvas** | 独立本地后端、Docker 沙箱或远程 VM | 完整本地 Agent 栈、显式项目挂载的 Docker 执行环境、桌面预览和 npm 本地模式 [[cite:19]](#source-19) | **适合作为可选隔离执行后端。** 官方明确说明直接本地运行并不隔离 Agent；需要隔离时选 Docker/VM，而不是仅换框架 |

### 4.1 最终选型排序

1. **直接采用：Pi Coding Agent 工具层。**
2. **直接采用：node-pty + xterm.js 终端组合。**
3. **重点参考：OpenCode 的权限规则、Cline 的 diff/checkpoint 和长任务体验。**
4. **保留备选：OpenCode Server 或 Goose ACP，用于未来独立 coding engine。**
5. **保留可选：OpenHands/Docker，用于不可信项目或高风险命令的隔离执行。**
6. **暂不作为运行时：Aider；先吸收 repo map 与 Git 工作流设计。**

---

## 5. 推荐目标架构

```mermaid
flowchart LR
  subgraph Renderer["Electron Renderer：现有 React 应用"]
    UI["AIChat / AgentPanel / TerminalPanel"]
    Runner["piRunner + 现有 Lumia 插件"]
    LocalPlugin["localPlugin：本地工具的 IPC 包装"]
    Bridge["window.lumiaDesktop：窄接口"]
    UI --> Runner --> LocalPlugin --> Bridge
  end

  subgraph Main["Electron Main：权威本地运行时"]
    IPC["IPC 校验 + runId / sessionId"]
    Policy["PolicyEngine：工作区 / 审批 / 审计"]
    ToolHost["Pi Local ToolHost"]
    Process["ProcessManager：spawn / 超时 / 进程树"]
    Pty["PtyManager：node-pty"]
    Mcp["MCP stdio Manager"]
    Store["safeStorage / userData"]
    IPC --> Policy --> ToolHost
    Policy --> Process
    Policy --> Pty
    Policy --> Mcp
    Policy --> Store
  end

  Bridge <--> IPC
  ToolHost --> FS["用户选择的工作区"]
  Process --> Shell["zsh / bash / PowerShell"]
  Pty --> Shell
  Mcp --> McpServer["本地 MCP 子进程"]
```

### 5.1 核心原则

- **React 仍负责 UI 和现有 Agent 循环。**
- **主进程才拥有文件、进程、PTY 和 stdio MCP 能力。**
- **Web 版没有 `window.lumiaDesktop` 时隐藏或禁用本地插件，其他功能照常运行。**
- **所有本地写操作和命令执行都经过 PolicyEngine。**
- **模型只能看到工具结果，不直接持有系统凭据或主进程对象。**
- **本地工具与手动终端分开：** 手动终端是用户主动创建的交互会话；Agent 命令默认走结构化工具。

### 5.2 建议的代码边界

以下是建议结构，不是要求一次性全部创建：

```text
desktop/
  main.ts                  # Electron 生命周期与窗口
  preload.ts               # contextBridge，只暴露明确 API
  ipc.ts                   # IPC schema、sender 校验
  local/
    tool-host.ts           # Pi 本地工具创建与调用
    policy.ts              # 权威权限判断
    workspace.ts           # 工作区、realpath、越界检查
    process-manager.ts     # spawn、超时、取消、进程树
    pty-manager.ts         # node-pty 会话
    mcp-stdio.ts           # 本地 MCP 生命周期
    audit.ts               # 脱敏后的审计记录
src/lib/desktop/
  bridge.ts                # Web/Desktop 能力检测与类型
src/lib/agent/plugins/
  localPlugin.ts            # 接入当前插件注册表
src/components/
  TerminalPanel.tsx         # xterm.js 与人工终端交互
  ApprovalDialog.tsx        # 命令/写文件/越界审批
```

---

## 6. Pi 的两级复用方式

### 6.1 第一级：工具级复用，建议先做

Pi 当前源码公开了 `createReadOnlyTools`、`createCodingTools`，以及 `createReadTool`、`createGrepTool`、`createFindTool`、`createLsTool`、`createBashTool`、`createPowerShellTool`、`createEditTool`、`createWriteTool` 等工厂；这些工具使用 `AgentTool` 类型，与现有 core 的衔接成本最低。[[cite:3]](#source-3)

推荐流程：

1. 主进程根据当前工作区创建工具实例。
2. renderer 的 `localPlugin` 只声明当前 Agent 可用的工具和 JSON Schema。
3. 工具 `execute` 通过 IPC 请求主进程执行。
4. 主进程根据 `runId + toolCallId + workspace + permission` 再做权限判断。
5. 将符合 Pi 工具结果结构的文本、错误和 details 返回给现有 runner。
6. 输出在主进程先限制字节数、行数和持续时间，再返回模型。

这一级的优点是：

- 保留 Lumia 的知识库、学习、Live2D、产物、待办和插件体系。
- 保留现有模型配置和 `piRunner` 的预算/收尾逻辑。
- 不需要迁移会话格式。
- Web 与桌面可以共享绝大多数代码。

需要先做一个技术验证：确认所选 Pi 版本的工具元数据、执行结果均可安全跨 IPC 序列化，并验证自定义 operations/hooks 能否满足审批与审计。若不能直接满足，应写很薄的适配器，而不是复制整套工具源码。

### 6.2 第二级：完整 Coding Session，后续按需做

`createAgentSession()` 可以直接在 Node.js/Bun 中运行 Pi，负责会话、模型、工具、压缩和扩展；SDK 也允许选择工具、工作目录、持久化或内存会话。[[cite:14]](#source-14) 如果希望进程隔离，Pi 还提供长期运行的 JSONL RPC，以及 `RpcClient` 来管理子进程和事件。[[cite:4]](#source-4)

只有在需要以下能力时再启用完整 SDK：

- 独立的代码工作区会话树、分支和恢复；
- Pi 原生 compaction、skills、扩展和资源发现；
- 将 coding agent 放到单独进程，降低主进程故障影响；
- 后续支持非 Node 客户端或远程工作区。

不要一开始让同一轮对话同时经过两个 Agent loop。若启用完整 Coding Session，应通过明确的 `GeneralAgentAdapter` / `CodingAgentAdapter` 路由，由其中一个引擎负责一轮任务。

---

## 7. 终端与进程模型建议

### 7.1 两种执行通道必须区分

| 通道 | 用途 | 推荐实现 | 返回给 Agent 的内容 |
| --- | --- | --- | --- |
| 一次性命令 | 测试、构建、Git、脚本、短命令 | `spawn` 或 Pi bash/PowerShell 工具 | 命令摘要、退出码、stdout/stderr、耗时、是否超时、截断标记 |
| 交互会话 | dev server、REPL、vim、需要用户输入的程序 | node-pty + xterm.js | sessionId、状态、有限输出片段；完整终端输出留在本地缓冲区 |

不要把所有命令都塞进一个永不退出的 Shell。否则很难可靠判断一条命令何时结束、退出码是什么，以及上一条命令是否污染了下一条命令的环境。

### 7.2 ProcessManager 的最小职责

- 每次执行生成唯一 `processId / runId`。
- 明确 `cwd`，并验证其位于已授权工作区。
- 限制运行时间、输出字节数和输出行数。
- 支持用户中止，且尽量终止整个进程树，而不只是父 Shell。
- 记录退出码、信号、超时、取消和启动失败。
- 长任务转为后台会话，不阻塞 Agent 永久等待。
- 应用退出时明确处理子进程：按策略终止，或由用户明确选择保留。

### 7.3 平台 Shell

- macOS：优先用户配置的 Shell，其次 `$SHELL`，再回退到 zsh/bash。
- Windows：提供 Windows PowerShell，并可选检测 PowerShell 7；不要假设存在 Bash 或 WSL。
- WSL：如果支持，应作为独立 Shell Profile，而不是把 Windows 路径直接传给 Linux 工具。
- node-pty 在 Windows 1809+ 使用 ConPTY；仍需在目标 Windows 版本、PowerShell、中文路径和 Unicode 输出下实测。[[cite:6]](#source-6)

---

## 8. 权限、安全与撤销设计

### 8.1 建议权限矩阵

| 能力 | read | write（标准） | auto |
| --- | --- | --- | --- |
| 工作区内 read/grep/find/ls | 允许 | 允许 | 允许 |
| 工作区内 edit/write | 禁止 | 展示 diff，按次或按文件审批 | 可允许，但仍受保护路径规则约束 |
| 工作区外读取 | 禁止或按次审批 | 按次审批 | 按次审批 |
| 工作区外写入 | 禁止 | 默认禁止，显式授权后允许 | 默认仍需审批 |
| 一次性命令 | 默认禁止 | 展示命令和 cwd，按次审批 | 仅明确的低风险规则可自动放行，其余询问 |
| 交互 PTY | 用户主动创建 | 用户主动创建 | 用户主动创建，不因 auto 自动开放系统 Shell |
| 提权、防火墙、账户、系统配置 | 禁止 | 默认禁止 | 默认禁止 |
| 本地 MCP 写工具 | 按工具风险处理 | 按工具风险审批 | 不能因 MCP 来源而自动信任 |

这里的 `auto` 应理解为“**减少重复询问**”，不是“无限制执行”。

### 8.2 主进程必须做的检查

1. **工作区边界：** 使用规范化路径和 `realpath`，处理 `..`、符号链接、macOS 大小写、Windows 盘符、UNC、junction 和重解析点。
2. **审批绑定：** 审批绑定到确切的工具、参数、命令、cwd、工作区和 runId；不能用“允许一次”放行后续不同命令。
3. **默认拒绝：** 审批超时、窗口关闭、run 已取消或请求来源无法验证时拒绝。
4. **IPC 来源：** 校验 sender、frame 和窗口；远程网页、外部 iframe 不得调用本地接口。
5. **参数校验：** 在主进程用 schema 再校验一次，不信任 renderer 的 TypeScript 类型。
6. **环境变量：** 只传必要环境；日志、错误和工具结果中的 API Key、Token、Cookie 要脱敏。
7. **输出限制：** 防止命令输出、文件读取或 MCP 结果占满上下文和内存。
8. **审计：** 保存工具名、工作区、命令、审批结果、退出码和文件变更；密钥与完整敏感输出不得进入审计明文。

### 8.3 Electron 基线

Electron 官方安全清单中与本项目最相关的要求包括：

- 不给远程内容开启 Node 集成；
- 开启 context isolation 和 renderer sandbox；
- 不关闭 `webSecurity`；
- 配置 CSP；
- 限制导航和新窗口；
- 不用不可信内容调用 `shell.openExternal`；
- 验证所有 IPC 消息的 sender；
- 不把 Electron API 暴露给不可信 Web 内容。[[cite:2]](#source-2)

### 8.4 “命令黑名单”只能辅助

`rm`、`sudo` 等字符串黑名单很容易被编码、管道、脚本、别名或复合命令绕过。OpenCode 的权限文档也明确提醒：Shell 使用宿主机当前用户权限，目录推断是 best effort，更适合使用窄 allowlist，而不是试图识别所有危险命令。[[cite:10]](#source-10)

建议顺序：

1. 默认询问；
2. 对具体、可解释的只读命令建立窄 allowlist；
3. 对提权、系统修改和敏感目录执行默认拒绝；
4. 对不可信仓库使用真正的容器或 VM；
5. 不向用户宣称本地 PTY 是沙箱。node-pty 官方同样提醒，其子进程继承父进程权限。[[cite:6]](#source-6)

### 8.5 文件修改必须可恢复

至少提供：

- 修改前 diff；
- 修改后统一 diff 视图；
- 单次工具调用撤销；
- 一轮任务的变更清单；
- Git 项目中优先使用 Git 状态与补丁；
- 非 Git 目录使用本地备份或快照。

可以直接参考 Cline 的“文件修改显示 diff、checkpoint 和撤销”交互，但底层实现应接入 Lumia 当前产物与工具事件，而不是复制其 UI 状态体系。[[cite:13]](#source-13)

---

## 9. MCP 的桌面化方式

当前浏览器 MCP 客户端只支持 HTTP/SSE，这是合理的 Web 限制，不需要删除。

建议桌面版采用双通道：

- **远程 MCP：** 继续复用现有 `mcp/client.ts`。
- **本地 stdio MCP：** 在 Electron 主进程通过官方 Client SDK 启动和连接子进程。

需要补充的桌面配置字段：

```text
transport: "stdio"
command: string
args: string[]
cwd?: string
env?: Record<string, string>
enabled: boolean
```

安全要求：

- 不允许模型自行修改 MCP 启动命令和环境变量。
- 新 MCP 服务先由用户确认来源、命令和权限。
- MCP 工具仍需进入 Lumia 的风险元数据、审批和审计体系。
- `npx -y` 这类会自动下载代码的启动方式应明确提示，不宜静默开启。
- 不直接把 `process.env` 全量传给 MCP 子进程。
- 服务崩溃、重启、工具列表变化都应产生可见状态。

如果后续采用 Pi 完整 Coding Session，可评估其 `createMcpExtension()`；但第一阶段没必要为了 stdio MCP 重写当前浏览器 MCP 路径。[[cite:14]](#source-14)

---

## 10. 跨平台打包与发布注意事项

### 10.1 原生模块

`node-pty` 是原生模块，必须验证：

- Electron 开发环境与安装包内都能加载；
- macOS arm64 / x64 和 Windows x64 的目标架构正确；
- 原生依赖被正确 unpack，不被 asar 打包方式破坏；
- 升级 Electron 后重新构建和运行终端测试；
- 构建机依赖只影响构建，不要求最终用户安装 Visual Studio 或 Xcode。

node-pty 官方说明其构建涉及 Python/C++ 工具链，并支持 Node/Electron；因此“开发机跑通”不能替代“打包后跑通”。[[cite:6]](#source-6)

### 10.2 签名与系统权限

- macOS：准备 Developer ID 签名和 notarization；`safeStorage` 的一致行为也要求有效且一致的应用签名。[[cite:9]](#source-9)
- Windows：准备 Authenticode 签名，降低 SmartScreen 和供应链风险。
- 应用默认不请求管理员/root 权限。
- 自动更新应放在核心执行链稳定之后，且更新包必须签名校验。

### 10.3 运行时兼容验证

当前项目包含 PixiJS、Live2D、音频和自定义资源协议。Electron 的 Chromium 环境有利于保持与现有 Web 版一致；若未来改 Tauri，必须额外验证 WKWebView/WebView2 下的 WebGL、Live2D、音频、CSP、资源协议和跨域行为。[[cite:11]](#source-11)

---

## 11. 分阶段实施顺序

### 阶段 0：最小技术验证

先验证以下四件事，避免大规模改目录后才发现发布链不通：

1. Electron 能加载当前 React 页面，Live2D、模型流式响应和设置页正常。
2. 主进程能创建一个受控工作区，并执行 Pi 的只读工具。
3. macOS 与 Windows 各完成一次“开发环境 + 打包后”的 node-pty 终端验证。
4. 验证 Pi 工具经 IPC 的序列化、错误传递、取消和版本兼容性。

**退出条件：** 最小安装包能打开工作区、读文件、创建人工终端，且 renderer 无 Node 集成。

### 阶段 1：桌面只读 Agent

- 工作区选择与授权；
- `read / grep / find / ls`；
- 文件树、文件详情、读取范围与输出截断；
- Web/Desktop 能力检测；
- 主进程 IPC 校验和基础审计。

这一阶段已经能让 Agent 阅读本地项目并回答，但不能修改或执行。

### 阶段 2：受控写入与一次性命令

- `edit / write` 与 diff/备份；
- bash/PowerShell 工具；
- 审批对话框、按次授权、低风险规则；
- 超时、取消、进程树终止、输出截断；
- 工具审计和任务变更摘要。

完成后即具备可用的“本地编程 Agent”闭环。

### 阶段 3：完整交互终端与长任务

- xterm.js + node-pty；
- 多终端标签、resize、Ctrl+C、清理会话；
- dev server 等后台任务；
- Agent 读取指定后台会话的新输出；
- 人工输入与 Agent 输入在 UI 上明确区分。

### 阶段 4：本地 stdio MCP 与独立 Coding Session

- 官方 MCP Client SDK；
- 本地 MCP 服务启停、状态、工具风险与审批；
- 根据真实需求选择 Pi `createAgentSession` 或 `RpcClient`；
- 如确有不可信项目需求，再增加 Docker/OpenHands/VM 执行提供者。

### 阶段 5：正式发布

- macOS / Windows CI；
- 原生依赖和安装包测试；
- 签名、notarization、升级与回滚策略；
- 崩溃日志和隐私友好的本地诊断导出。

---

## 12. 验收标准

### 12.1 功能

- 同一个安装包内可完成选择项目、读代码、修改代码、运行测试、查看 diff、终止任务。
- macOS 的 zsh/bash 与 Windows PowerShell 均通过基本命令测试。
- 支持中文、空格、emoji 路径，支持 ANSI 颜色和交互输入。
- 长任务可转后台，输出有界，关闭应用不会遗留未说明的子进程。
- Web 版仍可使用，缺少桌面桥时不加载本地能力。

### 12.2 安全

- 直接伪造 renderer IPC 也无法绕过 read 模式写入或执行。
- 审批框展示真实命令、真实 cwd、目标路径和影响范围。
- 审批超时和任务取消默认拒绝。
- 工作区越界、符号链接跳出、Windows junction 跳出有测试。
- 日志和模型上下文不泄露 API Key、MCP Token、Cookie。
- 远程网页、外部链接和 iframe 无法调用本地工具。

### 12.3 可靠性

- 命令启动失败、非零退出、超时、用户取消是四种不同状态。
- 大输出不会卡死 UI，也不会无限进入模型上下文。
- 文件修改失败不会把部分内容误报为成功。
- 中断 Agent 后，相关进程与等待中的审批都能收尾。
- Electron 升级、Pi 包升级和 node-pty 升级都有跨平台回归测试。

---

## 13. 主要风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Pi 包之间版本不匹配 | 类型、工具结果或事件协议出现偏差 | 锁定兼容版本组；将工具桥接作为独立 PoC；升级时跑契约测试 |
| node-pty 原生构建/打包失败 | 开发环境可用但用户安装包不可用 | 阶段 0 就验证真实安装包；按平台/架构构建 |
| renderer 权限过大 | XSS 或恶意远程内容演变为本机命令执行 | 主进程最小 API、sandbox、contextIsolation、CSP、sender 校验 |
| Shell 自动放行过宽 | 数据删除、密钥泄露、系统修改 | 默认 ask、窄 allowlist、保护路径、真正沙箱用于不可信任务 |
| 两套 Agent 引擎状态分裂 | 会话、插件、审批和 token 统计互相不一致 | 第一版只做工具级复用；完整 SDK 通过明确 adapter 路由 |
| 长任务输出失控 | UI 卡顿、内存和 token 膨胀 | 环形缓冲、分页读取、截断、增量事件和持久化摘要 |
| Tauri 过早引入 | 同时承担 Rust、sidecar 和 WebView 差异 | 第一版 Electron；Tauri 作为独立评估项 |

---

## 14. 最终建议

**最稳妥的路线不是“选一个更大的 Agent 框架替换当前项目”，而是“给现有 Agent 增加一个受控的本地执行层”。**

建议正式技术方案定为：

> **Electron 主进程承载本地能力；当前 piRunner 继续负责通用 Agent；Pi Coding Agent 提供本地工具实现；PolicyEngine 在主进程统一处理权限；node-pty + xterm.js 只负责人工和交互式终端；MCP stdio 由主进程管理。**

OpenCode、Cline、Goose、Aider、OpenHands 都有可借鉴之处，但第一版没有必要同时引入。后续若出现“完整独立代码会话”或“强隔离执行”的明确需求，再分别评估 OpenCode/Goose ACP 和 OpenHands/Docker，能避免现在就把架构做重。

---

## Sources

<a id="source-1"></a>[cite:1] [Electron Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model)  
<a id="source-2"></a>[cite:2] [Electron Security](https://www.electronjs.org/docs/latest/tutorial/security)  
<a id="source-3"></a>[cite:3] [Pi Coding Agent 工具定义与工厂](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/index.ts)  
<a id="source-4"></a>[cite:4] [Pi CLI / JSON / RPC Integration](https://docs.pi.dev/latest/cli-integration)  
<a id="source-5"></a>[cite:5] [Node.js Child Process / spawn](https://nodejs.org/api/child_process.html)  
<a id="source-6"></a>[cite:6] [node-pty README、平台支持与安全说明](https://www.npmjs.com/package/node-pty)  
<a id="source-7"></a>[cite:7] [xterm.js](https://www.npmjs.com/package/@xterm/xterm)  
<a id="source-8"></a>[cite:8] [MCP TypeScript Client SDK v2](https://www.npmjs.com/package/@modelcontextprotocol/client)  
<a id="source-9"></a>[cite:9] [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)  
<a id="source-10"></a>[cite:10] [OpenCode Permissions](https://opencode.ai/docs/permissions/)  
<a id="source-11"></a>[cite:11] [Tauri Process Model](https://tauri.app/concept/process-model/)  
<a id="source-12"></a>[cite:12] [Tauri：Node.js as a Sidecar](https://tauri.app/learn/sidecar-nodejs/)  
<a id="source-13"></a>[cite:13] [Cline 开源仓库与 SDK/Desktop 架构说明](https://github.com/cline/cline)  
<a id="source-14"></a>[cite:14] [Pi Coding Agent SDK](https://docs.pi.dev/latest/sdk)  
<a id="source-15"></a>[cite:15] [OpenCode TypeScript SDK](https://opencode.ai/docs/sdk/)  
<a id="source-16"></a>[cite:16] [OpenCode Server](https://opencode.ai/docs/server/)  
<a id="source-17"></a>[cite:17] [Goose 架构、MCP 与 ACP](https://block.github.io/goose/docs/goose-architecture/)  
<a id="source-18"></a>[cite:18] [Aider Repository Map](https://aider.chat/docs/repomap.html)  
<a id="source-19"></a>[cite:19] [OpenHands Agent Canvas Setup 与隔离说明](https://docs.openhands.dev/openhands/usage/agent-canvas/setup)
