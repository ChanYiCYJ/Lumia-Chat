import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Artifact, ArtifactKind } from "../lib/artifacts";
import { artifactKindLabel, artifactSummary } from "../lib/artifacts";
import { ArtifactKindIcon } from "./ArtifactDetail";

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    const now = new Date();
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60_000) return "刚刚";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleDateString(
      "zh-CN",
      d.getFullYear() === now.getFullYear()
        ? { month: "numeric", day: "numeric" }
        : { year: "numeric", month: "numeric", day: "numeric" },
    );
  } catch {
    return "";
  }
}

/** 分类：文档=较完整的长内容，笔记=简短记录；搜索/图片等只在「全部」中展示 */
export type ArtifactCategory = "all" | "doc" | "note";

function categoryOf(kind: ArtifactKind): "doc" | "note" | "other" {
  if (kind === "note") return "note";
  if (kind === "doc" || kind === "article" || kind === "web" || kind === "kb") {
    return "doc";
  }
  return "other";
}

const CATEGORY_LABELS: Record<ArtifactCategory, string> = {
  all: "全部",
  doc: "文档",
  note: "笔记",
};

function menuPosition(rect: DOMRect, width = 132): { left: number; top: number } {
  const left = Math.max(
    8,
    Math.min(rect.right - width, window.innerWidth - width - 8),
  );
  const top =
    rect.bottom + 4 + 44 > window.innerHeight
      ? Math.max(8, rect.top - 48)
      : rect.bottom + 4;
  return { left, top };
}

/**
 * 产物列表（会话产物面板）
 * ------------------------------------------------------------------
 * 轻量纵向列表：单行工具条（分类 + 搜索），条目以分隔线区分，
 * 删除等管理操作收进 ⋯ 菜单。
 * 分类 / 搜索 / 滚动位置由外层持有，切换 Live2D 等页面后返回可原样恢复。
 */
