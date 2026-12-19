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
import { ToneButton, ToneEmptyState, ToneInput, ToneListRow, cx } from "./tone";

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

/** 单行：按钮语义 + Tone 列表行外观（选中态 = 已加入待发送） */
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
      className="block w-full cursor-pointer text-left"
    >
      <ToneListRow
        selected={checked}
        className={cx(
          "min-h-9 gap-2.5 transition-colors duration-[var(--dur-quick)]",
          !checked && "hover:bg-[var(--tone-bg-hover)]",
        )}
        style={{ paddingLeft: 8 + depth * 16, paddingTop: 4, paddingBottom: 4 }}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cx(
              "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-sm border transition",
              checked
                ? "border-brand bg-brand text-on-brand"
                : "border-line-strong text-transparent",
            )}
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
            <NotionIcon className="h-3.5 w-3.5 shrink-0 text-fg-faint" />
          )}
          <span
            className={cx(
              "min-w-0 truncate text-sub",
              checked ? "font-medium text-fg" : "text-fg-muted",
            )}
            title={note.title}
          >
            {note.title}
          </span>
        </span>
      </ToneListRow>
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
          "fixed inset-0 z-[var(--z-popover)] " +
          (isMobile
            ? "bg-[var(--tone-scrim)] " +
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
          "fixed z-[var(--z-popover)] flex min-h-0 flex-col overflow-hidden " +
          (isMobile
            ? "inset-x-0 rounded-t-[var(--tone-radius-xl)] border-t border-line/60 bg-surface shadow-[var(--tone-shadow-popover)] " +
              (closing
                ? "animate-[kbSheetOut_0.19s_ease-in_forwards]"
                : "animate-[kbSheetIn_0.28s_var(--ease-soft)]")
            : "rounded-card border border-line bg-surface shadow-float " +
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
            <h2 className="min-w-0 flex-1 truncate text-body font-semibold tracking-[-0.01em] text-fg">
              知识库
              <span className="ml-2 text-meta font-normal text-fg-muted">
                已选 {selected.length}
              </span>
            </h2>
          </div>
        </div>

        {/* 搜索固定在列表外，列表滚动时不会消失 */}
        <div className="shrink-0 px-4 pb-2 md:px-3">
          <ToneInput
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setShowAll(false);
            }}
            onClear={() => {
              setQuery("");
              setShowAll(false);
            }}
            placeholder="搜索条目"
            aria-label="搜索知识库条目"
            leadingIcon={
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
              </svg>
            }
          />
        </div>

        {/* 唯一滚动区域：固定头部/搜索/底部，列表独立滚动 */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1">
          {notes.length === 0 ? (
            <ToneEmptyState
              compact
              title="暂无条目"
              description="先在知识库新建页面，再回来选择。"
            />
          ) : displayRows.length === 0 ? (
            <ToneEmptyState
              compact
              title="未找到匹配条目"
              description="换个关键词试试。"
            />
          ) : (
            <div className="flex flex-col gap-0.5">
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
            <ToneButton
              variant="ghost"
              size="sm"
              className="mt-1 w-full"
              onClick={() => setShowAll(true)}
            >
              展开全部 {displayRows.length} 条
            </ToneButton>
          )}
        </div>

        {/* 底部操作固定；包含 iPhone Home Indicator 安全区 */}
        <div
          className="flex shrink-0 items-center gap-2 border-t border-line/60 px-4 pt-3 md:px-3"
          style={{
            paddingBottom: isMobile
              ? "max(12px, env(safe-area-inset-bottom))"
              : "12px",
          }}
        >
          <span className="min-w-0 flex-1 truncate text-meta text-fg-muted">
            {selected.length ? `已选择 ${selected.length} 个条目` : "尚未选择条目"}
          </span>
          <ToneButton variant="secondary" size="sm" onClick={requestClose}>
            取消
          </ToneButton>
          <ToneButton variant="primary" size="sm" onClick={requestClose}>
            完成
          </ToneButton>
        </div>
      </section>
    </>,
    document.body,
  );
}
