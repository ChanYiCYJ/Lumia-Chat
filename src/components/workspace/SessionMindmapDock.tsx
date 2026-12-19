/**
 * 会话导图浮层（Tone UI 分支）
 * 结构与 main 分支一致：默认收成角落入口，展开后查看/编辑当前会话导图。
 */

import { useEffect, useState } from "react";
import { useSessionMindmap } from "../../lib/workspace/useSessionMindmap";
import type { SessionMessageLike } from "../../lib/workspace/mindmapSync";
import { ToneBadge, ToneButton } from "../tone";
import { MindMapCanvas } from "./MindMapCanvas";

const OPEN_KEY = "kimo_mindmap_dock_open";

export interface SessionMindmapDockProps {
  pageId: number;
  sessionId: string;
  sessionTitle: string;
  messages: SessionMessageLike[];
  onAsk: (text: string) => void;
  onOpenWorkspace: () => void;
}

export function SessionMindmapDock({
  pageId,
  sessionId,
  sessionTitle,
  messages,
  onAsk,
  onOpenWorkspace,
}: SessionMindmapDockProps) {
  const mm = useSessionMindmap(pageId, sessionId);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* 存储不可用时保持内存态 */
    }
  }, [open]);

  if (!open && mm.counts.total === 0) return null;

  const jumpToMessage = (id: string) => {
    if (!id) return;
    const selector = `[data-message-id="${id.replace(/["\\]/g, "\\$&")}"]`;
    document.querySelector(selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="展开当前会话思维导图"
        className="tone-focus absolute bottom-24 right-4 z-[var(--z-sticky)] flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--tone-border)] bg-[var(--tone-bg-surface)] px-3 py-1.5 text-[12px] text-[var(--tone-ink-muted)] shadow-[var(--tone-shadow-xs)] transition-colors hover:text-[var(--tone-ink)]"
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M5 6h6M5 12h9M5 18h6M17 4v4M15 6h4M17 12v4M15 14h4" />
        </svg>
        导图
        <span className="tabular-nums text-[var(--tone-ink-faint)]">{mm.counts.total}</span>
      </button>
    );
  }

  return (
    <section
      aria-label="当前会话思维导图"
      className="tone-app absolute bottom-24 right-4 z-[var(--z-sticky)] flex max-h-[min(70vh,520px)] w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[var(--tone-radius-lg,12px)] border border-[var(--tone-border)] bg-[var(--tone-bg-surface)] shadow-[var(--tone-shadow-md,0_8px_24px_rgba(0,0,0,0.10))]"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--tone-border)] px-3 py-2">
        <h3 className="m-0 min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--tone-ink)]">
          会话导图
          <span className="ml-1.5 text-[11px] font-normal text-[var(--tone-ink-faint)]">
            {sessionTitle || "新对话"}
          </span>
        </h3>
        {mm.counts.speculative ? (
          <ToneBadge tone="warning">{mm.counts.speculative} 待确认</ToneBadge>
        ) : null}
        <ToneButton
          variant="ghost"
          size="icon-sm"
          aria-label="收起导图"
          onClick={() => setOpen(false)}
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M6 9l6 6 6-6" strokeLinecap="round" />
          </svg>
        </ToneButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <MindMapCanvas
          doc={mm.doc}
          rows={mm.rows}
          compact
          emptyHint="在对话里继续提问，回复完成后会自动生成"
          onToggle={mm.toggleCollapse}
          onRename={mm.renameNode}
          onEditSummary={(id, summary) => mm.editNode(id, { summary })}
          onStatus={mm.setNodeStatus}
          onDelete={mm.deleteNode}
          onAddChild={mm.addChild}
          onJumpMessage={jumpToMessage}
          onOpenSource={(ref) => {
            if (ref.type === "message") jumpToMessage(ref.id);
          }}
          onAskAI={(prompt) => onAsk(prompt)}
        />
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-1 border-t border-[var(--tone-border)] px-2 py-1.5">
        <ToneButton variant="ghost" size="sm" onClick={() => mm.regenerate(messages, sessionTitle)}>
          重新生成
        </ToneButton>
        <ToneButton
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false);
            onOpenWorkspace();
          }}
        >
          在工作区打开
        </ToneButton>
      </footer>
    </section>
  );
}
