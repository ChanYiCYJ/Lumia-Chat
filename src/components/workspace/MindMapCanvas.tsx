/**
 * 会话思维导图视图（Tone UI 分支）
 * ------------------------------------------------------------------
 * 与 main 分支的 MindMapCanvas 结构、props、交互完全一致，
 * 只把基础组件换成 src/components/tone 的 ToneButton / ToneBadge 等，
 * 样式走 Tone token（--tone-*），数据逻辑全部来自 src/lib/workspace。
 */

import { useState } from "react";
import type {
  MindMapDoc,
  MindMapNode,
  MindMapNodeStatus,
  MindMapSourceRef,
} from "../../lib/workspace/types";
import type { MindMapRow } from "../../lib/workspace/mindmap";
import { mindmapKindLabel } from "../../lib/workspace/mindmap";
import {
  buildMindMapNodePrompt,
  type MindMapNodeAction,
} from "../../lib/workspace/workspaceAsk";
import { ToneBadge, ToneButton, ToneEmptyState, ToneInput, ToneTextarea } from "../tone";

const SOURCE_LABEL: Record<MindMapSourceRef["type"], string> = {
  message: "对话",
  artifact: "产物",
  kb: "资料",
  study: "学习",
  url: "链接",
};

const KIND_TONE: Record<
  MindMapNode["kind"],
  "neutral" | "accent" | "success" | "warning"
