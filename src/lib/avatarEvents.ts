/**
 * 角色反馈事件总线（Live2D）
 * ------------------------------------------------------------------
 * 业务侧（复习评分等）只广播「发生了什么」，不直接依赖 live2dCore：
 * 后者会拉起 PIXI，且 Live2D 关闭时完全没必要参与。
 * 订阅方（AIChat）按真人行为映射成表情：记住→开心、忘记→失落、完成→平静。
 */
export type AvatarEvent =
  | "review-start"
  | "review-again"
  | "review-hard"
  | "review-good"
  | "review-easy"
  | "review-done";

const listeners = new Set<(e: AvatarEvent) => void>();

export function emitAvatarEvent(e: AvatarEvent): void {
  listeners.forEach((fn) => {
    try {
      fn(e);
    } catch {
      // 单个订阅者异常不影响其它订阅者
    }
  });
}

export function subscribeAvatarEvents(
  fn: (e: AvatarEvent) => void,
): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
