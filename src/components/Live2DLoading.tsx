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
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface px-6 text-center"
    >
      <div
        aria-hidden
        className="grid h-24 w-20 place-items-center rounded-[44%_44%_38%_38%/52%_52%_44%_44%] bg-[var(--tone-bg-muted)] text-fg-faint"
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
          <details className="mx-auto mt-1.5 max-w-[30ch] text-left">
            <summary className="cursor-pointer text-meta leading-snug text-fg-faint">
              查看详情
            </summary>
            <p
              className="mt-1 break-words font-mono text-meta leading-snug text-fg-faint"
              title={detail}
            >
              {detail}
            </p>
          </details>
        )}
      </div>
      <div className="flex items-center gap-2">
        {onRetry && (
          <button
            onClick={onRetry}
            className="h-8 rounded-control bg-brand px-3 text-sub font-medium text-on-brand transition hover:bg-[var(--tone-primary-hover)]"
          >
            重试
          </button>
        )}
        {onTextOnly && (
          <button
            onClick={onTextOnly}
            className="h-8 rounded-control border border-line px-3 text-sub text-fg-muted transition hover:border-line-strong hover:bg-[var(--tone-bg-hover)] hover:text-fg"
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
      className="pointer-events-none absolute inset-0 z-[var(--z-content)] flex animate-[kfade_0.2s_ease-out] flex-col items-center justify-center gap-2 bg-surface"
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
      <span className="inline-flex items-center gap-1.5 rounded-pill border border-line bg-surface px-2.5 py-1 text-xs text-fg-muted shadow-[var(--tone-shadow-xs)]">
        <span
          aria-hidden
          className="h-3 w-3 animate-spin rounded-full border-2 border-line-strong border-t-fg"
        />
        {text}
      </span>
    </div>
  );
}
