/**
 * Shadow 计划与结果记录（P1）
 * ------------------------------------------------------------------
 * 只负责：初始判定 → 运行结束复核 → 拍平成 TurnRecord.contextTrace。
 * 所有数值仅用于「建议」，不参与 runAgentTurn 的任何开关。
 */
import { classifyInput, type RawInput } from "./classify";
import { reviewShadow } from "./review";
import {
  DEPTHS,
  type ClassifyResult,
  type Depth,
  type ShadowObservation,
  type ShadowTrace,
  type TraceValue,
} from "./types";

/** 硬上限（文档 §6.1；P1 仅用于建议，P2 才生效） */
const SHADOW_TURN_LIMIT = 24;
const SHADOW_HARD_TOKENS = 2_400_000;

/** 分级软预算（文档 §6.2 初值；P1 仅用于建议） */
const SHADOW_SOFT_TOKENS: Record<Depth, number> = {
  D0: 40_000,
  D1: 150_000,
  D2: 600_000,
  D3: 1_200_000,
};

/** 初始计划：等价于一次输入分类 */
export function planShadow(raw: RawInput): ClassifyResult {
  return classifyInput(raw);
}

/** 工具结果是否为空（保守判定，只认明确的空集合/空串） */
export function looksEmptyResult(result: unknown): boolean {
  if (result == null) return false;
  if (typeof result === "string") {
    const text = result.trim();
    return text === "" || text === "（空结果）";
  }
  if (Array.isArray(result)) return result.length === 0;
  if (typeof result === "object") {
    const obj = result as Record<string, unknown>;
    for (const key of ["results", "items", "hits"]) {
      const value = obj[key];
      if (Array.isArray(value)) return value.length === 0;
    }
    if (typeof obj.count === "number") return obj.count === 0;
  }
  return false;
}

const UNCERTAIN_RE =
  /不确定|无法确认|没有找到|未找到|信息不足|缺少|无法核实|不太确定|无法判断/;

/** 模型是否在正文里自述「信息不足 / 不确定」 */
export function looksUncertain(text: string): boolean {
  return UNCERTAIN_RE.test(text);
}

/**
 * 运行结束复核：把整次运行的观测折叠成一条建议。
 * 说明：P1 拿不到「逐轮」信息（runAgentTurn 只回传汇总），
 * 因此这里做一次汇总复核；逐轮复核在 P2 由 reviewShadow 每轮调用。
 */
export function completeShadow(
  plan: ClassifyResult,
  obs: ShadowObservation,
): ShadowTrace {
  const tokens = Math.max(0, obs.tokens || 0);
  const turns = Math.max(0, obs.turns || 0);
  const toolCalls = Math.max(0, obs.toolCalls || 0);
  const noToolStreak = turns > 0 && toolCalls === 0 ? turns : 0;
  const review = reviewShadow({
    depth: plan.depth,
    turn: turns,
    turnLimit: SHADOW_TURN_LIMIT,
    upgrades: 0,
    lastUpgradeTurn: -1,
    frozen: false,
    tokens,
    softRunTokens: SHADOW_SOFT_TOKENS[plan.depth],
    hardRunTokens: SHADOW_HARD_TOKENS,
    toolErrorStreak: Math.max(0, obs.toolErrors || 0),
    toolErrorIsConfig: !!obs.toolErrorIsConfig,
    emptyResultStreak: Math.max(0, obs.emptyResults || 0),
    uncertain: looksUncertain(obs.answerText || ""),
    // P1 无法从 runAgentTurn 取到逐轮新信息，P2 由复核器累计
    noNewInfoStreak: 0,
    noToolStreak,
    hasAnswer: !!(obs.answerText || "").trim(),
  });
  return {
    ...plan,
    finalDepth: review.kind === "upgrade" && review.to ? review.to : plan.depth,
    review,
    turns,
    toolCalls,
    tokens,
  };
}

/** 拍平为 TurnRecord.contextTrace 可接受的标量字段（不含用户原文） */
export function toContextTrace(trace: ShadowTrace): Record<string, TraceValue> {
  return {
    shadowDepth: trace.depth,
    shadowFinalDepth: trace.finalDepth,
    shadowConfidence: trace.confidence,
    shadowSignals: trace.signals,
    shadowScores: DEPTHS.map((d) => `${d}:${trace.scores[d]}`).join(","),
    shadowOutput: trace.outputForm,
    shadowReview: `${trace.review.kind}/${trace.review.reason}`,
    shadowFinalize: trace.review.ladder ?? null,
    shadowTurns: trace.turns,
    shadowToolCalls: trace.toolCalls,
    shadowTokens: trace.tokens,
  };
}
