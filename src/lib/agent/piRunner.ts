/**
 * pi-agent-core 运行器：一次用户提问 = 一个 Agent 运行（可多轮工具循环）。
 *
 * 职责边界：
 * - 只负责「组装 Agent + 订阅事件 + 中断/轮次预算」，不碰 React state
 * - 把 pi 的事件翻译成 AIChat 需要的回调（token 流 / 工具卡 / 产物）
 * - 出错不抛给 UI：错误以 errorMessage 形式带回，交由调用方决定是否回退旧通道
 */
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AIChatConfig } from "../types";
import type { Artifact } from "../artifacts";
import {
  createPiStreamFn,
  looksLikeToolsUnsupported,
  toPiModel,
} from "./piLlm";
import { createAgentTools, guardTool } from "./piTools";
import type { ToolContext } from "./piTools";
import type { ExecutionPolicy } from "./orchestrator/policy";
import { decideLadder, decideRuntimeDepth, withDepth } from "./orchestrator/policy";
import type { DepthTransition, RuntimeState } from "./orchestrator/policy";
import { looksEmptyResult } from "./orchestrator/shadow";
import type { FinalizeLadder, FinalizeReason } from "./orchestrator/types";
import { fitMessages, messagesChars, type FitTrace } from "../contextMode";
import { logContextDiagnostic } from "../context/diagnostics";

/**
 * 工具/轮次预算：按模式放宽。
 * 旧值（6 轮 / 12 次工具）在「搜索 → 读页 → 再搜 → 写产物」的真研究链路里
 * 很容易中途被截断，表现为「查一半自己停了」。
 */
const BUDGET = {
  fast: { turns: 5, calls: 8 },
  auto: { turns: 10, calls: 20 },
  deep: { turns: 16, calls: 36 },
} as const;

/** 解析后的运行上限（policy 存在时优先，缺省走旧 BUDGET，保证等价与回滚） */
export interface RunLimits {
  turnLimit: number;
  callLimit: number;
  /** 单轮工具上限；0 = 不限 */
  callsPerTurn: number;
  maxRequestChars: number;
  finalizeTurnsBefore: number;
  finalizeCallsBefore: number;
  /** token 软预算（0 = 不启用，回滚路径即 0） */
  softTokens: number;
  /** token 硬预算（0 = 不启用） */
  hardTokens: number;
  /** 收尾轮允许保留的工具（D3 = write_artifact） */
  finalizeTools: string[];
}

/** 纯函数：policy 存在时按深度预算；缺省走旧 BUDGET（P4 回滚路径，等价旧的 auto 档） */
export function resolveRunLimits(input: {
  policy?: ExecutionPolicy;
  maxTurns?: number;
  maxToolCalls?: number;
  contextMaxChars?: number;
}): RunLimits {
  const legacy = BUDGET.auto;
  return {
    turnLimit: input.maxTurns ?? input.policy?.budget.turns ?? legacy.turns,
    callLimit: input.maxToolCalls ?? input.policy?.budget.toolCalls ?? legacy.calls,
    callsPerTurn: input.policy?.budget.callsPerTurn ?? 0,
    maxRequestChars:
      input.contextMaxChars ??
      input.policy?.context.maxRequestChars ??
      60_000,
    finalizeTurnsBefore: input.policy?.finalize.turnsBefore ?? 2,
    finalizeCallsBefore: input.policy?.finalize.callsBefore ?? 4,
    softTokens: input.policy?.budget.softTokens ?? 0,
    hardTokens: input.policy?.budget.hardTokens ?? 0,
    finalizeTools: input.policy?.finalize.tools ?? [],
  };
}

/** 累计 token 用量（含服务端 prompt cache 命中量） */
export interface TokenUsage {
  input: number;
  output: number;
  /** 服务端 prompt cache 命中（DeepSeek/Anthropic 等会返回） */
  cacheRead: number;
  totalTokens: number;
}

export interface AgentHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ToolStartInfo {
  toolCallId: string;
  toolName: string;
  args: unknown;
}

export interface ToolEndInfo {
  toolCallId: string;
  toolName: string;
  isError: boolean;
  durationMs?: number;
  result?: unknown;
}

