/**
 * 执行策略（P2 引入，P3 生效）
 * ------------------------------------------------------------------
 * P3 起：预算按内部深度 `depth` 取（DEPTH_BUDGET），并加入单轮上限与 token 软/硬预算；
 * `kimo_orchestrator_v2 = "0"` 时不生成 policy，piRunner 走旧 BUDGET（回滚路径）。
 * 设计见 docs/agent-modes-redesign.md §3、§6、§7。
 */
import { classifyInput } from "./classify";
import type {
  Depth,
  FinalizeLadder,
  FinalizeReason,
  TraceValue,
} from "./types";
import { DEPTHS } from "./types";

/** 与旧 UI 一致的档位（P2/P3 保留，P4 再删） */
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

/** 分级预算（文档 §6.2；P3 起真正生效） */
export interface DepthBudget {
  turns: number;
  toolCalls: number;
  callsPerTurn: number;
  maxRequestChars: number;
  softTokens: number;
  hardTokens: number;
}

/** 插件可见的工具策略（替代插件里直接读 ctx.mode 的分支） */
export interface ToolPolicyView {
  webEnabled: boolean;
  webDepth: WebDepth;
  forge: boolean;
  write: boolean;
  budget: { toolCalls: number; callsPerTurn: number };
}

/** 一次运行的执行策略 */
export interface ExecutionPolicy {
  version: 1;
  mode: ModeCompat;
  /** 内部深度（决定 P3 预算） */
  depth: Depth;
  /** 本次实际生效的预算 */
  budget: {
    turns: number;
    toolCalls: number;
    callsPerTurn: number;
    softTokens: number;
    hardTokens: number;
  };
  /** 目标深度预算（与 budget 同源，保留给观测与 P4 迁移） */
  depthBudget: DepthBudget;
  context: { maxRequestChars: number };
  web: { needed: boolean; reason: WebReason; depth: WebDepth };
  tools: ToolPolicyView;
  finalize: {
    turnsBefore: number;
    callsBefore: number;
    /** 收尾轮允许保留的工具（D3 保留一次 write_artifact） */
    tools: string[];
  };
  source: "depth-budget";
}

/** 旧三档预算（仅用于回滚对照与文档；P3 生效的是 DEPTH_BUDGET） */
export const LEGACY_BUDGET: Record<ModeCompat, { turns: number; toolCalls: number }> = {
  fast: { turns: 5, toolCalls: 8 },
  auto: { turns: 10, toolCalls: 20 },
  deep: { turns: 16, toolCalls: 36 },
};

/** 分级预算（文档 §6.2）：硬预算 = 软预算 ×2 */
export const DEPTH_BUDGET: Record<Depth, DepthBudget> = {
  D0: {
    turns: 2,
    toolCalls: 0,
    callsPerTurn: 1,
    maxRequestChars: 24_000,
    softTokens: 40_000,
    hardTokens: 80_000,
  },
  D1: {
    turns: 5,
    toolCalls: 8,
    callsPerTurn: 2,
    maxRequestChars: 40_000,
    softTokens: 150_000,
    hardTokens: 300_000,
  },
  D2: {
    turns: 12,
    toolCalls: 28,
    callsPerTurn: 4,
    maxRequestChars: 72_000,
    softTokens: 600_000,
    hardTokens: 1_200_000,
  },
  D3: {
    turns: 20,
    toolCalls: 48,
    callsPerTurn: 5,
    maxRequestChars: 96_000,
    softTokens: 1_200_000,
    hardTokens: 2_400_000,
  },
};

/** 未给输入信号时的深度记录值（仅观测） */
const MODE_DEPTH: Record<ModeCompat, Depth> = { fast: "D1", auto: "D1", deep: "D3" };

/** P2 时代的统一上下文预算；P3 起由 depth 决定，仅保留导出兼容 */
export const LEGACY_REQUEST_CHARS = 60_000;

/** 时效/事实类词汇：仅用于给 web.reason 一个可解释标签 */
const FRESH_INFO_RE = /最新|今天|现在|当前|最近|新闻|资讯|价格|版本|发布/;

