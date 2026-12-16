import { useEffect, useId, useRef, useState } from "react";

/**
 * 思考过程块（展示层组件）
 * ------------------------------------------------------------------
 * 目标：让「思考」在视觉上永远低于「回答」，且默认不占版面。
 *
 * 形态约定：
 *  - 流式中：自动展开，头部 12px 弱化文字 + 转圈图标，正文 13px `fg-faint`，左侧 2px 轨；
 *  - 结束后：自动收起，只留一行「已思考 12 秒 · 480 字」，点击可回看；
 *  - 长思考：展开时只渲染前 1 200 字，超出给「展开全部」，避免一次刷出几屏；
 *  - 键盘：头部是原生 <button>，aria-expanded / aria-controls 完整，Enter/Space 可切换；
 *  - 动效：只有箭头旋转与高度淡入，走 `--dur-quick` / `--ease-soft`，
 *    且被全局 `prefers-reduced-motion` 规则接管（详见 index.css 末尾）。
 *
 * 不做：不参与 AI 上下文、不进消息数据结构，纯展示。
 */
const PEEK_CHARS = 1200;

export function ThinkingBlock({
  text,
  streaming = false,
  durationMs,
  defaultOpen,
  className = "",
}: {
  /** 思考全文（可能为空：为空且非流式时不渲染） */
  text: string;
  /** 是否仍在思考：流式中自动展开、结束后自动收起 */
  streaming?: boolean;
  /** 思考耗时（毫秒）：结束后用于摘要文案 */
  durationMs?: number;
  /** 覆盖初始展开状态（默认：流式中展开，结束后收起） */
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen ?? streaming);
  const [showAll, setShowAll] = useState(false);
  const wasStreaming = useRef(streaming);
  const bodyId = useId();

  // 结束后自动收起（只在「流式 → 结束」这一跳变时执行，不干扰用户手动展开）
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      wasStreaming.current = false;
      setOpen(false);
      setShowAll(false);
    }
    if (streaming) wasStreaming.current = true;
  }, [streaming]);

  const chars = text.length;
  if (!chars && !streaming) return null;

  const seconds = durationMs ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  const label = streaming
    ? "正在思考…"
    : seconds
      ? `已思考 ${seconds} 秒 · ${chars} 字`
      : `思考过程 · ${chars} 字`;

  const truncated = !showAll && chars > PEEK_CHARS;
  const body = truncated ? text.slice(0, PEEK_CHARS) : text;

  return (
    <div
      className={`group/think max-w-[72ch] ${className}`}
      role="group"
      aria-label="思考过程"
      data-state={streaming ? "streaming" : "done"}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex min-h-6 cursor-pointer items-center gap-1.5 rounded-[6px] text-left text-xs leading-5 text-fg-muted transition-colors duration-[var(--dur-quick)] hover:text-fg"
      >
        {streaming ? (
          <svg
            className="h-3 w-3 shrink-0 animate-spin text-fg-faint"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle className="opacity-25" cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
          </svg>
        ) : (
          <svg
            className="h-3 w-3 shrink-0 text-fg-faint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3a5 5 0 00-3 9v2h6v-2a5 5 0 00-3-9zM9.5 18h5M10 21h4" />
          </svg>
        )}
        <span className="truncate">{label}</span>
        <svg
          className={`h-3 w-3 shrink-0 text-fg-faint transition-transform duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${open ? "rotate-90" : ""}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>

      {open && (
        <div
          id={bodyId}
          className="mt-1 border-l border-line-strong/60 pl-3 text-[13px] leading-[1.7] text-fg-faint"
        >
          <p className="max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words">
            {body}
            {truncated && "…"}
          </p>
          {truncated && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="mt-1 cursor-pointer text-xs text-fg-muted underline-offset-2 transition-colors duration-[var(--dur-quick)] hover:text-accent hover:underline"
            >
              展开全部（还有 {chars - PEEK_CHARS} 字）
            </button>
          )}
        </div>
      )}
    </div>
  );
}