> = {
  topic: "accent",
  question: "neutral",
  conclusion: "success",
  concept: "neutral",
  todo: "warning",
  source: "neutral",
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
      className="h-3.5 w-3.5 transition-transform duration-[var(--tone-duration-quick,150ms)]"
      style={{ transform: open ? "rotate(90deg)" : undefined }}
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
    return <ToneEmptyState title="还没有形成导图" description={emptyHint} />;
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
    <div role="tree" aria-label="会话思维导图" className="flex flex-col gap-0.5">
      {rows.map(({ node, depth, hasChildren }) => {
        const selected = selectedId === node.id;
        const editing = editingId === node.id;
        const editingSummary = summaryId === node.id;
        const indent = depth * (compact ? 12 : 18);
        return (
          <div key={node.id} role="none">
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
              style={{ marginLeft: indent }}
              className={
                "group flex cursor-pointer items-start gap-1.5 rounded-[var(--tone-radius-md,8px)] px-1.5 py-1 transition-colors " +
                (selected ? "bg-[var(--tone-bg-hover)]" : "hover:bg-[var(--tone-bg-hover)]")
              }
            >
              <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center text-[var(--tone-ink-faint)]">
                {hasChildren ? (
                  <ToneButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label={node.collapsed ? "展开节点" : "折叠节点"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggle(node.id);
                    }}
                  >
                    <Chevron open={!node.collapsed} />
                  </ToneButton>
                ) : (
                  <span className="block h-1 w-1 rounded-full bg-[var(--tone-border-strong)]" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <ToneBadge tone={KIND_TONE[node.kind]}>
                    {mindmapKindLabel(node.kind)}
                  </ToneBadge>
                  {editing ? (
                    <ToneInput
                      autoFocus
                      size="sm"
                      value={draft}
                      aria-label="节点标题"
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={() => submitRename(node.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") submitRename(node.id);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                  ) : (
                    <span className="text-[13px] leading-snug text-[var(--tone-ink)]">
                      {node.title}
                    </span>
                  )}
                  {node.status === "speculative" ? (
                    <span className="text-[11px] text-[var(--tone-warning,#b45309)]">
                      待确认
                    </span>
                  ) : null}
                  {node.revision ? (
                    <span className="text-[11px] text-[var(--tone-ink-faint)]">
                      修订 {node.revision}
                    </span>
                  ) : null}
                </span>
                {node.summary && !editingSummary && node.summary !== node.title ? (
                  <span
                    className={
                      "mt-0.5 block leading-relaxed text-[var(--tone-ink-muted)] " +
                      (compact ? "line-clamp-1 text-[11px]" : "line-clamp-2 text-[12px]")
                    }
                  >
                    {node.summary}
                  </span>
                ) : null}
              </span>
              <span
                className={
                  "flex shrink-0 items-center gap-0.5 transition-opacity group-focus-within:opacity-100 " +
                  (compact ? "opacity-100" : "opacity-0 group-hover:opacity-100")
                }
              >
                <ToneButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label="重命名"
                  onClick={() => {
                    setEditingId(node.id);
                    setDraft(node.title);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M4 20h4l10-10-4-4L4 16v4z" />
                  </svg>
                </ToneButton>
                {!compact ? (
                  <ToneButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label="添加子节点"
                    onClick={() => {
                      setAddingTo(node.id);
                      setNewTitle("");
                    }}
                  >
                    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
                    </svg>
                  </ToneButton>
                ) : null}
                <ToneButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label="删除节点"
                  onClick={() => onDelete(node.id)}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12" strokeLinecap="round" />
                  </svg>
                </ToneButton>
              </span>
            </div>

            {addingTo === node.id ? (
              <div className="mt-1 flex items-center gap-1.5" style={{ marginLeft: indent + 14 }}>
                <ToneInput
                  autoFocus
                  size="sm"
                  value={newTitle}
                  aria-label="新子节点标题"
                  placeholder="补充一条结论或概念"
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitChild(node.id);
                    if (e.key === "Escape") setAddingTo(null);
                  }}
                />
                <ToneButton variant="secondary" size="sm" onClick={() => submitChild(node.id)}>
                  添加
                </ToneButton>
              </div>
            ) : null}

            {selected ? (
              <div
                className="mt-1 flex flex-col gap-2 rounded-[var(--tone-radius-md,8px)] border border-[var(--tone-border)] bg-[var(--tone-bg-surface)] p-2.5"
                style={{ marginLeft: indent + (compact ? 12 : 18) }}
              >
                {editingSummary ? (
                  <div className="flex flex-col gap-1.5">
                    <ToneTextarea
                      autoFocus
                      rows={3}
                      value={summaryDraft}
                      aria-label="节点摘要"
                      onChange={(e) => setSummaryDraft(e.target.value)}
                    />
                    <div className="flex gap-1.5">
                      <ToneButton variant="secondary" size="sm" onClick={() => submitSummary(node.id)}>
                        保存
                      </ToneButton>
                      <ToneButton variant="ghost" size="sm" onClick={() => setSummaryId(null)}>
                        取消
                      </ToneButton>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <p className="m-0 text-[12px] leading-relaxed text-[var(--tone-ink-muted)]">
                      {node.summary || "还没有摘要：可以让 AI 展开，或自己补充一句。"}
                    </p>
                    <ToneButton
                      variant="link"
                      size="sm"
                      onClick={() => {
                        setSummaryId(node.id);
                        setSummaryDraft(node.summary || "");
                      }}
                    >
                      编辑
                    </ToneButton>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1">
                  {node.sources
                    .filter((ref) => ref.type !== "message")
                    .map((ref) => (
                      <ToneButton
                        key={`${ref.type}:${ref.id}`}
                        variant="link"
                        size="xs"
                        title={ref.url || ref.title}
                        onClick={() => onOpenSource(ref)}
                      >
                        {SOURCE_LABEL[ref.type]}·{ref.title.slice(0, 16)}
                      </ToneButton>
                    ))}
                  {node.messageIds[0] ? (
                    <ToneButton
                      variant="link"
                      size="xs"
                      onClick={() => onJumpMessage(node.messageIds[0])}
                    >
                      查看对应消息
                    </ToneButton>
                  ) : null}
                  {node.status === "speculative" && onStatus ? (
                    <ToneButton
                      variant="link"
                      size="xs"
                      onClick={() => onStatus(node.id, "confirmed")}
                    >
                      标记为已确认
                    </ToneButton>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <ToneButton variant="ghost" size="xs" onClick={() => ask(node, "expand")}>
                    AI 展开
                  </ToneButton>
                  <ToneButton variant="ghost" size="xs" onClick={() => ask(node, "summarize")}>
                    AI 归纳
                  </ToneButton>
                  <ToneButton variant="ghost" size="xs" onClick={() => ask(node, "restructure")}>
                    AI 重组导图
                  </ToneButton>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {doc.status === "error" ? (
        <p className="mt-2 px-1 text-[12px] text-[var(--tone-danger-ink)]">
          导图更新失败：{doc.error || "未知原因"}（聊天不受影响，可重新生成）
        </p>
      ) : null}
    </div>
  );
}