export interface DecidePolicyInput {
  /** 兼容字段：P4 起用户不再选档，内部默认 auto（仅影响联网深度/自建插件开关） */
  mode?: ModeCompat;
  /** 旧语义：是否允许联网工具（AIChat 现为 mode !== "fast"） */
  webEnabled?: boolean;
  permission?: "read" | "write" | "auto";
  /** 用户输入：给了就顺便做深度判定 */
  text?: string;
  /** 外部已算好的深度（如 classify / shadow 结果） */
  depth?: Depth;
  /** 复用外部 isInfoQuery 判定，避免重复正则 */
  infoQuery?: boolean;
  /** 单轮工具上限覆盖（0 = 不限）；缺省取深度预算 */
  callsPerTurn?: number;
}

/** 生成一次运行的执行策略（P3：预算来自 depth） */
export function decideTurnPolicy(input: DecidePolicyInput): ExecutionPolicy {
  const mode = input.mode ?? "auto";
  const depth =
    input.depth ??
    (input.text
      ? classifyInput({ text: input.text, infoQuery: input.infoQuery }).depth
      : MODE_DEPTH[mode]);
  const db = DEPTH_BUDGET[depth];
  const callsPerTurn = input.callsPerTurn ?? db.callsPerTurn;
  const webEnabled = (input.webEnabled ?? true) && mode !== "fast";
  const webDepth: WebDepth = mode === "deep" ? "deep" : "shallow";
  const webReason: WebReason = !webEnabled
    ? "noNeed"
    : input.text && FRESH_INFO_RE.test(input.text)
      ? "infoNeed"
      : "noNeed";

  return {
    version: 1,
    mode,
    depth,
    budget: {
      turns: db.turns,
      toolCalls: db.toolCalls,
      callsPerTurn,
      softTokens: db.softTokens,
      hardTokens: db.hardTokens,
    },
    depthBudget: { ...db },
    context: { maxRequestChars: db.maxRequestChars },
    web: { needed: webEnabled, reason: webReason, depth: webDepth },
    tools: {
      webEnabled,
      webDepth,
      forge: mode !== "fast",
      write: (input.permission ?? "write") !== "read",
      budget: { toolCalls: db.toolCalls, callsPerTurn },
    },
    finalize: {
      turnsBefore: 2,
      callsBefore: 4,
      tools: depth === "D3" ? ["write_artifact"] : [],
    },
    source: "depth-budget",
  };
}

/**
 * 深度升级/降级（纯函数）：同步更新 depth 与预算。
 * P3 只提供能力，运行时接线仍留给后续（避免自动升级改变当前行为）。
 */
export function withDepth(policy: ExecutionPolicy, depth: Depth): ExecutionPolicy {
  const db = DEPTH_BUDGET[depth];
  // 用户显式覆盖过单轮上限时保留覆盖值，否则跟随新深度
  const overridden =
    policy.budget.callsPerTurn !== DEPTH_BUDGET[policy.depth].callsPerTurn;
  return {
    ...policy,
    depth,
    budget: {
      ...policy.budget,
      turns: db.turns,
      toolCalls: db.toolCalls,
      callsPerTurn: overridden ? policy.budget.callsPerTurn : db.callsPerTurn,
      softTokens: db.softTokens,
      hardTokens: db.hardTokens,
    },
    depthBudget: { ...db },
    context: { maxRequestChars: db.maxRequestChars },
    finalize: {
      ...policy.finalize,
      tools: depth === "D3" ? ["write_artifact"] : [],
    },
  };
}

/** 收尾阶梯判定所需的运行状态 */
export interface LadderState {
  /** 0=正常 / 1=L1 收敛 / 2=L2 总结 / 3=L3 结构化兜底 */
  stage: 0 | 1 | 2 | 3;
  contentEmpty: boolean;
  tokens: number;
  turn: number;
  toolCalls: number;
}

export interface LadderLimits {
  turnLimit: number;
  callLimit: number;
  softTokens: number;
  hardTokens: number;
  finalizeTurnsBefore: number;
  finalizeCallsBefore: number;
}

