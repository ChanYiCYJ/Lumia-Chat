/**
 * 无档位自适应编排（P1 Shadow）对外出口。
 * 目前只被 AIChat 用于「记录判定」，不参与任何运行行为。
 */
export {
  classifyInput,
  decideOutputForm,
  extractInputSignals,
  scoreDepth,
  type RawInput,
} from "./classify";
export {
  MAX_UPGRADES,
  UPGRADE_COOLDOWN_TURNS,
  nextDepth,
  reviewShadow,
} from "./review";
export {
  completeShadow,
  looksEmptyResult,
  looksUncertain,
  planShadow,
  toContextTrace,
} from "./shadow";
export {
  DEPTH_BUDGET,
  LEGACY_BUDGET,
  LEGACY_REQUEST_CHARS,
  decideLadder,
  decideTurnPolicy,
  toPolicyTrace,
  withDepth,
  type DecidePolicyInput,
  type DepthBudget,
  type ExecutionPolicy,
  type LadderAction,
  type LadderLimits,
  type LadderState,
  type ModeCompat,
  type ToolPolicyView,
  type WebDepth,
  type WebReason,
} from "./policy";
export {
  CALLS_PER_TURN_KEY,
  ORCHESTRATOR_V2_KEY,
  isOrchestratorV2Enabled,
  loadCallsPerTurnOverride,
} from "./flags";
export type {
  ClassifyResult,
  Depth,
  FinalizeLadder,
  FinalizeReason,
  InputSignals,
  OutputForm,
  ReviewDecision,
  ReviewReason,
  ReviewState,
  ShadowObservation,
  ShadowTrace,
  TraceValue,
} from "./types";