export function ArtifactList({
  items,
  activeId,
  onSelect,
  onDelete,
  category,
  onCategoryChange,
  query,
  onQueryChange,
  searchOpen,
  onSearchOpenChange,
  scrollTopRef,
}: {
  items: Artifact[];
  activeId?: string;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  category: ArtifactCategory;
  onCategoryChange: (c: ArtifactCategory) => void;
  query: string;
  onQueryChange: (q: string) => void;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  /** 列表滚动位置（跨页面/详情切换保留） */
  scrollTopRef?: { current: number };
}) {
  const [menu, setMenu] = useState<{
    id: string;
    left: number;
    top: number;
  } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const prevSearchOpen = useRef(searchOpen);

  const counts = useMemo(() => {
    let doc = 0;
    let note = 0;
    for (const a of items) {
      const c = categoryOf(a.kind);
      if (c === "doc") doc += 1;
      else if (c === "note") note += 1;
    }
    return { all: items.length, doc, note };
  }, [items]);

  const shown = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return items.filter((a) => {
      if (category !== "all" && categoryOf(a.kind) !== category) return false;
      return (
        !kw ||
        a.title.toLowerCase().includes(kw) ||
        (a.topic || "").toLowerCase().includes(kw) ||
        a.content.toLowerCase().includes(kw)
      );
    });
  }, [items, category, query]);

  // 搜索框只在用户主动展开时聚焦；切回产物页恢复展开态时不弹键盘
  useEffect(() => {
    if (searchOpen && !prevSearchOpen.current) searchInputRef.current?.focus();
    prevSearchOpen.current = searchOpen;
  }, [searchOpen]);

  // 当前分类被删空时回到「全部」，避免筛选栏隐藏后无法切回
  useEffect(() => {
    if (category !== "all" && counts[category] === 0) onCategoryChange("all");
  }, [category, counts, onCategoryChange]);

  // 筛选条件真正变化时才回到列表顶部（不能用 mounted 守卫：StrictMode 双执行会误判）
  const prevFilter = useRef({ category, query });
  useEffect(() => {
    const prev = prevFilter.current;
    if (prev.category === category && prev.query === query) return;
    prevFilter.current = { category, query };
    if (scrollTopRef) scrollTopRef.current = 0;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [category, query, scrollTopRef]);

  // 挂载时恢复滚动位置（从详情或 Live2D 返回）
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && scrollTopRef) el.scrollTop = scrollTopRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu]);

  const hasCategories = counts.doc > 0 || counts.note > 0;
  const showToolbar = items.length > 0 || searchOpen;
  const toggleSearch = () => {
    const next = !searchOpen;
    if (!next) onQueryChange("");
    onSearchOpenChange(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 工具条：分类（左）+ 搜索（右）；分类只在存在文档/笔记时出现 */}
      {showToolbar && (
        <div
          className={
            "flex shrink-0 items-center gap-2 px-3 pt-1.5 " +
            (hasCategories ? "border-b border-line/40 pb-0.5" : "pb-1.5")
          }
        >
          {hasCategories ? (
            <nav className="flex min-w-0 flex-1 items-center gap-4">
              {(["all", "doc", "note"] as ArtifactCategory[])
                .filter((c) => c === "all" || counts[c] > 0)
                .map((c) => {
                  const active = category === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onCategoryChange(c)}
                      aria-pressed={active}
                      className={
                        "relative shrink-0 cursor-pointer pb-1.5 pt-0.5 text-meta transition " +
                        (active
                          ? "font-medium text-fg"
                          : "text-fg-muted hover:text-fg")
                      }
                    >
                      {CATEGORY_LABELS[c]}
                      <span className="ml-1 text-xs font-normal tabular-nums text-fg-faint">
                        {counts[c]}
                      </span>
                      {active && (
                        <span className="absolute inset-x-0 bottom-0 h-[1.5px] rounded-full bg-fg" />
                      )}
                    </button>
                  );
                })}
            </nav>
          ) : (
            <span className="min-w-0 flex-1" />
          )}
          <button
            type="button"
            onClick={toggleSearch}
            title={searchOpen ? "关闭搜索" : "搜索产物"}
            aria-label={searchOpen ? "关闭搜索" : "搜索产物"}
            aria-expanded={searchOpen}
            className={
              "grid h-7 w-7 shrink-0 cursor-pointer place-content-center rounded-md transition " +
              (searchOpen
                ? "bg-sunken text-fg"
                : "text-fg-muted hover:bg-sunken hover:text-fg")
            }
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}

      {/* 搜索：默认收起，展开时带轻微淡入 */}
      {searchOpen && (
        <div className="shrink-0 animate-[kfade_0.18s_var(--ease-soft)] px-3 pb-1.5 pt-1">
          <div className="flex h-8 items-center gap-2 rounded-control border border-line bg-surface px-2.5">
            <svg
              className="h-3.5 w-3.5 shrink-0 text-fg-muted"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
            </svg>
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="搜索标题或正文"
              className="min-w-0 flex-1 bg-transparent text-meta text-fg outline-none placeholder:text-fg-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => onQueryChange("")}
                aria-label="清空搜索"
                className="shrink-0 cursor-pointer text-xs leading-none text-fg-muted transition hover:text-fg"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      )}

      {/* 空态 / 无结果 */}
      {!items.length ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-10 text-center">
          <span className="mb-3 grid h-10 w-10 place-items-center rounded-card border border-line bg-surface text-fg-faint">
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 7.5A1.5 1.5 0 015.5 6h4l1.8 2H18.5A1.5 1.5 0 0120 9.5v8A1.5 1.5 0 0118.5 19h-13A1.5 1.5 0 014 17.5v-10z" />
            </svg>
          </span>
          <p className="text-sub font-medium text-fg">还没有产物</p>
          <p className="mt-1.5 max-w-[220px] text-xs leading-relaxed text-fg-muted">
            在对话里生成的文章、文档或笔记，保存后会出现在这里。
          </p>
        </div>
      ) : shown.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center px-8 pt-14 text-center">
          <p className="text-meta text-fg">没有找到相关产物</p>
          <p className="mt-1 text-xs text-fg-muted">换个关键词试试</p>
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              className="mt-3 cursor-pointer text-xs text-accent transition hover:opacity-80"
            >
              清空搜索
            </button>
          )}
        </div>
      ) : (
        <ul
          ref={listRef}
          onScroll={(e) => {
            if (scrollTopRef) scrollTopRef.current = e.currentTarget.scrollTop;
          }}
          className="min-h-0 flex-1 divide-y divide-line/40 overflow-y-auto overscroll-contain"
        >
          {shown.map((a) => {
            const active = a.id === activeId;
            return (
              <li
                key={a.id}
                className={
                  "group relative transition-colors " +
                  (active ? "bg-[var(--tone-bg-selected)]" : "hover:bg-[var(--tone-bg-hover)]")
                }
              >
                <button
                  type="button"
                  onClick={() => onSelect(a.id)}
                  className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 pr-11 text-left"
                >
                  <ArtifactKindIcon
                    kind={a.kind}
                    className="mt-[3px] h-[15px] w-[15px] shrink-0 text-fg-muted"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sub font-medium leading-snug text-fg">
                      {a.title || "未命名产物"}
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-xs leading-[1.55] text-fg-muted">
                      {artifactSummary(a)}
                    </span>
                    <span className="mt-1 flex items-center gap-1.5 text-xs text-fg-faint">
                      <span>{artifactKindLabel(a.kind)}</span>
                      <span aria-hidden>·</span>
                      <span>{formatTime(a.updatedAt)}</span>
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenu({ id: a.id, ...menuPosition(rect) });
                  }}
                  title="更多操作"
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-content-center rounded-md text-fg-faint transition hover:bg-sunken hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                >
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <path
                      strokeLinecap="round"
                      d="M6 12h.01M12 12h.01M18 12h.01"
                    />
                  </svg>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* 更多菜单：固定定位，避免被列表滚动容器裁切 */}
      {menu && (
        <>
          <div
            className="fixed inset-0 z-[var(--z-backdrop)]"
            onMouseDown={() => setMenu(null)}
            aria-hidden
          />
          <div
            role="menu"
            className="fixed z-[var(--z-modal)] min-w-[132px] rounded-card border border-line bg-surface p-1 shadow-[var(--tone-shadow-popover)]"
            style={{ left: menu.left, top: menu.top }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onDelete(menu.id);
                setMenu(null);
              }}
              className="flex w-full cursor-pointer items-center rounded-control px-2.5 py-1.5 text-left text-meta text-danger transition hover:bg-danger/10"
            >
              删除产物
            </button>
          </div>
        </>
      )}
    </div>
  );
}
