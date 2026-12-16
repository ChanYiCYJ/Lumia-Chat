// Live2D 舞台兜底决策（纯函数）
//
// 重要约束：失败/降级时**绝不能**拿模型贴图当立绘。
// bestdori 的 textures 是拆散的人体部件图集（头发/脸/衣服分块排布），
// 直接当 `<img>` 展示会看起来像"角色被拆散"，因此兜底只允许中性占位。

export type Live2DStagePhase = "loading" | "switching" | "placeholder" | "ready";

export interface Live2DDisplayState {
  status: "idle" | "loading" | "ready" | "error";
  degraded?: boolean;
  /** 是否已经有过一帧可显示的角色（用于区分首次加载与切换角色） */
  hasFrame: boolean;
}

/**
 * 舞台覆盖层决策：
 * - error / degraded → placeholder（中性占位，永不带贴图）
 * - ready → 无覆盖层
 * - loading 且有旧帧 → switching（轻提示，保留旧角色）
 * - 其余 → loading（首次加载整块占位）
 */
export function resolveLive2DStagePhase(
  state: Live2DDisplayState,
): Live2DStagePhase {
  if (state.status === "error" || state.degraded) return "placeholder";
  if (state.status === "ready") return "ready";
  return state.hasFrame ? "switching" : "loading";
}

/** 失败原因 → 用户可读标题（原始错误仍作为副标题展示，便于排查） */
export function live2dFallbackTitle(error?: string): string {
  if (error && /webgl/i.test(error)) return "当前环境不支持 WebGL";
  return "角色暂时无法显示";
}