export interface RunAgentOptions {
  cfg: AIChatConfig;
  /** 组装好的 system 提示词（assembleSystem 输出） */
  systemPrompt: string;
  history: AgentHistoryMessage[];
  userText: string;
  toolContext: Omit<ToolContext, "onArtifact" | "msgIdx">;
  signal: AbortSignal;
  maxTurns?: number;
  /** 工具调用上限（默认按模式：fast 8 / auto 20 / deep 36） */
  maxToolCalls?: number;
  /** 执行策略（P2）：存在时接管预算 / 上下文 / 收尾阈值；缺省走旧 BUDGET */
  policy?: ExecutionPolicy;
  /** context-mode 字符预算（默认 60k ≈ 30k tokens；policy 存在时读 policy） */
  contextMaxChars?: number;
  /** 流式正文（每轮 assistant 消息的当前完整文本） */
  onToken?: (text: string) => void;
  /** 流式思考全文（纯展示，不进入 content / 消息 / 上下文） */
  onThinking?: (text: string) => void;
  /** pi agent_start：一次 Agent 运行开始 */
  onAgentStart?: () => void;
  /** pi turn_start：新一轮模型调用开始 */
  onTurnStart?: () => void;
  /** pi message_start 且 role=assistant：assistant 消息开始（早于任何 delta） */
  onAssistantMessageStart?: () => void;
  /** assistant thinking_start：思考块开始（早于 thinking_delta） */
  onThinkingStart?: () => void;
  /** assistant text_start：正文块开始（早于 text_delta） */
  onStreamStart?: () => void;
  onToolStart?: (info: ToolStartInfo) => void;
  onToolEnd?: (info: ToolEndInfo) => void;
  onArtifact?: (artifact: Artifact) => void;
  /** 每轮更新累计 token 用量（powerline 状态栏 / 缓存命中展示） */
  onUsage?: (usage: TokenUsage) => void;
}

export interface RunAgentResult {
  /** 最终 assistant 正文（最后一轮） */
  content: string;
  /** 服务端明确不支持 tools（调用方应回退旧的 [TAG:] 通道） */
  toolsUnsupported: boolean;
  errorMessage?: string;
  aborted: boolean;
  turns: number;
  toolCalls: number;
  usage: TokenUsage;
  /** 上下文装配诊断：历史规模 + 每轮裁剪累计（只含计数） */
  contextTrace: RunContextTrace;
  /** P3：本次运行实际触发的收尾阶梯与原因（未触发则为 undefined = completed） */
  finalize?: {
    ladder: FinalizeLadder;
    reason: FinalizeReason;
    atTurn: number;
    atCalls: number;
  };
  /** P3：运行中深度迁移链（升级/降级） */
  transitions?: DepthTransition[];
  /** P3：运行结束时的实际深度 */
  depth?: string;
}

/** 一次运行的上下文统计（不记录正文，可安全写入轮次日志/控制台） */
export interface RunContextTrace {
  /** 初始 history 条数 / 字符数 */
  historyMessages: number;
  historyChars: number;
  /** 每次模型请求前执行的裁剪次数（= 请求轮数） */
  requests: number;
  /** 触发裁剪的请求次数 */
  trims: number;
  droppedMessages: number;
  droppedChars: number;
  /** 最近一次请求的摘要字符数 */
  summaryChars: number;
  maxRequestChars: number;
  truncated: boolean;
}

