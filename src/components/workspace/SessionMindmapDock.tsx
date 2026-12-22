/**
 * 会话导图浮层（非 Tone 分支）
 * ------------------------------------------------------------------
 * 默认收成一个角落入口，不占聊天主区域；展开后是当前会话的导图，
 * 支持折叠/编辑/来源跳转/AI 扩展。切换会话时自动显示对应导图。
 */

import { useEffect, useState } from "react";
import { useSessionMindmap } from "../../lib/workspace/useSessionMindmap";
import type { SessionMessageLike } from "../../lib/workspace/mindmapSync";
import { Badge, IconButton, ghostBtn } from "../ui";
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

  // 空会话且没展开：不占位置
  if (!open && mm.counts.total === 0) return null;

  const jumpToMessage = (id: string) => {
    if (!id) return;
    const selector = `[data-message-id="${id.replace(/["\\]/g, "\\$&")}"]`;
    document
      .querySelector(selector)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="absolute bottom-24 right-4 z-[var(--z-sticky)] flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-fg-muted shadow-soft transition-colors hover:text-fg"
        aria-label="展开当前会话思维导图"
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M5 6h6M5 12h9M5 18h6M17 4v4M15 6h4M17 12v4M15 14h4" />
        </svg>
        导图
        <span className="tabular-nums text-fg-faint">{mm.counts.total}</span>
      </button>
    );
  }

  return (
    <section
      aria-label="当前会话思维导图"
      className="absolute bottom-24 right-4 z-[var(--z-sticky)] flex max-h-[min(70vh,520px)] w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden rounded-card border border-line bg-surface shadow-soft"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate text-sub font-medium text-fg">
          会话导图
          <span className="ml-1.5 text-[11px] font-normal text-fg-faint">
            {sessionTitle || "新对话"}
          </span>
        </h3>
        {mm.counts.speculative ? (
          <Badge tone="amber">{mm.counts.speculative} 待确认</Badge>
        ) : null}
        <IconButton label="收起导图" className="h-7 w-7" onClick={() => setOpen(false)}>
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M6 9l6 6 6-6" strokeLinecap="round" />
          </svg>
        </IconButton>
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
      <footer className="flex shrink-0 items-center justify-between gap-1 border-t border-line px-2 py-1.5">
        <button
          type="button"
          className={ghostBtn + " !py-1 !text-xs"}
          onClick={() => mm.regenerate(messages, sessionTitle)}
        >
          重新生成
        </button>
        <button
          type="button"
          className={ghostBtn + " !py-1 !text-xs"}
          onClick={() => {
            setOpen(false);
            onOpenWorkspace();
          }}
        >
          在工作区打开
        </button>
      </footer>
    </section>
  );
}
