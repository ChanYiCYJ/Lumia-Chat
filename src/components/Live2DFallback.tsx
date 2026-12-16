// Live2D 中性占位（加载失败 / 上下文丢失 / 已锁定占位）
// 只允许剪影 + 文案 + 重试：绝不渲染模型贴图（textures 是拆散图集）。
import { live2dFallbackTitle } from "../lib/live2dFallback";

export function Live2DFallback({
  error,
  onRetry,
  variant = "card",
}: {
  error?: string;
  onRetry?: () => void;
  /** card=右侧角色卡片；page=手机沉浸全屏背景 */
  variant?: "card" | "page";
}) {
  return (
    <div
      data-live2d-fallback="placeholder"
      className={
        "pointer-events-none absolute inset-0 z-[var(--z-sticky)] flex animate-[kfade_0.2s_ease-out] flex-col items-center justify-center gap-2 px-6 text-center " +
        (variant === "page"
          ? "bg-bg/95"
          : "bg-gradient-to-b from-surface/95 to-sunken/95")
      }
    >
      <span
        aria-hidden="true"
        className="grid h-14 w-14 place-items-center rounded-full border border-line bg-surface/80 text-fg-faint shadow-soft"
      >
        <svg
          className="h-8 w-8"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="8" r="3.2" />
          <path d="M5.5 20c.6-3.4 3.2-5.4 6.5-5.4s5.9 2 6.5 5.4" />
        </svg>
      </span>
      <p className="text-sub font-medium text-fg-muted">
        {live2dFallbackTitle(error)}
      </p>
      <p className="max-w-[36ch] text-xs leading-relaxed text-fg-faint line-clamp-2 break-words">
        {error || "模型资源加载失败"}
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="pointer-events-auto mt-0.5 rounded-full border border-line bg-surface px-3 py-1 text-xs text-fg-muted transition hover:bg-sunken hover:text-fg"
        >
          重新加载
        </button>
      )}
    </div>
  );
}