function extractText(message: AssistantMessage): string {
  return message.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

/** 模型自述「信息不足」类表述：作为运行中加深信号 */
const UNCERTAIN_RE = /信息不足|无法确定|不确定|没有找到|无法获取/;
/** 工具失败里属于「配置/权限」而非「这条路该更深」的原因 */
const CONFIG_ERROR_RE = /未配置|未设置|缺少|没有权限|无权限|API ?Key|token/i;

function safeText(value: unknown): string {
  try {
    return JSON.stringify(value ?? "").slice(0, 400);
  } catch {
    return String(value).slice(0, 400);
  }
}

/** 取思考全文（只给展示层用，绝不并入 content） */
function extractThinking(message: AssistantMessage): string {
  return message.content
    .map((block) => (block.type === "thinking" ? block.thinking : ""))
    .join("");
}

function toAgentMessages(history: AgentHistoryMessage[]): AgentMessage[] {
  const out: { role: "user" | "assistant"; content: string; timestamp: number }[] =
    [];
  for (const m of history) {
    const content = (m.content || "").trim();
    if (!content) continue;
    const last = out[out.length - 1];
    // 角色必须交替：连续同角色合并（上一轮失败后用户重发会产生连续 user，
    // 部分 provider（如 deepseek-reasoner）会直接拒绝这种 transcript）
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${content}`;
      continue;
    }
    out.push({ role: m.role, content, timestamp: Date.now() });
  }
  return out as AgentMessage[];
}

/** 写操作类工具：只读权限下统一拦截（名字必须与插件注册表一致） */
export const WRITE_TOOLS = new Set([
  "kb_save",
  "kb_delete",
  "write_artifact",
  "delete_artifact",
  "todo_add",
  "todo_done",
  "todo_remove",
  "todo_clear",
  "anki_add_cards",
  "study_add_subject",
  "study_add_nodes",
  "study_mark",
  "study_teach",
  "study_practice",
  "plugin_forge_create",
  "plugin_forge_delete",
]);

/** 联网类工具：L1 收敛阶段撤下（与插件注册名保持一致） */
export const WEB_TOOL_NAMES = new Set([
  "web_search",
  "fetch_page",
  "open_webpage",
  "generate_article",
]);

/** L3 结构化兜底提示词（单测直接断言文案，避免依赖模型输出） */
export const FINALIZE_STRUCTURED_TEXT =
  "【收尾·结构化】上一轮没有产出正文。请立即用「结论 / 依据 / 缺口」三段输出：结论一句话；依据列已确认的事实与来源；缺口说明还缺什么、建议用户下一步怎么做。不要再调用任何工具。";

/** 运行一次 Agent（含工具循环）。永不抛错。 */
export async function runAgentTurn(
  opts: RunAgentOptions,
): Promise<RunAgentResult> {
  const {
    cfg,
    systemPrompt,
    history,
    userText,
    toolContext,
    signal,
    maxTurns,
    maxToolCalls,
    policy,
    contextMaxChars,
    onToken,
    onToolStart,
    onThinking,
    onAgentStart,
    onTurnStart,
    onAssistantMessageStart,
    onThinkingStart,
    onStreamStart,
    onToolEnd,
    onArtifact,
    onUsage,
  } = opts;

  let limits = resolveRunLimits({
    policy,
    maxTurns,
    maxToolCalls,
    contextMaxChars,
  });
  /** P3：运行中可能升级/降级，policy 与 limits 随之重算 */
  let currentPolicy = policy;
  /** 深度状态机（升级次数 / 冷却 / 收缩次数） */
  let reviewState: RuntimeState = {
    depth: policy?.depth ?? "D1",
    upgrades: 0,
    downgrades: 0,
    lastUpgradeTurn: -99,
  };
  const transitions: DepthTransition[] = [];
  /** 本轮信号（finishTurn 后清零） */
  let turnEmptyResult = false;
  let turnUncertain = false;
  let turnContextTrimmed = false;
  let toolErrorStreak = 0;
  let toolErrorIsConfig = false;
  const followUp = /继续|接着|还有吗|再查|再搜/.test(userText);
  /** 已触发「收尾」：下一轮不再提供工具，强制模型用文字总结 */
  let stage: 0 | 1 | 2 | 3 = 0;
  let finalizeInfo: RunAgentResult["finalize"];
  /** 收尾轮是否已经用掉唯一一次产物落盘 */
  let finalizeToolUsed = false;
  const setFinalize = (ladder: FinalizeLadder, reason: FinalizeReason) => {
    finalizeInfo = { ladder, reason, atTurn: turnCount, atCalls: toolCallCount };
  };
  const usage: TokenUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    totalTokens: 0,
  };
  /** 上下文诊断：累计每次模型请求前的裁剪计数（只含计数，不含正文） */
  const contextTrace: RunContextTrace = {
    historyMessages: history.length,
    historyChars: messagesChars(
      history.map((m) => ({ role: m.role, content: m.content })),
    ),
    requests: 0,
    trims: 0,
    droppedMessages: 0,
    droppedChars: 0,
    summaryChars: 0,
    maxRequestChars: limits.maxRequestChars,
    truncated: false,
  };

  let toolsUnsupported = false;
  /** 每次构建都读最新注册表：AI 自建插件（forge）创建后可立即生效 */
  const buildTools = () =>
    createAgentTools({
      ...toolContext,
      onArtifact: (artifact) => onArtifact?.(artifact),
    });
  const tools = buildTools();
  /** 按收尾阶段收缩工具集：L1 去联网/MCP，L2 只留收尾产物（D3），L3 全禁 */
  const stageTools = () => {
    if (stage === 0) return buildTools();
    if (stage === 1) {
      return buildTools().filter(
        (t) => !WEB_TOOL_NAMES.has(t.name) && !t.name.startsWith("mcp_"),
      );
    }
    if (stage === 2 && limits.finalizeTools.length > 0) {
      return buildTools().filter((t) => limits.finalizeTools.includes(t.name));
    }
    return [];
  };
  const streamFn = createPiStreamFn(
    () => ({ endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model }),
    {
      onToolsUnsupported: () => {
        toolsUnsupported = true;
      },
    },
  );

  let turnCount = 0;
  let toolCallCount = 0;
  /** 本轮（turn）内的工具调用数：仅在 policy.callsPerTurn > 0 时生效 */
  let turnCallCount = 0;
  let content = "";
  let errorMessage: string | undefined;

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model: toPiModel(cfg),
      messages: toAgentMessages(history),
      tools,
    },
    streamFn,
    sessionId: toolContext.sessionId,
    toolExecution: "sequential",
    identity: { attribution: null },
    /** context-mode：每次请求前按字符预算裁剪 transcript（保留 system 指令与最近对话） */
    transformContext: async (messages) => {
      let trace: FitTrace | undefined;
      const fitted = fitMessages(
        messages,
        limits.maxRequestChars,
        Date.now(),
        (result) => {
          trace = result;
        },
      );
      contextTrace.requests += 1;
      contextTrace.maxRequestChars = limits.maxRequestChars;
      if (trace?.truncated) {
        turnContextTrimmed = true;
        contextTrace.truncated = true;
        contextTrace.trims += 1;
        // 单次请求的丢弃量取最大值：不同轮次从同一份 transcript 裁剪，不是累加关系
        contextTrace.droppedMessages = Math.max(
          contextTrace.droppedMessages,
          trace.dropped,
        );
        contextTrace.droppedChars = Math.max(
          contextTrace.droppedChars,
          trace.droppedChars,
        );
        contextTrace.summaryChars = trace.summaryChars;
        logContextDiagnostic("context.trim", {
          request: contextTrace.requests,
          limit: trace.limit,
          total: trace.total,
          kept: trace.kept,
          dropped: trace.dropped,
          droppedChars: trace.droppedChars,
          summaryChars: trace.summaryChars,
          systemKept: trace.systemKept,
          toolResultsKept: trace.toolResultsKept,
        });
      }
      return fitted;
    },
    /**
     * P3 收尾阶梯：L1 收敛（撤联网/MCP）→ L2 总结（工具只留产物）→ L3 结构化兜底。
     * 每轮进入前用纯函数 decideLadder 判定，避免多层分支散落在钩子里。
     */
    prepareNextTurn: () => {
      const action = decideLadder(
        {
          stage,
          contentEmpty: !content.trim(),
          tokens: usage.totalTokens,
          turn: turnCount,
          toolCalls: toolCallCount,
        },
        limits,
      );
      if (action.kind === "end") return undefined; // 由 finishTurn 结束
      if (action.kind === "converge") {
        stage = 1;
        setFinalize(action.ladder, action.reason);
        return {
          messages: [
            {
              role: "system",
              content: `【收敛】已接近本轮预算（${usage.totalTokens} tokens）。请优先直接回答，不再发起联网或 MCP 调用；确有必要时只使用本地知识库工具。`,
              timestamp: Date.now(),
            } as AgentMessage,
          ],
        };
      }
      if (action.kind === "summarize") {
        stage = 2;
        setFinalize(action.ladder, action.reason);
        return {
          messages: [
            {
              role: "system",
              content: `【收尾】工具预算即将用尽（已用 ${turnCount} 轮 / ${toolCallCount} 次工具调用）。请立刻基于已获得的信息给出完整最终回答，不要再调用工具；若信息不足，请明确说明还缺什么，并给出已确认的结论。`,
              timestamp: Date.now(),
            } as AgentMessage,
          ],
        };
      }
      if (action.kind === "structured") {
        stage = 3;
        if (finalizeInfo) {
          finalizeInfo = { ...finalizeInfo, ladder: "L3" };
        } else {
          setFinalize("L3", action.reason);
        }
        return {
          messages: [
            {
              role: "system",
              content: FINALIZE_STRUCTURED_TEXT,
              timestamp: Date.now(),
            } as AgentMessage,
          ],
        };
      }
      return undefined;
    },
    /**
     * 每次发给模型前对比工具集：数量或名字变了就换新数组。
     * 典型场景：本轮调用 plugin_forge_create 后，下一轮模型就能直接调用新工具；
     * 收尾阶段按阶梯收缩工具（D3 保留一次 write_artifact）。
     */
    prepareRequest: (request) => {
      const prev = request.context.tools || [];
      const next = stageTools();
      const prevNames = prev
        .map((t) => t.name)
        .sort()
        .join("|");
      const nextNames = next
        .map((t) => t.name)
        .sort()
        .join("|");
      if (prevNames === nextNames) return undefined;
      return { context: { ...request.context, tools: next } };
    },
    beforeToolCall: async ({ toolCall }) => {
      toolCallCount += 1;
      turnCallCount += 1;
      if (stage >= 3) {
        return { block: true, reason: "已进入结构化收尾，不再调用任何工具。" };
      }
      if (stage === 2 && limits.finalizeTools.length > 0) {
        if (!limits.finalizeTools.includes(toolCall.name)) {
          return { block: true, reason: "收尾阶段不再执行工具，请直接给出最终回答。" };
        }
        if (finalizeToolUsed) {
          return {
            block: true,
            reason: "收尾阶段只允许一次产物落盘，请直接给出最终回答。",
          };
        }
        finalizeToolUsed = true;
      }
      if (limits.callsPerTurn > 0 && turnCallCount > limits.callsPerTurn) {
        return {
          block: true,
          reason: `单轮工具调用已达上限（${limits.callsPerTurn} 次），请先基于已有信息回答，下一轮再继续。`,
        };
      }
      if (toolCallCount > limits.callLimit) {
        // 不 terminate：让本轮回传错误给模型，下一轮由 prepareNextTurn 强制收尾
        return {
          block: true,
          reason: `工具调用已达上限（${limits.callLimit} 次），请立即基于已有信息回答，不要再调用工具。`,
        };
      }
      // 统一守卫：联网开关 / Fast 模式 / 插件自定义可用性（如 Notion 未配置）
      if (toolContext.permission === "read" && WRITE_TOOLS.has(toolCall.name)) {
        return {
          block: true,
          reason:
            "当前为只读权限：写操作已被禁用。请告知用户用「/ → 权限」切到标准或自动。",
        };
      }
      const blocked = guardTool(toolCall.name, toolContext);
      if (blocked) return { block: true, reason: blocked };
      return undefined;
    },
    finishTurn: () => {
      turnCount += 1;
      const callsThisTurn = turnCallCount;
      turnCallCount = 0;
      // P3：运行中升级/降级（只在未进入收尾时判定，避免与阶梯收尾互相打架）
      if (currentPolicy && stage === 0 && !finalizeInfo) {
        const action = decideRuntimeDepth(reviewState, {
          turn: turnCount,
          tokens: usage.totalTokens,
          emptyResult: turnEmptyResult,
          toolErrorStreak,
          toolErrorIsConfig,
          uncertain: turnUncertain,
          contextTrimmed: turnContextTrimmed,
          followUp,
          noNewInfo: callsThisTurn === 0 && !!content.trim(),
          toolUnavailable:
            toolsUnsupported ||
            (!!errorMessage && looksLikeToolsUnsupported(400, errorMessage)),
        });
        if (action.kind !== "hold") {
          const from = reviewState.depth;
          currentPolicy = withDepth(currentPolicy, action.to);
          limits = resolveRunLimits({
            policy: currentPolicy,
            maxTurns,
            maxToolCalls,
            contextMaxChars,
          });
          const up = action.kind === "upgrade";
          reviewState = {
            depth: action.to,
            upgrades: reviewState.upgrades + (up ? 1 : 0),
            downgrades: reviewState.downgrades + (up ? 0 : 1),
            lastUpgradeTurn: up ? turnCount : reviewState.lastUpgradeTurn,
          };
          transitions.push({
            atTurn: turnCount,
            from,
            to: action.to,
            direction: up ? "up" : "down",
            reason: action.reason,
          });
        }
      }
      turnEmptyResult = false;
      turnUncertain = false;
      turnContextTrimmed = false;
      const action = decideLadder(
        {
          stage,
          contentEmpty: !content.trim(),
          tokens: usage.totalTokens,
          turn: turnCount,
          toolCalls: toolCallCount,
        },
        limits,
      );
      if (action.kind === "end") {
        if (finalizeInfo) {
          finalizeInfo = { ...finalizeInfo, ladder: action.ladder };
        } else {
          setFinalize(action.ladder, action.reason);
        }
        return { action: "end" };
      }
      if (turnCount >= limits.turnLimit) {
        if (!finalizeInfo) setFinalize("L4", "budgetTurns");
        return { action: "end" };
      }
      return undefined;
    },
  });

  const onAbort = () => agent.abort();
  if (signal.aborted) {
    return {
      content: "",
      toolsUnsupported: false,
      aborted: true,
      turns: 0,
      toolCalls: 0,
      usage,
      contextTrace,
    };
  }
  signal.addEventListener("abort", onAbort, { once: true });

  const unsubscribe = agent.subscribe((event: AgentEvent) => {
    switch (event.type) {
      case "agent_start":
        onAgentStart?.();
        break;
      case "turn_start":
        onTurnStart?.();
        break;
      case "message_start":
        // 工具结果/用户消息的 message_start 不是 assistant 生成开始；只转发 assistant
        if (event.message.role === "assistant") onAssistantMessageStart?.();
        break;
      case "message_update": {
        const ev = event.assistantMessageEvent;
        if (ev.type === "thinking_start") {
          onThinkingStart?.();
        } else if (ev.type === "text_start") {
          onStreamStart?.();
        } else if (ev.type === "text_delta") {
          content = extractText(ev.partial);
          onToken?.(content);
        } else if (ev.type === "thinking_delta") {
          // 只做透传：思考不参与 content、不进消息，供展示层折叠显示
          onThinking?.(extractThinking(ev.partial));
        }
        break;
      }
      case "message_end": {
        if (event.message.role === "assistant") {
          const msg = event.message as AssistantMessage;
          const text = extractText(msg);
          if (text) {
            content = text;
            onToken?.(content);
            // 模型自述信息不足 → 运行中加深信号
            if (UNCERTAIN_RE.test(text)) turnUncertain = true;
          }
          if (msg.stopReason === "error" && msg.errorMessage) {
            errorMessage = msg.errorMessage;
          }
          // pi-ai 已把各家的 usage 归一化（含 cacheRead = 服务端 prompt cache 命中）
          const u = msg.usage;
          if (u) {
            usage.input += u.input || 0;
            usage.output += u.output || 0;
            usage.cacheRead += u.cacheRead || 0;
            usage.totalTokens += u.totalTokens || 0;
            onUsage?.({ ...usage });
          }
        }
        break;
      }
      case "tool_execution_start":
        onToolStart?.({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        });
        break;
      case "tool_execution_end": {
        if (event.isError) {
          toolErrorStreak += 1;
          const text = safeText(event.result);
          if (CONFIG_ERROR_RE.test(text)) toolErrorIsConfig = true;
        } else {
          toolErrorStreak = 0;
          if (looksEmptyResult(event.result)) turnEmptyResult = true;
        }
        onToolEnd?.({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          durationMs: event.durationMs,
          result: event.result,
        });
        break;
      }
      default:
        break;
    }
  });

  try {
    await agent.prompt(userText);
    await agent.waitForIdle();
  } catch (e: unknown) {
    errorMessage = e instanceof Error ? e.message : String(e);
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubscribe();
  }

  // 最终正文：取最后一条「有文本」的 assistant（工具轮可能只有 tool_calls、没有正文）
  const finalMessages = agent.state.messages;
  for (let i = finalMessages.length - 1; i >= 0; i -= 1) {
    const m = finalMessages[i];
    if (m.role !== "assistant") continue;
    const text = extractText(m as AssistantMessage).trim();
    if (text) {
      content = text;
      break;
    }
  }
  // 兜底：执行过工具但没有正文（被预算截断/空回复）→ 明确告知，而不是静默停止
  if (
    !content.trim() &&
    toolCallCount > 0 &&
    !errorMessage &&
    !signal.aborted
  ) {
    content =
      "工具已经执行完，但模型这次没有生成总结。回复「继续」，我就基于刚才的结果接着说。";
  }
  if (!errorMessage && agent.state.errorMessage) {
    errorMessage = agent.state.errorMessage;
  }

  logContextDiagnostic("context.agent.run", {
    ...contextTrace,
    turns: turnCount,
    toolCalls: toolCallCount,
    aborted: signal.aborted,
    failed: !!errorMessage,
  });

  return {
    content,
    toolsUnsupported:
      toolsUnsupported ||
      (!!errorMessage && looksLikeToolsUnsupported(400, errorMessage)),
    errorMessage,
    aborted: signal.aborted,
    turns: turnCount,
    toolCalls: toolCallCount,
    usage,
    contextTrace,
    finalize: finalizeInfo,
    transitions,
    depth: currentPolicy?.depth,
  };
}
