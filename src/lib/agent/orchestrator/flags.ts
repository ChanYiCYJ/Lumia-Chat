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