export type LadderAction =
  | { kind: "none" }
  | { kind: "converge"; ladder: "L1"; reason: FinalizeReason }
  | { kind: "summarize"; ladder: "L2"; reason: FinalizeReason }
  | { kind: "structured"; ladder: "L3"; reason: FinalizeReason }
  | { kind: "end"; ladder: FinalizeLadder; reason: FinalizeReason };

/** 纯函数：决定下一轮是否进入 L1/L2/L3/L4（P3 收尾阶梯） */
export function decideLadder(
  state: LadderState,
  limits: LadderLimits,
): LadderAction {
  const tokens = Math.max(0, state.tokens);
  if (limits.hardTokens > 0 && tokens >= limits.hardTokens) {
    return { kind: "end", ladder: "L4", reason: "budgetTokensHard" };
  }
  if (state.stage === 2 && state.contentEmpty) {
    return { kind: "structured", ladder: "L3", reason: "budgetTokensSoft" };
  }
  if (state.stage >= 2) return { kind: "none" };

  const overEscalate =
    limits.softTokens > 0 && tokens >= limits.softTokens * 1.5;
  const nearTurns =
    state.turn >= Math.max(2, limits.turnLimit - limits.finalizeTurnsBefore);
  const nearCalls =
    state.toolCalls >= Math.max(4, limits.callLimit - limits.finalizeCallsBefore);

  if (overEscalate || nearTurns || nearCalls) {
    const reason: FinalizeReason = overEscalate
      ? "budgetTokensSoft"
      : nearTurns
        ? "budgetTurns"
        : "budgetCalls";
    return { kind: "summarize", ladder: "L2", reason };
  }
  if (limits.softTokens > 0 && tokens >= limits.softTokens && state.stage === 0) {
    return { kind: "converge", ladder: "L1", reason: "budgetTokensSoft" };
  }
  return { kind: "none" };
}

/** 升级原因（文档 §6.3） */
export type UpgradeReason =
  | "emptyResult"
  | "toolError"
  | "uncertain"
  | "contextTrimmed"
  | "followUp";

/** 收敛原因（文档 §6.4） */
export type DowngradeReason =
  | "noNewInfo"
  | "budgetTokensSoft"
  | "toolUnavailable";

/** 运行中深度状态：升级次数 / 降级次数 / 上次升级轮次 */
export interface RuntimeState {
  depth: Depth;
  upgrades: number;
  downgrades: number;
  /** 上一轮刚升级过时，本轮不允许再升级（「至少观察 1 轮」） */
  lastUpgradeTurn: number;
}

/** 一轮结束时采集到的运行中信号 */
export interface RuntimeSignals {
  turn: number;
  tokens: number;
  /** 本轮出现过空结果工具 */
  emptyResult: boolean;
  /** 连续工具失败次数 */
  toolErrorStreak: number;
  /** 失败原因是配置/权限（不该加深，应该收敛） */
  toolErrorIsConfig: boolean;
  /** 模型自述信息不足/不确定 */
  uncertain: boolean;
  /** 本轮上下文被裁剪过 */
  contextTrimmed: boolean;
  /** 用户是同主题追问 */
  followUp: boolean;
  /** 本轮没有产生新工具结果（无工具轮） */
  noNewInfo: boolean;
  /** 服务端明确不支持 tools */
  toolUnavailable: boolean;
}

export type RuntimeAction =
  | { kind: "hold" }
  | { kind: "upgrade"; to: Depth; reason: UpgradeReason }
  | { kind: "downgrade"; to: Depth; reason: DowngradeReason };

/** 单次运行最多升级次数 */
export const MAX_UPGRADES = 2;
/** 升级后至少观察 1 轮（下一轮不再升级） */
export const UPGRADE_COOLDOWN_TURNS = 1;
/** 收缩次数上限：收敛是「不再加深」而不是反复回滚 */
export const MAX_DOWNGRADES = 1;

const RANK: Record<Depth, number> = { D0: 0, D1: 1, D2: 2, D3: 3 };

/** 相邻更浅一档；D0 返回 null */
export function shallowerDepth(depth: Depth): Depth | null {
  const rank = RANK[depth];
  return rank > 0 ? (DEPTHS[rank - 1] as Depth) : null;
}

