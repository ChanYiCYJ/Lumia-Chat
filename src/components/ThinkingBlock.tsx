/**
 * 思考状态行（展示层组件）
 * ------------------------------------------------------------------
 * 只表达「AI 正在想 / 想了多久」，**不展示模型原文**：reasoning 属于 OOC
 * 内容（模型自述的推理过程），放到对话里会破坏角色沉浸，也可能夹带
 * 提示词/上下文细节，因此一律不落到 DOM、不落到存储。
 *
 * 形态约定：
 *  - 流式中：12px `fg-muted` 文字 + 转圈图标，一行「正在思考…」；
 *  - 结束后：同样一行「已思考 12 秒」，无展开、无正文、无按钮；
 *  - 没有耗时（例如刷新前未记录）且不在流式中：不渲染。
 *
 * 不做：不参与 AI 上下文、不进消息数据结构、不进 sessionStorage。
 */
export function ThinkingBlock({
  streaming = false,
  durationMs,
  className = "",
}: {
  /** 是否仍在思考：流式中显示「正在思考…」 */
  streaming?: boolean;
  /** 思考耗时（毫秒）：结束后用于「已思考 N 秒」状态行 */
  durationMs?: number;
  className?: string;
}) {
  const seconds =
    durationMs && durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  if (!streaming && !seconds) return null;

  const label = streaming ? "正在思考…" : `已思考 ${seconds} 秒`;

  return (
    <div
      className={`flex min-h-6 max-w-[72ch] items-center gap-1.5 text-xs leading-5 text-fg-muted ${className}`}
      role="status"
      aria-live="polite"
      data-state={streaming ? "streaming" : "done"}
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
    </div>
  );
}
