/**
 * 运行中复核（P1 Shadow）
 * ------------------------------------------------------------------
 * 输入是纯状态，输出是「建议」：升级 / 收敛 / 收尾。P1 只把它写进 trace，
 * 不改变任何现有预算与停止行为（真正接管在 P2）。
 * 规则依据 docs/agent-modes-redesign.md §6.3–§6.4、§7。
 */
import { DEPTHS, type Depth, type ReviewDecision, type ReviewState } from "./types";

/** 单次运行最多升级次数（文档 §6.1） */
export const MAX_UPGRADES = 2;
/** 升级后至少再跑 1 轮才允许再次升级（抑制抖动） */
export const UPGRADE_COOLDOWN_TURNS = 1;

const RANK: Record<Depth, number> = { D0: 0, D1: 1, D2: 2, D3: 3 };

/** 下一档深度；已是 D3 时返回 null */
export function nextDepth(depth: Depth): Depth | null {
  const rank = RANK[depth];
  return rank < DEPTHS.length - 1 ? DEPTHS[rank + 1] : null;
}

function tryUpgrade(
  state: ReviewState,
  reason: ReviewDecision["reason"],
): ReviewDecision {
  const next = nextDepth(state.depth);
  // 已到最深：无法再加深，建议直接进入结构化兜底
  if (!next) return { kind: "finalize", ladder: "L3", reason };
  if (state.frozen) return { kind: "continue", reason: "frozen" };
  if (state.upgrades >= MAX_UPGRADES) {
    return { kind: "continue", reason: "maxUpgrades" };
  }
  if (state.turn - state.lastUpgradeTurn < UPGRADE_COOLDOWN_TURNS) {
    return { kind: "continue", reason: "cooldown" };
  }
  return { kind: "upgrade", to: next, reason };
}

/**
 * 复核一次运行状态，返回建议（不会被执行）。
 * 判定顺序：硬上限 → 无新信息 → 升级信号 → 成本收尾 → 收敛。
 */
export function reviewShadow(state: ReviewState): ReviewDecision {
  if (state.tokens >= state.hardRunTokens || state.turn >= state.turnLimit) {
    return { kind: "finalize", ladder: "L4", reason: "hardLimit" };
  }
  if (state.noNewInfoStreak >= 2) {
    return { kind: "finalize", ladder: "L2", reason: "noNewInfo" };
  }
  if (state.toolErrorStreak >= 2) {
    // 配置缺失/无权限不是「该更深」，而是「这条路走不通」
    if (state.toolErrorIsConfig) {
      return { kind: "finalize", ladder: "L2", reason: "toolUnavailable" };
    }
    return tryUpgrade(state, "toolError");
  }
  if (state.emptyResultStreak >= 1) {
    return tryUpgrade(state, "emptyResult");
  }
  if (state.uncertain) {
    return tryUpgrade(state, "uncertain");
  }
  if (state.tokens >= state.softRunTokens * 1.5) {
    return { kind: "finalize", ladder: "L2", reason: "budgetTokens" };
  }
  if (state.tokens >= state.softRunTokens) {
    return { kind: "finalize", ladder: "L2", reason: "budgetTokens" };
  }
  if (state.noToolStreak >= 2 && state.hasAnswer) {
    return { kind: "converge", reason: "answered" };
  }
  return { kind: "continue", reason: "none" };
}