/**
 * 纯函数：根据运行中信号决定升级 / 降级 / 保持。
 * 顺序：通道不可用 → 成本收敛 → 无新信息收敛 → 加深信号 → 冷却/上限。
 */
export function decideRuntimeDepth(
  state: RuntimeState,
  signals: RuntimeSignals,
): RuntimeAction {
  const canDown = state.downgrades < MAX_DOWNGRADES;
  const down = shallowerDepth(state.depth);

  if (signals.toolUnavailable && canDown && state.depth !== "D0") {
    return { kind: "downgrade", to: "D0", reason: "toolUnavailable" };
  }
  if (canDown && down && signals.noNewInfo && RANK[state.depth] >= RANK.D2) {
    return { kind: "downgrade", to: down, reason: "noNewInfo" };
  }

  const reason: UpgradeReason | null = signals.emptyResult
    ? "emptyResult"
    : signals.toolErrorStreak >= 2 && !signals.toolErrorIsConfig
      ? "toolError"
      : signals.uncertain
        ? "uncertain"
        : signals.contextTrimmed
          ? "contextTrimmed"
          : signals.followUp
            ? "followUp"
            : null;
  if (!reason) return { kind: "hold" };
  if (signals.toolErrorIsConfig) return { kind: "hold" };

  const next = RANK[state.depth] < DEPTHS.length - 1 ? DEPTHS[RANK[state.depth] + 1] : null;
  if (!next) return { kind: "hold" };
  if (state.upgrades >= MAX_UPGRADES) return { kind: "hold" };
  if (signals.turn - state.lastUpgradeTurn < UPGRADE_COOLDOWN_TURNS) {
    return { kind: "hold" };
  }
  return { kind: "upgrade", to: next as Depth, reason };
}

/** 一次深度迁移记录（写进 DecisionTrace 迁移链） */
export interface DepthTransition {
  atTurn: number;
  from: Depth;
  to: Depth;
  direction: "up" | "down";
  reason: UpgradeReason | DowngradeReason;
}

/** 迁移链拍平成可读字符串，如 `D1→D2:emptyResult@t2` */
export function formatTransitions(transitions: readonly DepthTransition[]): string {
  if (!transitions.length) return "none";
  return transitions
    .map((t) => `${t.from}→${t.to}:${t.reason}@t${t.atTurn}`)
    .join("; ");
}

/** 拍平 policy 相关字段，写入 TurnRecord.contextTrace */
export function toPolicyTrace(input: {
  policy?: ExecutionPolicy;
  limits?: {
    turnLimit: number;
    callLimit: number;
    callsPerTurn: number;
    maxRequestChars: number;
    softTokens: number;
    hardTokens: number;
  };
  finalize?: { ladder: string; reason: string } | null;
  tokens: number;
  /** 运行结束时的实际深度（升级/降级后） */
  finalDepth?: string;
  /** 迁移链（formatTransitions 输出） */
  transitions?: string;
}): Record<string, TraceValue> {
  if (!input.policy) return {};
  const policy = input.policy;
  const limits = input.limits;
  return {
    policyDepth: policy.depth,
    policyTurnLimit: limits?.turnLimit ?? policy.budget.turns,
    policyCallLimit: limits?.callLimit ?? policy.budget.toolCalls,
    policyCallsPerTurn: limits?.callsPerTurn ?? policy.budget.callsPerTurn,
    policyRequestChars: limits?.maxRequestChars ?? policy.context.maxRequestChars,
    policySoftTokens: limits?.softTokens ?? policy.budget.softTokens,
    policyHardTokens: limits?.hardTokens ?? policy.budget.hardTokens,
    policyWebNeeded: policy.web.needed,
    policyWebReason: policy.web.reason,
    policyFinalize: input.finalize
      ? `${input.finalize.ladder}/${input.finalize.reason}`
      : "completed",
    policyFinalizeLadder: input.finalize?.ladder ?? null,
    policyFinalizeReason: input.finalize?.reason ?? "completed",
    policyTokens: input.tokens,
    policyFinalDepth: input.finalDepth ?? policy.depth,
    policyTransitions: input.transitions ?? "none",
  };
}
