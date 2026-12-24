/**
 * 统一工作区
 * ------------------------------------------------------------------
 * 资料（知识库）/ 学习内容 / AI 产物 共用一套「列表 + 详情」双栏：
 * 左侧是分类 + 搜索与分隔线列表，右侧是阅读式详情；
 * 移动端先在列表里点选，再整屏切到详情（可返回）。
 * 数据仍来自各自原有存储，这里只读聚合，不改写业务数据。
 */

import { memo, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { downloadText } from "../../lib/kb";
import { removeArtifact } from "../../lib/artifacts";
import { loadItemDetail, workspaceKindLabel } from "../../lib/workspace/items";
import type {
  WorkspaceItem,
  WorkspaceItemKind,
} from "../../lib/workspace/types";
import { useWorkspace } from "../../lib/workspace/useWorkspace";

const CATEGORY_LABELS: Record<WorkspaceItemKind | "all", string> = {
  all: "全部",
  material: "资料",
  study: "学习",
  artifact: "产物",
};

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60_000) return "刚刚";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (d.toDateString() === new Date().toDateString()) {
      return d.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleDateString("zh-CN", {
      month: "numeric",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

/** 条目图标（列表用；尺寸由 className 控制） */
function ItemIcon({
  kind,
  className = "h-[15px] w-[15px]",
}: {
  kind: WorkspaceItemKind;
  className?: string;
}) {
  const common = {
    className,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (kind === "material") {
    return (
      <svg {...common}>
        <path d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
      </svg>
    );
  }
  if (kind === "study") {
    return (
      <svg {...common}>
        <path d="M12 6.5l8 4-8 4-8-4 8-4z" />
        <path d="M6 12.5V17c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-4.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6M8 13h8M8 17h6" />
    </svg>
  );
}

/** 顶部工具按钮：统一 32px 触达区域 */
function IconButton({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={
        "grid h-8 w-8 shrink-0 cursor-pointer place-content-center rounded-md text-fg-muted transition hover:bg-sunken hover:text-fg active:scale-95 disabled:cursor-default disabled:opacity-40 " +
        (className || "")
      }
    >
      <svg
        className="h-4 w-4"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

const ItemMarkdown = memo(function ItemMarkdown({
  content,
}: {
  content: string;
}) {
  return (
    <div className="markdown-body kimo-panel">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
});

export interface WorkspaceViewProps {
  pageId: number;
  sessionId: string;
  onOpenItem: (item: WorkspaceItem) => void;
}

export function WorkspaceView({
  pageId,
  sessionId,
  onOpenItem,
}: WorkspaceViewProps) {
  const ws = useWorkspace(pageId);
  const [category, setCategory] = useState<WorkspaceItemKind | "all">("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const prevSearchOpen = useRef(searchOpen);

  const counts = ws.counts;
  const activeItem = useMemo(
    () => (activeKey ? ws.items.find((item) => item.key === activeKey) : undefined),
    [activeKey, ws.items],
  );
  const detail = useMemo(
    () => (activeItem ? loadItemDetail(activeItem, pageId) : null),
    [activeItem, pageId],
  );

  // 条目被删除 / 数据刷新后选中项失效：回到列表
  useEffect(() => {
    if (activeKey && !ws.items.some((item) => item.key === activeKey))
      setActiveKey(null);
  }, [activeKey, ws.items]);

  // 搜索框只在用户主动展开时聚焦
  useEffect(() => {
    if (searchOpen && !prevSearchOpen.current) searchRef.current?.focus();
    prevSearchOpen.current = searchOpen;
  }, [searchOpen]);

  // 切换分类 / 关键词时回到列表顶部
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [category, ws.query]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const allCategories: { id: WorkspaceItemKind | "all"; count: number }[] = [
    { id: "all", count: counts.all },
    { id: "material", count: counts.material },
    { id: "study", count: counts.study },
    { id: "artifact", count: counts.artifact },
  ];
  const categories = allCategories.filter(
    (c) => c.id === "all" || c.count > 0,
  );

  const chooseCategory = (next: WorkspaceItemKind | "all") => {
    setCategory(next);
    ws.setKind(next);
    setActiveKey(null);
  };

  const exportItem = (item: WorkspaceItem) => {
    const body = loadItemDetail(item, pageId).content;
    const safe =
      item.title.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60) || "工作区内容";
    downloadText(`${safe}.md`, `# ${item.title}\n\n${body}\n`);
  };

  const copyItem = () => {
    if (!detail?.content) return;
    try {
      const task = navigator.clipboard?.writeText(detail.content);
      if (task) void task.then(() => setCopied(true)).catch(() => {});
    } catch {
      /* 剪贴板不可用时静默 */
    }
  };

  const deleteItem = (item: WorkspaceItem) => {
    if (item.kind !== "artifact") return;
    removeArtifact(pageId, item.ref.sessionId || sessionId, item.ref.id);
    ws.refresh();
    setActiveKey(null);
  };

  return (
    <div className="flex h-full min-h-0 bg-surface">
      {/* 左：列表（移动端选中详情后隐藏） */}
      <aside
        className={
          (activeKey ? "hidden lg:flex" : "flex") +
          " min-h-0 w-full flex-col lg:w-[320px] lg:shrink-0 lg:border-r lg:border-line/50"
        }
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line/40 px-3 pb-0.5 pt-2">
          <nav
            className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto"
            role="tablist"
            aria-label="工作区分类"
          >
            {categories.map((c) => {
              const active = category === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => chooseCategory(c.id)}
                  className={
                    "relative shrink-0 cursor-pointer pb-1.5 pt-0.5 text-meta transition " +
                    (active
                      ? "font-medium text-fg"
                      : "text-fg-muted hover:text-fg")
                  }
                >
                  {CATEGORY_LABELS[c.id]}
                  <span className="ml-1 text-xs font-normal tabular-nums text-fg-faint">
                    {c.count}
                  </span>
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-[1.5px] rounded-full bg-fg" />
                  )}
                </button>
              );
            })}
          </nav>
          <button
            type="button"
            onClick={() => {
              const next = !searchOpen;
              if (!next) ws.setQuery("");
              setSearchOpen(next);
            }}
            title={searchOpen ? "关闭搜索" : "搜索"}
            aria-label={searchOpen ? "关闭搜索" : "搜索"}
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

        {searchOpen && (
          <div className="shrink-0 animate-[kfade_0.18s_var(--ease-soft)] px-3 pb-1.5 pt-1">
            <div className="flex h-8 items-center gap-2 rounded-control bg-sunken px-2.5">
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
                ref={searchRef}
                value={ws.query}
                onChange={(e) => ws.setQuery(e.target.value)}
                placeholder="搜索"
                className="min-w-0 flex-1 bg-transparent text-meta text-fg outline-none placeholder:text-fg-muted"
              />
              {ws.query && (
                <button
                  type="button"
                  onClick={() => ws.setQuery("")}
                  aria-label="清空搜索"
                  className="shrink-0 cursor-pointer text-xs leading-none text-fg-muted transition hover:text-fg"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )}

        {ws.error ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <p className="text-meta text-fg">读取失败：{ws.error}</p>
            <button
              type="button"
              onClick={ws.refresh}
              className="mt-2 cursor-pointer text-xs text-accent transition hover:opacity-80"
            >
              重试
            </button>
          </div>
        ) : ws.items.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-10 text-center">
            <p className="text-sub font-medium text-fg">还没有内容</p>
            <p className="mt-1.5 max-w-[200px] text-xs leading-relaxed text-fg-muted">
              在对话里整理资料或生成内容后，会出现在这里。
            </p>
          </div>
        ) : ws.filtered.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center px-8 pt-14 text-center">
            <p className="text-meta text-fg">没有匹配内容</p>
            {ws.query && (
              <button
                type="button"
                onClick={() => ws.setQuery("")}
                className="mt-3 cursor-pointer text-xs text-accent transition hover:opacity-80"
              >
                清空搜索
              </button>
            )}
          </div>
        ) : (
          <ul
            ref={listRef}
            className="min-h-0 flex-1 divide-y divide-line/40 overflow-y-auto overscroll-contain"
          >
            {ws.filtered.map((item) => {
              const active = item.key === activeKey;
              return (
                <li
                  key={item.key}
                  className={
                    "transition-colors " +
                    (active ? "bg-sunken/60" : "hover:bg-sunken/40")
                  }
                >
                  <button
                    type="button"
                    onClick={() => setActiveKey(item.key)}
                    className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left"
                  >
                    <ItemIcon
                      kind={item.kind}
                      className="mt-[3px] h-[15px] w-[15px] shrink-0 text-fg-muted"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sub font-medium leading-snug text-fg">
                        {item.title}
                      </span>
                      <span className="mt-0.5 line-clamp-2 text-xs leading-[1.55] text-fg-muted">
                        {item.summary}
                      </span>
                      <span className="mt-1 flex items-center gap-1.5 text-xs text-fg-faint">
                        <span>{workspaceKindLabel(item.kind)}</span>
                        <span aria-hidden>·</span>
                        <span>{formatTime(item.updatedAt)}</span>
                        {item.progress ? (
                          <>
                            <span aria-hidden>·</span>
                            <span>{item.progress.pct}%</span>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      {/* 右：详情（移动端未选中时隐藏） */}
      <section
        className={
          (activeKey ? "flex" : "hidden lg:flex") +
          " min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        {activeItem ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <article className="flex min-h-full flex-col">
            <header className="sticky top-0 z-[var(--z-content)] flex h-11 shrink-0 items-center gap-1 border-b border-line/50 bg-surface px-2">
              <IconButton label="返回列表" onClick={() => setActiveKey(null)}>
                <path d="M15 18l-6-6 6-6" />
              </IconButton>
              <span className="text-xs font-medium text-fg-muted">
                {workspaceKindLabel(activeItem.kind)}
              </span>
              <div className="ml-auto flex items-center gap-0.5">
                <IconButton
                  label={copied ? "已复制" : "复制"}
                  onClick={copyItem}
                  disabled={!detail?.content}
                >
                  {copied ? (
                    <path d="M20 6L9 17l-5-5" />
                  ) : (
                    <path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  )}
                </IconButton>
                <IconButton label="导出" onClick={() => exportItem(activeItem)}>
                  <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
                </IconButton>
                {activeItem.kind === "artifact" && (
                  <IconButton
                    label="删除"
                    onClick={() => deleteItem(activeItem)}
                    className="hover:!text-danger"
                  >
                    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 001 1h8a1 1 0 001-1l1-13M9 7V4h6v3" />
                  </IconButton>
                )}
              </div>
            </header>

            <div className="kimo-artifact mx-auto w-full max-w-[70ch] flex-1 px-4 pb-10 pt-5 sm:px-6">
              <header className="mb-4">
                <h1 className="break-words text-title-sm font-semibold leading-[1.45] tracking-[-0.01em] text-fg">
                  {activeItem.title}
                </h1>
                <p className="mt-1.5 text-xs text-fg-muted">
                  {[
                    workspaceKindLabel(activeItem.kind),
                    formatTime(activeItem.updatedAt),
                    detail?.meta || "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {activeItem.progress ? (
                  <div className="mt-2.5 max-w-[240px]">
                    <div className="h-1 overflow-hidden rounded-full bg-sunken">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-[var(--dur-base)]"
                        style={{ width: `${activeItem.progress.pct}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-fg-faint">
                      {activeItem.progress.done}/{activeItem.progress.total} 已完成
                    </p>
                  </div>
                ) : null}
              </header>

              {detail?.content ? (
                <ItemMarkdown content={detail.content} />
              ) : (
                <p className="py-10 text-center text-xs text-fg-muted">
                  （无内容）
                </p>
              )}

              <footer className="mt-8 border-t border-line/50 pt-4 text-xs">
                <button
                  type="button"
                  onClick={() => onOpenItem(activeItem)}
                  className="cursor-pointer text-fg transition hover:underline"
                >
                  打开原文
                </button>
              </footer>
            </div>
          </article>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-8">
            <p className="text-xs text-fg-muted">选择左侧内容查看</p>
          </div>
        )}
      </section>
    </div>
  );
}
