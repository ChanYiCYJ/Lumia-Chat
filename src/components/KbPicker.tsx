import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { NotionIcon } from "./ui";
import { loadKbEntries, buildKbTreeRows } from "../lib/kb";

export interface KbNote {
  id: string;
  title: string;
  content: string;
  createdAt: number;
  /** 已同步 Notion 页面 id（有则显示 Notion 图标） */
  notionId?: string;
}

/** 条目较多时先渲染前 50 条，避免长列表一次性挂载造成卡顿 */
const MAX_VISIBLE = 50;

function useMobileSheet(): boolean {
  const [mobile, setMobile] = useState(() =>
    typeof window === "undefined"
      ? false
      : window.matchMedia("(max-width: 767px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return mobile;
}

const KbRow = memo(function KbRow({
  note,
  checked,
  onPick,
  depth = 0,
}: {
  note: KbNote;
  checked: boolean;
  onPick: (note: KbNote) => void;
  depth?: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={() => onPick(note)}
      style={{ paddingLeft: 12 + depth * 16 }}
      className={
        "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 md:min-h-9 md:py-2 " +
        (checked ? "bg-accent/8" : "hover:bg-sunken/70")
      }
    >
      <span
        className={
          "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border transition " +
          (checked
            ? "border-accent bg-accent text-on-brand"
            : "border-line-strong bg-transparent text-transparent")
        }
      >
        <svg
          className="h-3 w-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M5 13l4 4L19 7"
          />
        </svg>
      </span>
      {note.notionId && (
        <NotionIcon className="h-3.5 w-3.5 shrink-0 text-fg-muted/60" />
      )}
      <span
        className={
          "min-w-0 flex-1 truncate text-[13.5px] md:text-[13px] " +
          (checked ? "font-medium text-fg" : "text-fg-muted")
        }
        title={note.title}
      >
        {note.title}
      </span>
    </button>
  );
});

/**
 * 知识库条目选择器。
 * 手机为底部 Bottom Sheet，桌面为锚定输入区按钮的轻量浮层。
 * 只负责条目搜索与多选；推理模式、Live2D 等聊天偏好由独立入口管理。
 */
export function KbPicker({
  selected,
  onToggle,
  anchorRef,
  onClose,
}: {
  selected: string[];
  /** 点击条目时回传完整条目，由 AIChat 同步维护选中态与待发送附件 */
  onToggle: (note: KbNote) => void;
  anchorRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const isMobile = useMobileSheet();
  const entries = useMemo(() => loadKbEntries(), []);
  const notes = useMemo<KbNote[]>(
    () =>
      entries.map((entry) => ({
        id: entry.id,
        title: entry.name,
        content: entry.content,
        createdAt: entry.createdAt,
        notionId: entry.notionId,
      })),
    [entries],
  );
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const requestClose = useCallback(() => {
    if (closing) return;
    setClosing(true);
    closeTimer.current = setTimeout(onClose, 190);
  }, [closing, onClose]);
  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  const filteredNotes = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return notes;
    return notes.filter(
      (note) =>
        note.title.toLowerCase().includes(keyword) ||
        note.content.toLowerCase().includes(keyword),
    );
  }, [notes, query]);

  const hierarchyRows = useMemo(() => {
    const byId = new Map(notes.map((note) => [note.id, note]));
    return buildKbTreeRows(entries).flatMap((row) => {
      const note = byId.get(row.entry.id);
      return note ? [{ note, depth: row.depth }] : [];
    });
  }, [entries, notes]);
  const displayRows: { note: KbNote; depth: number }[] = query.trim()
    ? filteredNotes.map((note) => ({ note, depth: 0 }))
    : hierarchyRows;

  // 桌面浮层锚定「知识库」按钮；最大高度限制在按钮上方可视空间内。
  const [desktopPos, setDesktopPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  useEffect(() => {
    if (isMobile) return;
    const anchor = anchorRef?.current;
    if (!anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(340, Math.max(280, window.innerWidth - 32));
      const left = Math.max(
        12,
        Math.min(rect.left, window.innerWidth - width - 12),
      );
      const availableAbove = rect.top - 24;
      const common = { left, width };
      if (availableAbove >= 220) {
        setDesktopPos({
          ...common,
          bottom: Math.max(8, window.innerHeight - rect.top + 10),
          maxHeight: Math.min(520, availableAbove),
        });
      } else {
        // 横屏等低高度视口：按钮上方不足时改到下方展开，避免浮层越出顶部。
        setDesktopPos({
          ...common,
          top: rect.bottom + 10,
          maxHeight: Math.max(120, window.innerHeight - rect.bottom - 22),
        });
      }
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, isMobile]);

  // 手机键盘/地址栏改变 visualViewport 时，同步抽屉底边与可用高度。
  const [mobileViewport, setMobileViewport] = useState(() => ({
    height: typeof window === "undefined" ? 800 : window.innerHeight,
    bottom: 0,
  }));
  useEffect(() => {
    if (!isMobile) return;
    const viewport = window.visualViewport;
    const update = () => {
      const height = viewport?.height ?? window.innerHeight;
      const bottom = viewport
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
        : 0;
      setMobileViewport({ height, bottom });
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [isMobile]);

  // 抽屉打开时锁定背景滚动，避免列表滚动穿透到聊天区。
  useEffect(() => {
    if (!isMobile) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isMobile]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [requestClose]);

  // 仅顶部把手/标题区响应下拉关闭，列表仍保持原生纵向滚动。
  const dragStart = useRef<{ y: number; time: number } | null>(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const onDragStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobile) return;
    dragStart.current = { y: event.clientY, time: performance.now() };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current) return;
    setDragY(Math.max(0, event.clientY - dragStart.current.y));
  };
  const onDragEnd = () => {
    const start = dragStart.current;
    dragStart.current = null;
    setDragging(false);
    if (!start) return;
    const elapsed = Math.max(1, performance.now() - start.time);
    if (dragY > 90 || dragY / elapsed > 0.55) requestClose();
    else setDragY(0);
  };

  const sheetStyle: CSSProperties = isMobile
    ? {
        bottom: mobileViewport.bottom,
        maxHeight: Math.max(
          220,
          Math.min(
            Math.round(mobileViewport.height * 0.7),
            Math.round(mobileViewport.height - 24),
          ),
        ),
        transform: dragY ? `translateY(${dragY}px)` : undefined,
        transition: dragging ? "none" : undefined,
      }
    : desktopPos
      ? {
          left: desktopPos.left,
          top: desktopPos.top,
          bottom: desktopPos.bottom,
          width: desktopPos.width,
          maxHeight: desktopPos.maxHeight,
        }
      : { display: "none" };

  const visibleRows = showAll
    ? displayRows
    : displayRows.slice(0, MAX_VISIBLE);

  return createPortal(
    <>
      <div
        aria-hidden="true"
        onClick={requestClose}
        className={
          "fixed inset-0 z-[100] " +
          (isMobile
            ? "bg-black/20 backdrop-blur-[2px] " +
              (closing
                ? "animate-[kbOverlayOut_0.19s_ease-in_forwards]"
                : "animate-[kbOverlayIn_0.22s_ease-out]")
            : "")
        }
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="选择知识库条目"
        className={
          "fixed z-[110] flex min-h-0 flex-col overflow-hidden " +
          (isMobile
            ? "inset-x-0 rounded-t-[24px] border-t border-line/60 bg-surface/95 shadow-float backdrop-blur-xl " +
              (closing
                ? "animate-[kbSheetOut_0.19s_ease-in_forwards]"
                : "animate-[kbSheetIn_0.28s_var(--ease-soft)]")
            : "rounded-[18px] border border-line/70 bg-surface shadow-float " +
              (closing
                ? "animate-[kbOverlayOut_0.19s_ease-in_forwards]"
                : "animate-[kpop_0.2s_var(--ease-soft)]"))
        }
        style={sheetStyle}
      >
        {/* 顶部：手机可按住标题区下滑关闭 */}
        <div
          className="shrink-0 touch-none select-none px-4 pb-2 pt-2 md:px-3 md:pt-3"
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
        >
          {isMobile && (
            <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-line-strong/80" />
          )}
          <div className="flex h-9 items-center gap-2">
            <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-[-0.01em] text-fg">
              知识库
              <span className="ml-2 text-[12px] font-normal text-fg-muted">
                已选 {selected.length}
              </span>
            </h2>
            <button
              type="button"
              aria-label="关闭知识库选择"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={requestClose}
              className="grid h-8 w-8 shrink-0 cursor-pointer place-content-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* 搜索固定在列表外，列表滚动时不会消失 */}
        <div className="shrink-0 px-4 pb-2 md:px-3">
          <div className="flex h-10 items-center gap-2 rounded-xl bg-sunken px-3 transition focus-within:ring-1 focus-within:ring-line-strong md:h-9">
            <svg
              className="h-4 w-4 shrink-0 text-fg-muted"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="11" cy="11" r="7" />
              <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
            </svg>
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShowAll(false);
              }}
              placeholder="搜索条目"
              aria-label="搜索知识库条目"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-muted/80"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="grid h-6 w-6 shrink-0 cursor-pointer place-content-center rounded-full text-fg-muted transition hover:bg-line/60 hover:text-fg"
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* 唯一滚动区域：固定头部/搜索/底部，列表独立滚动 */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1 md:px-2">
          {notes.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-[13px] text-fg">还没有知识库条目</p>
              <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
                可先在知识库页面创建内容
              </p>
            </div>
          ) : displayRows.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-[13px] text-fg">没有找到相关条目</p>
              <button
                type="button"
                onClick={() => setQuery("")}
                className="mt-2 cursor-pointer text-[12px] text-accent"
              >
                清空搜索
              </button>
            </div>
          ) : (
            <div className="space-y-0.5">
              {visibleRows.map(({ note, depth }) => (
                <KbRow
                  key={note.id}
                  note={note}
                  depth={depth}
                  checked={selectedSet.has(note.id)}
                  onPick={onToggle}
                />
              ))}
            </div>
          )}
          {displayRows.length > MAX_VISIBLE && !showAll && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="mt-1 w-full cursor-pointer rounded-xl py-2.5 text-[12px] text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              展开全部 {displayRows.length} 条
            </button>
          )}
        </div>

        {/* 底部操作固定；包含 iPhone Home Indicator 安全区 */}
        <div
          className="flex shrink-0 items-center gap-3 border-t border-line/50 px-4 pt-3 md:px-3"
          style={{
            paddingBottom: isMobile
              ? "max(12px, env(safe-area-inset-bottom))"
              : "12px",
          }}
        >
          <span className="min-w-0 flex-1 truncate text-[12px] text-fg-muted">
            {selected.length ? `已选择 ${selected.length} 个条目` : "尚未选择条目"}
          </span>
          <button
            type="button"
            onClick={requestClose}
            className="h-9 shrink-0 cursor-pointer rounded-xl bg-brand px-5 text-[13px] font-medium text-on-brand transition hover:opacity-90 active:scale-[0.98]"
          >
            完成
          </button>
        </div>
      </section>
    </>,
    document.body,
  );
}
