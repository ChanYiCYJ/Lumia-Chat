import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { cx, ToneCard, ToneSwitch } from "./tone";
import { IconBook, IconChevronRight } from "./tone/icons";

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
        className="fixed z-[var(--z-popover)] animate-[kpop_0.2s_var(--ease-soft)]"
        style={pos ?? { display: "none" }}
      >
        <ToneCard
          radius="lg"
          className="min-w-0 p-1.5"
          style={{ boxShadow: "var(--tone-shadow-popover)" }}
        >
          {/* 开关行：左标签右 ToneSwitch，与设置页行式结构一致 */}
          <div className="flex items-center justify-between gap-3 px-2 py-2">
            <span className="min-w-0 truncate text-sub font-medium text-fg">
              Live2D 人物
            </span>
            <ToneSwitch
              checked={live2dOn}
              onChange={() => onToggleLive2d()}
              label="Live2D 人物"
            />
          </div>

          {/* 知识库入口：整行可点，尾随计数与箭头 */}
          <button
            type="button"
            onClick={onOpenKb}
            className={cx(
              "mt-0.5 flex w-full cursor-pointer items-center justify-between gap-3",
              "rounded-[var(--tone-radius-md)] px-2 py-2 text-left transition-colors",
              "hover:bg-[var(--tone-bg-hover)]",
            )}
          >
            <span className="flex min-w-0 items-center gap-2 text-sub font-medium text-fg">
              <span className="shrink-0 text-fg-muted">
                <IconBook size={16} />
              </span>
              <span className="truncate">知识库条目</span>
              {selectedKbCount > 0 && (
                <span className="shrink-0 text-meta font-normal text-fg-faint">
                  已选 {selectedKbCount}
                </span>
              )}
            </span>
            <span className="shrink-0 text-fg-faint">
              <IconChevronRight size={16} />
            </span>
          </button>
        </ToneCard>
      </section>
    </>,
    document.body,
  );
}
