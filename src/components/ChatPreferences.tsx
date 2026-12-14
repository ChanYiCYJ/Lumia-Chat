import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

type SearchMode = "fast" | "auto" | "deep";

const MODES: { value: SearchMode; label: string; desc: string }[] = [
  { value: "fast", label: "Fast", desc: "本地快速：不联网、不生成文章" },
  { value: "auto", label: "Auto", desc: "适当联网搜索快速回答，不生成文章" },
  { value: "deep", label: "Deep", desc: "联网并生成完整文章（仅此模式）" },
];

/** 聊天偏好：推理模式与 Live2D 显示开关，和知识库条目选择分开管理 */
export function ChatPreferences({
  mode,
  onModeChange,
  live2dOn,
  onToggleLive2d,
  anchorRef,
  onClose,
}: {
  mode: SearchMode;
  onModeChange: (mode: SearchMode) => void;
  live2dOn: boolean;
  onToggleLive2d: () => void;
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
      <div className="fixed inset-0 z-[100]" onClick={onClose} />
      <section
        aria-label="聊天偏好"
        className="fixed z-[110] animate-[kpop_0.2s_var(--ease-soft)] rounded-[18px] border border-line/70 bg-surface p-3 shadow-float"
        style={pos ?? { display: "none" }}
      >
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[12px] font-medium text-fg-muted">推理模式</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭聊天偏好"
            className="grid h-7 w-7 cursor-pointer place-content-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-1 rounded-control bg-sunken p-1">
          {MODES.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => onModeChange(item.value)}
              title={item.desc}
              aria-pressed={mode === item.value}
              className={
                "flex flex-1 items-center justify-center rounded-[9px] px-2 py-2 text-xs font-medium transition duration-200 " +
                (mode === item.value
                  ? "bg-surface text-fg shadow-soft"
                  : "text-fg-muted hover:text-fg")
              }
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-fg-muted">
          {MODES.find((item) => item.value === mode)?.desc}
        </p>
        <div className="mt-2 flex items-center justify-between border-t border-line/50 px-1 pt-3">
          <span className="text-[13px] text-fg">Live2D 人物</span>
          <button
            type="button"
            role="switch"
            aria-checked={live2dOn}
            aria-label="Live2D 人物"
            onClick={onToggleLive2d}
            className={
              "relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-200 " +
              (live2dOn ? "bg-accent" : "bg-line-strong")
            }
          >
            <span
              className={
                "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all duration-200 " +
                (live2dOn ? "left-[18px]" : "left-0.5")
              }
            />
          </button>
        </div>
      </section>
    </>,
    document.body,
  );
}
