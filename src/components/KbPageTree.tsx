/**
 * Notion 式页面树（知识库）。
 * - 缩进嵌套 + 折叠 / 展开（chevron）
 * - 行尾单个 ⋯ 菜单：新建子页 / 重命名 / 恢复自动标题 / 删除
 * - 拖拽（抓柄 ⠿，悬停显示）：
 *   - 同父行上 1/3 / 下 1/3 → before / after 精确重排（本地 order）
 *   - 行中间 或 跨级行上 → 变为该页的子页（改父，Notion 侧「重建+删旧」）
 *   - 拖到树顶部条 → 移到顶层
 * - 纯展示 + 回调；数据与同步由 AgentPanel / kbStore 负责
 *
 * 视觉：Tone 列表行（ToneListRow）+ 图标按钮；层级只用 padding-left 递增，
 * 行与行之间是细分隔线，不给节点画卡片。
 */
import { useMemo, useState, useEffect, useRef } from "react";
import { type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  kbParentKey,
  buildKbTreeRows,
  kbEntrySort,
  type KbEntryRecord,
} from "../lib/kb";
import { ToneButton, ToneEmptyState, ToneInput, ToneListRow, cx } from "./tone";

export type KbPageTreeRow = ReturnType<typeof buildKbTreeRows>[number];

type DropPos =
  | { type: "row"; id: string; pos: "before" | "after" | "child" }
  | { type: "root" };

export interface KbPageTreeProps {
  entries: KbEntryRecord[];
  activeId?: string;
  collapsed?: Set<string>;
  onToggleCollapse?: (id: string) => void;
  /** 点击页面名 → 打开编辑 */
  onOpen: (entry: KbEntryRecord) => void;
  /** 悬停 ⋯ → 新建子页 */
  onNewChild: (entry: KbEntryRecord) => void;
  /** 重命名（提交后由上层锁定标题并同步 Notion） */
  onRename: (id: string, name: string) => void;
  /** 恢复自动标题（清除 titleLocked） */
  onRestoreAutoTitle?: (id: string) => void;
  /** 删除页面 */
  onDelete: (entry: KbEntryRecord) => void;
  /** 同级重排（parentKey：子页 = 父 notionId；顶层 = ""） */
  onReorder: (parentKey: string, orderedIds: string[]) => void;
  /** 改父移动；parentId 缺省 = 移到顶层 */
  onMove: (id: string, parentId?: string) => void;
  /** 正在移动的条目 id（显示 loading 状态） */
  movingId?: string | null;
  /** 自定义空态（可选，默认内置） */
  empty?: ReactNode;
}

/** 层级缩进：4px 基准递增，不用固定宽度容器 */
const INDENT_STEP = 16;

