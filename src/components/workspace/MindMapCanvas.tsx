/**
 * 会话思维导图视图（非 Tone 分支：沿用项目现有 token 与 ui.tsx 组件）
 * ------------------------------------------------------------------
 * 只负责展示与交互：数据、合并、持久化都在 src/lib/workspace 里，两种 UI 分支共用。
 * 展示的是面向用户的结构化摘要（主题/问题/结论/概念/待办/来源），不是模型逐字思考。
 */

import { useState } from "react";
import type { MindMapDoc, MindMapNode, MindMapNodeStatus, MindMapSourceRef } from "../../lib/workspace/types";
import type { MindMapRow } from "../../lib/workspace/mindmap";
import { mindmapKindLabel } from "../../lib/workspace/mindmap";
import {
  buildMindMapNodePrompt,
  type MindMapNodeAction,
} from "../../lib/workspace/workspaceAsk";
import { Badge, EmptyState, IconButton, chipCls, chipOff, chipOn, inputCls } from "../ui";

const SOURCE_LABEL: Record<MindMapSourceRef["type"], string> = {
  message: "对话",
  artifact: "产物",
  kb: "资料",
  study: "学习",
  url: "链接",
};

const KIND_TONE: Record<
  MindMapNode["kind"],
  "gray" | "blue" | "green" | "amber" | "violet"
> = {
  topic: "blue",
  question: "violet",
  conclusion: "green",
  concept: "gray",
  todo: "amber",
  source: "gray",
};

