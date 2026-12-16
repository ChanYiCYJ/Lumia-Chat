// Live2D 加载占位 —— 恢复为站点的打字机加载动画（TypeWriter + $ loading ...），用户偏好原版
// 关键：仅「首次加载/无可用画面」时使用整块占位；切换角色时用 Live2DSwitching 轻提示，
// 保留上一帧角色可见，避免加载态把画面盖住。
import { TypeWriter } from "./Spinner";

/**
 * 中性兜底：模型未渲染/加载失败/超时时使用。
 * 绝对不展示 bestdori 贴图（textures 是拆散部件图集，不是立绘）。
 */
export function Live2DFallback({
  name,
  detail,
  onRetry,
  onTextOnly,
}: {
  name?: string;
  detail?: string;
  onRetry?: () => void;
  onTextOnly?: () => void;
}) {
  return (
    <div
      data-live2d-fallback="1"
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-b from-surface via-sunken to-sunken px-6 text-center"
    >
      <div
        aria-hidden
        className="grid h-24 w-20 place-items-center rounded-[44%_44%_38%_38%/52%_52%_44%_44%] bg-line/45 text-fg-faint"
      >
        <svg
          viewBox="0 0 80 96"
          className="h-16 w-14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <circle cx="40" cy="30" r="16" />
          <path d="M18 88c0-16 10-28 22-28s22 12 22 28" />
          <path d="M32 28h.01M48 28h.01M36 38c2 2 6 2 8 0" opacity=".6" />
        </svg>
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-fg-muted">
          {name || "Live2D 角色"}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-fg-faint">
          角色暂不可用，文字对话不受影响
        </p>
        {detail && (
          <p
            className="mx-auto mt-1.5 max-w-[30ch] break-words text-[11px] leading-snug text-fg-faint/80"
            title={detail}
          >
            {detail}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {onRetry && (
          <button
            onClick={onRetry}
            className="rounded-full border border-border-control bg-surface px-3 py-1.5 text-xs text-fg transition hover:bg-sunken"
          >
            重试
          </button>
        )}
        {onTextOnly && (
          <button
            onClick={onTextOnly}
            className="rounded-full px-3 py-1.5 text-xs text-fg-muted transition hover:bg-sunken hover:text-fg"
          >
            仅文字对话
          </button>
        )}
      </div>
    </div>
  );
}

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
