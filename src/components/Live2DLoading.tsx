// Live2D 加载占位 —— 恢复为站点的打字机加载动画（TypeWriter + $ loading ...），用户偏好原版
// 关键：仅「首次加载/无可用画面」时使用整块占位；切换角色时用 Live2DSwitching 轻提示，
// 保留上一帧角色可见，避免加载态把画面盖住。
import { TypeWriter } from "./Spinner";

export function Live2DLoading({ text = "正在加载角色…" }: { text?: string }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none absolute inset-0 z-[var(--z-content)] flex animate-[kfade_0.2s_ease-out] flex-col items-center justify-center gap-2 bg-bg/95 backdrop-blur-[2px]"
    >
      <TypeWriter
        text={text}
        loop
        className="text-sm text-fg-muted"
      />
      <p className="font-mono text-xs text-fg-faint">
        $ loading ...
      </p>
    </div>
  );
}

/** 切换角色/重载中的轻量提示：不遮挡角色，只给一个可感知的状态 */
export function Live2DSwitching({ text = "正在切换角色…" }: { text?: string }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 top-2 z-[var(--z-content)] flex justify-center px-2 animate-[kfade_0.2s_ease-out]"
    >
      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/90 px-2.5 py-1 text-xs text-fg-muted shadow-soft backdrop-blur">
        <span
          aria-hidden
          className="h-3 w-3 animate-spin rounded-full border-2 border-line-strong border-t-accent"
        />
        {text}
      </span>
    </div>
  );
}