export interface MindMapCanvasProps {
  doc: MindMapDoc;
  rows: MindMapRow[];
  compact?: boolean;
  emptyHint?: string;
  onToggle: (id: string, collapsed?: boolean) => void;
  onRename: (id: string, title: string) => void;
  onEditSummary: (id: string, summary: string) => void;
  onStatus?: (id: string, status: MindMapNodeStatus) => void;
  onDelete: (id: string) => void;
  onAddChild: (parentId: string, title: string) => void;
  onJumpMessage: (id: string) => void;
  onOpenSource: (ref: MindMapSourceRef) => void;
  onAskAI: (prompt: string) => void;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`h-3.5 w-3.5 transition-transform duration-[var(--dur-quick)] ${open ? "rotate-90" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function MindMapCanvas({
  doc,
  rows,
  compact = false,
  emptyHint = "每轮回复完成后会按当前会话自动更新",
  onToggle,
  onRename,
  onEditSummary,
  onStatus,
  onDelete,
  onAddChild,
  onJumpMessage,
  onOpenSource,
  onAskAI,
}: MindMapCanvasProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [summaryId, setSummaryId] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!rows.length) {
    return (
      <EmptyState
        title="还没有形成导图"
        description={emptyHint}
      />
    );
  }

  const submitRename = (id: string) => {
    const value = draft.trim();
    if (value) onRename(id, value);
    setEditingId(null);
  };

  const submitSummary = (id: string) => {
    onEditSummary(id, summaryDraft.trim());
    setSummaryId(null);
  };

  const submitChild = (parentId: string) => {
    const value = newTitle.trim();
    if (value) onAddChild(parentId, value);
    setNewTitle("");
    setAddingTo(null);
  };

  const ask = (node: MindMapNode, action: MindMapNodeAction) => {
    onAskAI(buildMindMapNodePrompt(action, node.title, node.summary));
  };

  return (
    <div
      role="tree"
      aria-label="会话思维导图"
      className={compact ? "space-y-0.5" : "space-y-1"}
    >
      {rows.map(({ node, depth, hasChildren }) => {
        const selected = selectedId === node.id;
        const editing = editingId === node.id;
        const editingSummary = summaryId === node.id;
        return (
          <div key={node.id} className="relative" role="none">
            <div
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={hasChildren ? !node.collapsed : undefined}
              aria-selected={selected}
              tabIndex={0}
              onClick={() => setSelectedId(selected ? null : node.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedId(selected ? null : node.id);
                }
              }}
              style={{ marginLeft: depth * (compact ? 12 : 18) }}
              className={`group flex cursor-pointer items-start gap-1.5 rounded-control px-1.5 py-1 transition-colors duration-[var(--dur-quick)] ${
                selected ? "bg-accent-soft/60" : "hover:bg-sunken/70"
              }`}
            >
              <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center text-fg-faint">
                {hasChildren ? (
                  <button
                    type="button"
                    aria-label={node.collapsed ? "展开节点" : "折叠节点"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggle(node.id);
                    }}
                    className="grid h-5 w-5 cursor-pointer place-items-center rounded-[6px] hover:bg-sunken hover:text-fg"
                  >
                    <Chevron open={!node.collapsed} />
                  </button>
                ) : (
                  <span className="block h-1 w-1 rounded-full bg-line-strong" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={KIND_TONE[node.kind]}>{mindmapKindLabel(node.kind)}</Badge>
                  {editing ? (
                    <input
                      autoFocus
                      value={draft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={() => submitRename(node.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") submitRename(node.id);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      aria-label="节点标题"
                      className="min-w-[8rem] flex-1 rounded-[8px] border border-line bg-surface px-2 py-0.5 text-sub text-fg outline-none focus:border-accent"
                    />
                  ) : (
                    <span className="text-sub leading-snug text-fg">{node.title}</span>
                  )}
                  {node.status === "speculative" ? (
                    <span className="text-[11px] text-amber-700 dark:text-amber-400">
                      待确认
                    </span>
                  ) : null}
                  {node.revision ? (
                    <span className="text-[11px] text-fg-faint">
                      修订 {node.revision}
                    </span>
                  ) : null}
                </span>
                {!compact && node.summary && !editingSummary ? (
                  <span className="mt-0.5 block text-xs leading-relaxed text-fg-muted line-clamp-2">
                    {node.summary}
                  </span>
                ) : null}
                {compact && node.summary && node.summary !== node.title ? (
                  <span className="mt-0.5 block text-[11px] leading-snug text-fg-faint line-clamp-1">
                    {node.summary}
                  </span>
                ) : null}
              </span>
              <span
                className={
                  "flex shrink-0 items-center gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 " +
                  (compact ? "opacity-100" : "opacity-0")
                }
              >
                <IconButton
                  label="重命名"
                  className="h-6 w-6"
                  onClick={() => {
                    setEditingId(node.id);
                    setDraft(node.title);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M4 20h4l10-10-4-4L4 16v4z" />
                  </svg>
                </IconButton>
                {!compact ? (
                  <IconButton
                    label="添加子节点"
                    className="h-6 w-6"
                    onClick={() => {
                      setAddingTo(node.id);
                      setNewTitle("");
                    }}
                  >
                    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
                    </svg>
                  </IconButton>
                ) : null}
                <IconButton
                  label="删除节点"
                  className="h-6 w-6"
                  onClick={() => onDelete(node.id)}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12" strokeLinecap="round" />
                  </svg>
                </IconButton>
              </span>
            </div>

            {addingTo === node.id ? (
              <div
                className="mt-1 flex items-center gap-1.5"
                style={{ marginLeft: (depth + 1) * (compact ? 12 : 18) }}
              >
                <input
                  autoFocus
                  value={newTitle}
                  aria-label="新子节点标题"
                  placeholder="补充一条结论或概念"
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitChild(node.id);
                    if (e.key === "Escape") setAddingTo(null);
                  }}
                  className={inputCls + " !py-1 text-xs"}
                />
                <button type="button" className={chipCls + " " + chipOn} onClick={() => submitChild(node.id)}>
                  添加
                </button>
              </div>
            ) : null}

            {selected ? (
              <div
                className="mt-1 space-y-2 rounded-control border border-line bg-surface p-2.5"
                style={{ marginLeft: (depth + 1) * (compact ? 12 : 18) }}
              >
                {editingSummary ? (
                  <div className="space-y-1.5">
                    <textarea
                      autoFocus
                      value={summaryDraft}
                      aria-label="节点摘要"
                      rows={3}
                      onChange={(e) => setSummaryDraft(e.target.value)}
                      className={inputCls + " resize-y text-xs"}
                    />
                    <div className="flex gap-1.5">
                      <button type="button" className={chipCls + " " + chipOn} onClick={() => submitSummary(node.id)}>
                        保存
                      </button>
                      <button type="button" className={chipCls + " " + chipOff} onClick={() => setSummaryId(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs leading-relaxed text-fg-muted">
                      {node.summary || "还没有摘要：可以让 AI 展开，或自己补充一句。"}
                    </p>
                    <button
                      type="button"
                      className="shrink-0 text-[11px] text-fg-muted underline-offset-2 hover:underline"
                      onClick={() => {
                        setSummaryId(node.id);
                        setSummaryDraft(node.summary || "");
                      }}
                    >
                      编辑
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1">
                  {node.sources
                    .filter((ref) => ref.type !== "message")
                    .map((ref) => (
                      <button
                        key={`${ref.type}:${ref.id}`}
                        type="button"
                        onClick={() => onOpenSource(ref)}
                        title={ref.url || ref.title}
                        className={chipCls + " " + chipOff + " !py-0.5 !text-[11px]"}
                      >
                        {SOURCE_LABEL[ref.type]}·{ref.title.slice(0, 16)}
                      </button>
                    ))}
                  {node.messageIds[0] ? (
                    <button
                      type="button"
                      className={chipCls + " " + chipOff + " !py-0.5 !text-[11px]"}
                      onClick={() => onJumpMessage(node.messageIds[0])}
                    >
                      查看对应消息
                    </button>
                  ) : null}
                  {node.status === "speculative" && onStatus ? (
                    <button
                      type="button"
                      className={chipCls + " " + chipOff + " !py-0.5 !text-[11px]"}
                      onClick={() => onStatus(node.id, "confirmed")}
                    >
                      标记为已确认
                    </button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <button type="button" className={chipCls + " " + chipOff} onClick={() => ask(node, "expand")}>
                    AI 展开
                  </button>
                  <button type="button" className={chipCls + " " + chipOff} onClick={() => ask(node, "summarize")}>
                    AI 归纳
                  </button>
                  <button type="button" className={chipCls + " " + chipOff} onClick={() => ask(node, "restructure")}>
                    AI 重组导图
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {doc.status === "error" ? (
        <p className="px-1 pt-2 text-xs text-danger">
          导图更新失败：{doc.error || "未知原因"}（聊天不受影响，可重新生成）
        </p>
      ) : null}
    </div>
  );
}