export function KbPageTree({
  entries,
  activeId,
  collapsed,
  onToggleCollapse,
  onOpen,
  onNewChild,
  onRename,
  onRestoreAutoTitle,
  onDelete,
  onReorder,
  onMove,
  movingId,
  empty,
}: KbPageTreeProps) {
  // 排序：order 优先，回退 createdAt（与 kb.ts 共用同一规则）
  const sortFn = kbEntrySort;

  // 构建扁平行（depth + 折叠）：与「/」弹窗条目列表共用 buildKbTreeRows
  const rows = useMemo<KbPageTreeRow[]>(
    () => buildKbTreeRows(entries, collapsed),
    [entries, collapsed],
  );

  /** 某父组下全部条目 id（按当前顺序） */
  const groupOrderedIds = (parentKey: string): string[] =>
    entries
      .filter((e) => kbParentKey(e, entries) === parentKey)
      .sort(sortFn)
      .map((e) => e.id);

  // ---- 拖拽状态 ----
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropPos | null>(null);
  const dragParentKeyRef = useRef("");
  // ---- 重命名 / 菜单状态 ----
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);

  // 点击外部关闭 ⋯ 菜单
  useEffect(() => {
    if (!menuId) return;
    const h = (e: globalThis.MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || !el.closest(".kimo-kb-row-menu")) setMenuId(null);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [menuId]);

  // ---- 拖拽处理 ----
  const handleDragStart = (e: DragEvent, entry: KbEntryRecord) => {
    setDragId(entry.id);
    dragParentKeyRef.current = kbParentKey(entry, entries);
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", entry.id);
    } catch {
      /* 忽略 */
    }
  };
  const handleDragEnd = () => {
    setDragId(null);
    setDropTarget(null);
  };

  const handleRowDragOver = (e: DragEvent, row: KbPageTreeRow) => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = e.clientY - rect.top;
    const h = rect.height || 1;
    if (kbParentKey(row.entry, entries) === dragParentKeyRef.current) {
      const pos = y < h * 0.3 ? "before" : y > h * 0.7 ? "after" : "child";
      setDropTarget({ type: "row", id: row.entry.id, pos });
    } else {
      // 跨级：统一按「变为子页」
      setDropTarget({ type: "row", id: row.entry.id, pos: "child" });
    }
  };
  const handleRowDragLeave = (e: DragEvent) => {
    const cur = e.currentTarget as HTMLElement;
    const rel = e.relatedTarget as Node | null;
    if (rel && cur.contains(rel)) return;
    setDropTarget((d) => (d && d.type === "row" ? null : d));
  };
  const handleRowDrop = (e: DragEvent, row: KbPageTreeRow) => {
    if (!dragId) return;
    e.preventDefault();
    // 注意：不 stopPropagation，让文档级 drop（AgentPanel）重置文件拖放浮层
    const target = dropTarget;
    const id = dragId;
    setDropTarget(null);
    setDragId(null);
    if (!target || target.type !== "row") return;
    if (id === row.entry.id) return;
    const dragEntry = entries.find((x) => x.id === id);
    if (!dragEntry) return;
    const dragKey = kbParentKey(dragEntry, entries);
    if (target.pos === "child") {
      const rowKey = row.entry.notionId || row.entry.id || "";
      if (dragKey === rowKey) {
        // 已是其直接子页：移到该组末尾（重排）
        const ids = groupOrderedIds(rowKey);
        onReorder(rowKey, [...ids.filter((x) => x !== id), id]);
      } else {
        onMove(id, row.entry.id);
      }
      return;
    }
    // before / after：仅同父重排；跨级 → 保守语义变为子页
    const targetParent = kbParentKey(row.entry, entries);
    if (dragKey !== targetParent) {
      onMove(id, row.entry.id);
      return;
    }
    const ids = groupOrderedIds(targetParent);
    const without = ids.filter((x) => x !== id);
    const at = without.indexOf(row.entry.id);
    const insertAt = target.pos === "before" ? at : at + 1;
    without.splice(insertAt, 0, id);
    onReorder(targetParent, without);
  };

  // 拖到树顶部条 → 移到顶层（或根组末尾重排）
  const handleRootDrop = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    // 不 stopPropagation，让文档级 drop 重置文件拖放浮层
    const id = dragId;
    setDropTarget(null);
    setDragId(null);
    const dragEntry = entries.find((x) => x.id === id);
    if (!dragEntry) return;
    if (kbParentKey(dragEntry, entries) === "") {
      const ids = groupOrderedIds("");
      onReorder("", [...ids.filter((x) => x !== id), id]);
    } else {
      onMove(id);
    }
  };

  // ---- 重命名 ----
  const startRename = (entry: KbEntryRecord) => {
    setRenamingId(entry.id);
    setRenameDraft(entry.name);
    setMenuId(null);
  };
  const commitRename = () => {
    if (!renamingId) return;
    const t = renameDraft.trim();
    if (t) onRename(renamingId, t);
    setRenamingId(null);
  };
  const onRenameKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") commitRename();
    else if (e.key === "Escape") setRenamingId(null);
  };

  const isDrop = (row: KbPageTreeRow): boolean =>
    !!dropTarget && dropTarget.type === "row" && dropTarget.id === row.entry.id;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-1 pb-2"
      onDragOver={(e) => {
        if (dragId) e.preventDefault();
      }}
    >
      {/* 顶部拖放条：拖到此处 = 移到顶层 */}
      <div
        className={cx(
          "mx-1 mb-1 rounded-sm text-center text-meta transition-colors duration-[var(--dur-quick)]",
          dropTarget?.type === "root"
            ? "h-6 bg-accent-soft leading-6 text-accent outline-1 outline-dashed outline-accent"
            : dragId
              ? "h-4 leading-4 text-fg-muted"
              : "h-4 leading-4 text-transparent",
        )}
        onDragOver={(e) => {
          if (!dragId) return;
          e.preventDefault();
          e.stopPropagation();
          setDropTarget({ type: "root" });
        }}
        onDrop={handleRootDrop}
      >
        {dragId ? "拖到此处 → 移到顶层" : ""}
      </div>

      {rows.length === 0 ? (
        empty ? (
          <div className="px-3 py-8 text-center text-sub text-fg-muted">
            {empty}
          </div>
        ) : (
          <ToneEmptyState
            compact
            title={entries.length === 0 ? "还没有页面" : "没有可显示的页面"}
            description={
              entries.length === 0
                ? "点击下方「新建页面」开始，或用 Markdown 导入既有笔记。"
                : undefined
            }
          />
        )
      ) : (
        rows.map((row) => {
          const drop = isDrop(row);
          const dropPos =
            drop && dropTarget!.type === "row" ? dropTarget!.pos : null;
          const isMoving = movingId === row.entry.id;
          const selected = activeId === row.entry.id;
          const menuOpen = menuId === row.entry.id;
          return (
            <ToneListRow
              key={row.entry.id}
              selected={selected}
              aria-current={selected ? "page" : undefined}
              className={cx(
                "group relative min-h-9 gap-1 border-b border-line/60 last:border-b-0",
                "transition-colors duration-[var(--dur-quick)]",
                !selected && "hover:bg-[var(--tone-bg-hover)]",
                dropPos === "before" &&
                  "shadow-[inset_0_2px_0_0_var(--color-brand)]",
                dropPos === "after" &&
                  "shadow-[inset_0_-2px_0_0_var(--color-brand)]",
                dropPos === "child" && "outline-1 outline-dashed outline-brand",
                isMoving && "opacity-60",
              )}
              style={{
                paddingLeft: 4 + row.depth * INDENT_STEP,
                paddingRight: 4,
                paddingTop: 2,
                paddingBottom: 2,
              }}
              onDragOver={(e) => handleRowDragOver(e, row)}
              onDragLeave={handleRowDragLeave}
              onDrop={(e) => handleRowDrop(e, row)}
              onClick={() => {
                if (menuId) setMenuId(null);
                onOpen(row.entry);
              }}
            >
              {/* 拖拽抓柄（仅此可拖，避免点击误拖；悬停/聚焦可见） */}
              <span
                className="grid h-6 w-4 shrink-0 cursor-grab place-items-center rounded-sm text-fg-faint opacity-0 transition-opacity duration-[var(--dur-quick)] group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing"
                draggable
                onDragStart={(e) => handleDragStart(e, row.entry)}
                onDragEnd={handleDragEnd}
                onClick={(e) => e.stopPropagation()}
                title="拖拽移动"
                aria-hidden="true"
              >
                <svg
                  className="h-3 w-3"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <circle cx="9" cy="6" r="1.5" />
                  <circle cx="15" cy="6" r="1.5" />
                  <circle cx="9" cy="12" r="1.5" />
                  <circle cx="15" cy="12" r="1.5" />
                  <circle cx="9" cy="18" r="1.5" />
                  <circle cx="15" cy="18" r="1.5" />
                </svg>
              </span>

              {/* 折叠箭头：Tone 图标按钮，无子页时用等宽占位保持对齐 */}
              {row.hasChildren ? (
                <ToneButton
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  title={
                    collapsed?.has(row.entry.id) ? "展开子页面" : "收起子页面"
                  }
                  aria-label={
                    collapsed?.has(row.entry.id) ? "展开子页面" : "收起子页面"
                  }
                  aria-expanded={!collapsed?.has(row.entry.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCollapse?.(row.entry.id);
                  }}
                >
                  <svg
                    className={cx(
                      "h-3.5 w-3.5 transition-transform",
                      collapsed?.has(row.entry.id) ? "" : "rotate-90",
                    )}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </ToneButton>
              ) : (
                <span className="h-8 w-8 shrink-0" aria-hidden="true" />
              )}

              {renamingId === row.entry.id ? (
                <div
                  className="min-w-0 flex-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <ToneInput
                    autoFocus
                    size="sm"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={onRenameKey}
                    onBlur={commitRename}
                    aria-label="重命名页面"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(row.entry);
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  title={
                    row.entry.titleLocked
                      ? `${row.entry.name}（手动重命名）`
                      : row.entry.name
                  }
                >
                  <svg
                    className="h-3.5 w-3.5 shrink-0 text-fg-faint"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
                    />
                  </svg>
                  <span className="min-w-0 truncate text-sub text-fg">
                    {row.entry.name}
                  </span>
                  {isMoving && (
                    <span className="shrink-0 text-meta text-fg-faint">
                      移动中…
                    </span>
                  )}
                </button>
              )}

              {/* 行尾操作：桌面 hover / 键盘聚焦才浮现，窄屏常驻（无 hover） */}
              <span
                className={cx(
                  "flex shrink-0 items-center gap-0.5 transition-opacity duration-[var(--dur-quick)]",
                  menuOpen
                    ? "opacity-100"
                    : "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100",
                )}
                onClick={(e) => e.stopPropagation()}
              >
                <ToneButton
                  variant="ghost"
                  size="icon-sm"
                  title="更多操作"
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuId(menuOpen ? null : row.entry.id)}
                >
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <circle cx="5" cy="12" r="1.6" />
                    <circle cx="12" cy="12" r="1.6" />
                    <circle cx="19" cy="12" r="1.6" />
                  </svg>
                </ToneButton>
                <ToneButton
                  variant="ghost"
                  size="icon-sm"
                  title="删除页面"
                  aria-label={`删除「${row.entry.name}」`}
                  onClick={() => {
                    setMenuId(null);
                    onDelete(row.entry);
                  }}
                >
                  <svg
                    className="h-3.5 w-3.5 text-danger"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 7h16M9 7V5.5A1.5 1.5 0 0110.5 4h3A1.5 1.5 0 0115 5.5V7m-8 0l.7 11.2A2 2 0 009.7 20h4.6a2 2 0 002-1.8L17 7"
                    />
                  </svg>
                </ToneButton>
              </span>

              {/* ⋯ 菜单 */}
              {menuOpen && (
                <div
                  role="menu"
                  aria-label="页面操作"
                  className="kimo-kb-row-menu absolute right-1 top-full z-[var(--z-dropdown)] mt-0.5 flex w-40 animate-[kpop_var(--dur-quick)_var(--ease-soft)] flex-col rounded-[var(--tone-radius-sm)] border border-line bg-surface-raised p-1 shadow-float"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-sub text-fg-muted transition-colors hover:bg-[var(--tone-bg-hover)] hover:text-fg"
                    onClick={() => {
                      setMenuId(null);
                      onNewChild(row.entry);
                    }}
                  >
                    新建子页面
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-sub text-fg-muted transition-colors hover:bg-[var(--tone-bg-hover)] hover:text-fg"
                    onClick={() => startRename(row.entry)}
                  >
                    重命名
                  </button>
                  {row.entry.titleLocked && (
                    <button
                      type="button"
                      role="menuitem"
                      className="w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-sub text-fg-muted transition-colors hover:bg-[var(--tone-bg-hover)] hover:text-fg"
                      onClick={() => {
                        onRestoreAutoTitle?.(row.entry.id);
                        setMenuId(null);
                      }}
                    >
                      恢复自动标题
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-sub text-danger transition-colors hover:bg-[var(--tone-bg-hover)]"
                    onClick={() => {
                      setMenuId(null);
                      onDelete(row.entry);
                    }}
                  >
                    删除
                  </button>
                </div>
              )}
            </ToneListRow>
          );
        })
      )}
    </div>
  );
}
