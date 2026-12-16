/**
 * 编排开关（P2）
 * ------------------------------------------------------------------
 * `kimo_orchestrator_v2`：
 *  - 缺省 / "1" → 走 ExecutionPolicy（行为与旧三档等价）
 *  - "0"        → 不生成 policy，piRunner 与插件完全走旧路径（随时回滚）
 */
export const ORCHESTRATOR_V2_KEY = "kimo_orchestrator_v2";

/** 读取开关；localStorage 不可用时按「开启」处理（与默认一致） */
export function isOrchestratorV2Enabled(): boolean {
  try {
    return localStorage.getItem(ORCHESTRATOR_V2_KEY) !== "0";
  } catch {
    return true;
  }
}

/** 单轮工具上限覆盖（P3）：缺省取深度预算；"0" = 不限 */
export const CALLS_PER_TURN_KEY = "kimo_orchestrator_calls_per_turn";

export function loadCallsPerTurnOverride(): number | undefined {
  try {
    const raw = localStorage.getItem(CALLS_PER_TURN_KEY);
    if (raw == null || raw.trim() === "") return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return undefined;
    return Math.floor(value);
  } catch {
    return undefined;
  }
}
