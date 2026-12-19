import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** 输入区收缩菜单：Live2D / 知识库入口（P4 起不再提供三档模式选择，深度由编排层决定） */
export function ChatPreferences({
  live2dOn,
  onToggleLive2d,
  onOpenKb,
  selectedKbCount,
  anchorRef,
  onClose,
}: {
  live2dOn: boolean;
  onToggleLive2d: () => void;
  onOpenKb: () => void;
  selectedKbCount: number;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const [pos, setPos] = useState<{
    left: number;
    bottom: number;
    width: number;
  } | null>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(320, window.innerWidth - 24);
      setPos({
        left: Math.max(
          12,
          Math.min(rect.left, window.innerWidth - width - 12),
        ),
        bottom: Math.max(8, window.innerHeight - rect.top + 10),
        width,
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <>
      <div className="fixed inset-0 z-[var(--z-popover)]" onClick={onClose} />
      <section
        aria-label="聊天选项"
        className="fixed z-[var(--z-popover)] animate-[kpop_0.2s_var(--ease-soft)] rounded-card border border-line bg-surface p-3 shadow-float"
        style={pos ?? { display: "none" }}
      >
        <div className="mt-1.5 flex items-center justify-between rounded-control px-2 py-1.5">
          <span className="text-sm font-medium text-fg-muted">Live2D</span>
          <button
            type="button"
            role="switch"
            aria-checked={live2dOn}
            aria-label="Live2D 人物"
            onClick={onToggleLive2d}
            className={
              "relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-[var(--dur-quick)] " +
              (live2dOn ? "bg-accent" : "bg-line-strong")
            }
          >
            <span
              className={
                "absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow transition-[left,background-color] duration-[var(--dur-quick)] " +
                (live2dOn ? "left-[18px]" : "left-0.5")
              }
            />
          </button>
        </div>
        <button
          type="button"
          onClick={onOpenKb}
          className="mt-1.5 flex w-full cursor-pointer items-center justify-between rounded-control px-2 py-2 text-left transition hover:bg-[var(--tone-bg-hover)]"
        >
          <span className="flex items-center gap-2 text-sm font-medium text-fg-muted">
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 19.5A2.5 2.5 0 016.5 17H20V4H6.5A2.5 2.5 0 004 6.5v13zM4 19.5A2.5 2.5 0 006.5 17H20"
              />
            </svg>
            知识库条目
            {selectedKbCount > 0 && (
              <span className="text-xs font-normal text-fg-faint">
                已选 {selectedKbCount}
              </span>
            )}
          </span>
          <svg
            className="h-4 w-4 text-fg-faint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </section>
    </>,
    document.body,
  );
}
