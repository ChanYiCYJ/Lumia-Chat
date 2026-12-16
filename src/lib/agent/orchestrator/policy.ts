/**
 * 执行策略（P2）：把「预算 + 工具权限 + 联网决策」收敛成一个对象
 * ------------------------------------------------------------------
 * 目标：行为与旧三档**完全等价**（预算数值、工具下发、联网判定、收尾阈值都不变），
 * 只是决策来源从「散落在 piRunner / 插件里的 mode 分支」改为统一的 ExecutionPolicy。
 * 回滚：`kimo_orchestrator_v2 = "0"` 时不生成 policy，piRunner 与插件走旧路径。
 * 设计见 docs/agent-modes-redesign.md §3、§6、§4.5。
 */
import { classifyInput } from "./classify";
import type { Depth } from "./types";

/** 与旧 UI 一致的档位（P2 保留，P4 再删） */
export type ModeCompat = "fast" | "auto" | "deep";

/** 联网深度：shallow=默认来源数 / deep=加量（对应旧 webPlugin 的 mode==="deep"） */
export type WebDepth = "shallow" | "deep";

export type WebReason =
  | "infoNeed"
  | "localAnswerable"
  | "noNeed"
  | "userOptOut"
  | "enoughMaterial"
  | "unavailable"
  | "toolUnavailable"
  | "budgetFrozen";

/** 插件可见的工具策略（替代插件里直接读 ctx.mode 的分支） */
export interface ToolPolicyView {
  /** 是否允许联网工具（决定是否下发 + guard 拦截） */
  webEnabled: boolean;
  webDepth: WebDepth;
  /** 是否允许 AI 自建插件（forge） */
  forge: boolean;
  /** 是否允许写操作（P2 仅记录，P3 接入权限） */
  write: boolean;
  budget: { toolCalls: number; callsPerTurn: number };
}

/** 一次运行的执行策略 */
export interface ExecutionPolicy {
  version: 1;
  mode: ModeCompat;
  /** 内部深度（P2 只记录；预算仍按 mode 走，保证等价） */
  depth: Depth;
  /** 本次实际生效的预算（P2 = 旧三档数值） */
  budget: { turns: number; toolCalls: number; callsPerTurn: number };
  /** 目标深度预算（P3 接管后使用；P2 只用于观测/单测） */
  depthBudget: { turns: number; toolCalls: number; callsPerTurn: number; maxRequestChars: number };
  context: { maxRequestChars: number };
  web: { needed: boolean; reason: WebReason; depth: WebDepth };
  tools: ToolPolicyView;
  finalize: { turnsBefore: number; callsBefore: number };
  source: "legacy-equivalent";
}

/** 旧三档预算（与 piRunner.ts 的 BUDGET 保持一致；P3 之后由 depthBudget 取代） */
export const LEGACY_BUDGET: Record<ModeCompat, { turns: number; toolCalls: number }> = {
  fast: { turns: 5, toolCalls: 8 },
  auto: { turns: 10, toolCalls: 20 },
  deep: { turns: 16, toolCalls: 36 },
};

/** 分级预算（文档 §6.2；P2 只写入 depthBudget，不生效） */
export const DEPTH_BUDGET: Record<
  Depth,
  { turns: number; toolCalls: number; callsPerTurn: number; maxRequestChars: number }
> = {
  D0: { turns: 2, toolCalls: 0, callsPerTurn: 0, maxRequestChars: 24_000 },
  D1: { turns: 5, toolCalls: 8, callsPerTurn: 2, maxRequestChars: 40_000 },
  D2: { turns: 12, toolCalls: 28, callsPerTurn: 4, maxRequestChars: 72_000 },
  D3: { turns: 20, toolCalls: 48, callsPerTurn: 5, maxRequestChars: 96_000 },
};

/** 未给输入信号时的深度记录值（仅观测，不影响预算） */
const MODE_DEPTH: Record<ModeCompat, Depth> = { fast: "D1", auto: "D1", deep: "D3" };

/** P2 与现状一致的上下文预算（P3 起改按 depth 下发） */
export const LEGACY_REQUEST_CHARS = 60_000;

/** 时效/事实类词汇：仅用于给 web.reason 一个可解释标签（P2 不据此改变行为） */
const FRESH_INFO_RE = /最新|今天|现在|当前|最近|新闻|资讯|价格|版本|发布/;

export interface DecidePolicyInput {
  mode: ModeCompat;
  /** 旧语义：是否允许联网工具（AIChat 现为 mode !== "fast"） */
  webEnabled?: boolean;
  permission?: "read" | "write" | "auto";
  /** 用户输入：给了就顺便记录深度判定（不影响预算） */
  text?: string;
  /** 外部已算好的深度（如 P1 Shadow 的 classify 结果） */
  depth?: Depth;
}

/**
 * 生成一次运行的执行策略。
 * P2 的硬约束：`budget` 必须与旧三档完全一致，`callsPerTurn` 为 0（不限），
 * `context.maxRequestChars` 固定 60k，`finalize` 保持旧公式参数。
 */
export function decideTurnPolicy(input: DecidePolicyInput): ExecutionPolicy {
  const legacy = LEGACY_BUDGET[input.mode] ?? LEGACY_BUDGET.auto;
  const depth =
    input.depth ??
    (input.text ? classifyInput({ text: input.text }).depth : MODE_DEPTH[input.mode]);
  const webEnabled = (input.webEnabled ?? true) && input.mode !== "fast";
  const webDepth: WebDepth = input.mode === "deep" ? "deep" : "shallow";
  const webReason: WebReason = !webEnabled
    ? "noNeed"
    : input.text && FRESH_INFO_RE.test(input.text)
      ? "infoNeed"
      : "noNeed";

  return {
    version: 1,
    mode: input.mode,
    depth,
    budget: { turns: legacy.turns, toolCalls: legacy.toolCalls, callsPerTurn: 0 },
    depthBudget: { ...DEPTH_BUDGET[depth] },
    context: { maxRequestChars: LEGACY_REQUEST_CHARS },
    web: { needed: webEnabled, reason: webReason, depth: webDepth },
    tools: {
      webEnabled,
      webDepth,
      forge: input.mode !== "fast",
      write: (input.permission ?? "write") !== "read",
      budget: { toolCalls: legacy.toolCalls, callsPerTurn: 0 },
    },
    finalize: { turnsBefore: 2, callsBefore: 4 },
    source: "legacy-equivalent",
  };
}

/**
 * 深度升级/降级（纯函数，P3 接线）：只改 depth 与 depthBudget，
 * 不动 P2 生效的 budget，因此可在 P2 单测里验证升级/降级语义而不改变线上行为。
 */
export function withDepth(policy: ExecutionPolicy, depth: Depth): ExecutionPolicy {
  return {
    ...policy,
    depth,
    depthBudget: { ...DEPTH_BUDGET[depth] },
  };
}
