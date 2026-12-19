/**
 * 统一工作区（Tone UI 分支）
 * ------------------------------------------------------------------
 * 结构与 main 分支 WorkspaceView 一致，UI 按 Tone UI 组件/模式实现：
 * - 页面：TonePageHeader + ToneSegmented（内容 / 导图）
 * - AI 入口：prompt-composer 模式（ToneTextarea + 单一 primary ToneButton）
 * - 筛选：ToneSegmented + ToneInput（filter-bar 模式）
 * - 列表：ToneListRow（master-detail 模式），详情用 ToneCard
 * 数据、搜索、导图逻辑全部复用 src/lib/workspace，不在 UI 层重复实现。
 */

import { useMemo, useRef, useState } from "react";
import { downloadText } from "../../lib/kb";
import { loadItemDetail, workspaceKindLabel } from "../../lib/workspace/items";
import type { WorkspaceItem, WorkspaceItemKind } from "../../lib/workspace/types";
import { useWorkspace } from "../../lib/workspace/useWorkspace";
import { useSessionMindmap } from "../../lib/workspace/useSessionMindmap";
import type { SessionMessageLike } from "../../lib/workspace/mindmapSync";
import {
  WORKSPACE_INTENTS,
  buildWorkspacePrompt,
  workspaceIntentHint,
  type WorkspaceIntentId,
} from "../../lib/workspace/workspaceAsk";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneCardBody,
  ToneCardFooter,
  ToneCardHeader,
  ToneCardTitle,
  ToneEmptyState,
  ToneInput,
  ToneListRow,
  TonePageHeader,
  ToneSegmented,
  ToneTextarea,
} from "../tone";
import { MindMapCanvas } from "./MindMapCanvas";

const KIND_FILTERS: { value: WorkspaceItemKind | "all"; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "material", label: "资料" },
  { value: "study", label: "学习" },
  { value: "artifact", label: "产物" },
];

export interface WorkspaceViewProps {
  pageId: number;
  sessionId: string;
  sessionTitle: string;
  messages: SessionMessageLike[];
  busy?: boolean;
  onAsk: (text: string) => void;
  onOpenItem: (item: WorkspaceItem) => void;
}

function KindBadge({ kind }: { kind: WorkspaceItemKind }) {
  const tone = kind === "material" ? "accent" : kind === "study" ? "success" : "neutral";
  return <ToneBadge tone={tone}>{workspaceKindLabel(kind)}</ToneBadge>;
}

export function WorkspaceView({
  pageId,
  sessionId,
  sessionTitle,
  messages,
  busy = false,
  onAsk,
  onOpenItem,
}: WorkspaceViewProps) {
  const ws = useWorkspace(pageId);
  const mm = useSessionMindmap(pageId, sessionId);
  const [tab, setTab] = useState<"items" | "mindmap">("items");
  const [intent, setIntent] = useState<WorkspaceIntentId>("find");
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const detail = useMemo(
    () => (ws.selected ? loadItemDetail(ws.selected, pageId) : null),
    [ws.selected, pageId],
  );

  const submitAsk = () => {
    const prompt = buildWorkspacePrompt(text, intent, ws.selected);
    if (!prompt || busy) return;
    onAsk(prompt);
    setText("");
    setSent(true);
    window.setTimeout(() => setSent(false), 4000);
  };

  const exportItem = (item: WorkspaceItem) => {
    const body = loadItemDetail(item, pageId).content;
    const safe = item.title.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60) || "工作区内容";
    downloadText(`${safe}.md`, `# ${item.title}\n\n${body}\n`);
  };

  const jumpToMessage = (id: string) => {
    if (!id) return;
    const selector = `[data-message-id="${id.replace(/["\\]/g, "\\$&")}"]`;
    document.querySelector(selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const countsLabel = `${ws.counts.material} 资料 · ${ws.counts.study} 学习 · ${ws.counts.artifact} 产物`;

  return (
    <div className="tone-app flex h-full min-h-0 flex-col bg-[var(--tone-bg)]">
      <div className="shrink-0 px-6 pt-5">
        <TonePageHeader
          title="工作区"
          description={`资料、学习与产物统一查找；交给 AI 处理，结果可追溯。${countsLabel}`}
          actions={
            <ToneSegmented
              value={tab}
              label="工作区视图"
              className="shrink-0"
              onChange={(v) => setTab(v)}
              options={[
                { value: "items", label: "内容" },
                {
                  value: "mindmap",
                  label: `导图${mm.counts.total ? ` ${mm.counts.total}` : ""}`,
                },
              ]}
            />
          }
        />

        <section aria-label="交给 AI 处理" className="mt-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {WORKSPACE_INTENTS.map((item) => (
              <ToneButton
                key={item.id}
                size="sm"
                variant={intent === item.id ? "secondary" : "ghost"}
                aria-pressed={intent === item.id}
                onClick={() => {
                  setIntent(item.id);
                  inputRef.current?.focus();
                }}
              >
                {item.label}
              </ToneButton>
            ))}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <ToneTextarea
                ref={inputRef}
                value={text}
                rows={2}
                disabled={busy}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submitAsk();
                  }
                }}
                placeholder={busy ? "AI 正在回复上一条消息…" : workspaceIntentHint(intent)}
                aria-label="交给 AI 的任务"
                className="min-h-[52px] resize-y"
              />
            </div>
            <ToneButton
              variant="primary"
              loading={busy}
              disabled={busy || !text.trim()}
              onClick={submitAsk}
              className="shrink-0 whitespace-nowrap"
            >
              交给 AI
            </ToneButton>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--tone-ink-faint)]">
            <span>回复在对话里生成，导图按当前会话自动更新。</span>
            {ws.selected ? (
              <ToneButton variant="link" size="xs" onClick={() => ws.select(null)}>
                已选：{ws.selected.title.slice(0, 18)} ×
              </ToneButton>
            ) : null}
            {sent ? <span>已交给 AI，可在对话中查看进展。</span> : null}
          </div>
        </section>
      </div>

      {tab === "items" ? (
        <div className="flex min-h-0 flex-1 flex-col px-6 pb-5 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <ToneInput
              value={ws.query}
              size="sm"
              placeholder="搜索标题、摘要或标签"
              aria-label="搜索工作区"
              className="max-w-[260px]"
              onChange={(e) => ws.setQuery(e.target.value)}
              onClear={() => ws.setQuery("")}
            />
            <ToneSegmented
              value={ws.kind}
              label="按类型筛选"
              onChange={(v) => ws.setKind(v)}
              options={KIND_FILTERS.map((f) => ({
                value: f.value,
                label: `${f.label} ${
                  f.value === "all" ? ws.counts.all : ws.counts[f.value]
                }`,
              }))}
            />
            {ws.tags.length ? (
              <div className="flex flex-wrap items-center gap-1" aria-label="按标签筛选">
                {ws.tags.slice(0, 6).map((t) => (
                  <ToneButton
                    key={t.tag}
                    size="xs"
                    variant={ws.tag === t.tag ? "secondary" : "ghost"}
                    aria-pressed={ws.tag === t.tag}
                    onClick={() => ws.setTag(ws.tag === t.tag ? undefined : t.tag)}
                  >
                    {t.tag}
                  </ToneButton>
                ))}
              </div>
            ) : null}
            {ws.query || ws.kind !== "all" || ws.tag ? (
              <ToneButton variant="link" size="sm" onClick={ws.clearFilters}>
                清除筛选
              </ToneButton>
            ) : null}
          </div>

          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-hidden lg:flex-row">
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
              {ws.error ? (
                <ToneEmptyState
                  title="工作区数据读取失败"
                  description={ws.error}
                  actions={
                    <ToneButton variant="secondary" size="sm" onClick={ws.refresh}>
                      重试
                    </ToneButton>
                  }
                />
              ) : ws.items.length === 0 ? (
                <ToneEmptyState
                  title="工作区还是空的"
                  description="在对话里让 AI 整理资料、制定学习计划或生成内容，完成后会出现在这里。"
                />
              ) : ws.filtered.length === 0 ? (
                <ToneEmptyState
                  title="没有匹配内容"
                  description="换个关键词，或清除筛选条件。"
                  actions={
                    <ToneButton variant="secondary" size="sm" onClick={ws.clearFilters}>
                      清除筛选
                    </ToneButton>
                  }
                />
              ) : (
                <div className="flex flex-col">
                  {ws.filtered.map((item) => (
                    <ToneListRow
                      key={item.key}
                      selected={ws.selected?.key === item.key}
                      role="option"
                      aria-selected={ws.selected?.key === item.key}
                      tabIndex={0}
                      onClick={() =>
                        ws.select(ws.selected?.key === item.key ? null : item.key)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          ws.select(ws.selected?.key === item.key ? null : item.key);
                        }
                      }}
                      className="cursor-pointer items-start"
                    >
                      <span className="flex w-full min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-2">
                          <KindBadge kind={item.kind} />
                          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--tone-ink)]">
                            {item.title}
                          </span>
                          {item.progress ? (
                            <span className="shrink-0 text-[11px] tabular-nums text-[var(--tone-ink-faint)]">
                              {item.progress.pct}%
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px] text-[var(--tone-ink-muted)]">
                          <span className="min-w-0 flex-1 truncate">{item.summary}</span>
                          {item.sessionTitle ? (
                            <span className="shrink-0 text-[var(--tone-ink-faint)]">
                              {item.sessionTitle}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </ToneListRow>
                  ))}
                </div>
              )}
            </div>

            {ws.selected ? (
              <ToneCard
                variant="subtle"
                className="order-first max-h-[45vh] w-full shrink-0 overflow-y-auto lg:order-none lg:max-h-none lg:w-[340px]"
              >
                <ToneCardHeader>
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <KindBadge kind={ws.selected.kind} />
                        {detail?.meta ? (
                          <span className="text-[11px] text-[var(--tone-ink-faint)]">
                            {detail.meta}
                          </span>
                        ) : null}
                      </div>
                      <ToneCardTitle className="mt-1 break-words">
                        {ws.selected.title}
                      </ToneCardTitle>
                    </div>
                    <ToneButton
                      variant="ghost"
                      size="icon-sm"
                      aria-label="关闭详情"
                      onClick={() => ws.select(null)}
                    >
                      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                      </svg>
                    </ToneButton>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {ws.selected.tags.map((t) => (
                      <ToneBadge key={t}>{t}</ToneBadge>
                    ))}
                    {ws.selected.sessionTitle ? (
                      <ToneBadge>{ws.selected.sessionTitle}</ToneBadge>
                    ) : null}
                  </div>
                </ToneCardHeader>
                <ToneCardBody>
                  <pre className="m-0 max-h-[46vh] overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--tone-ink-muted)]">
                    {detail?.content || "（无内容）"}
                  </pre>
                </ToneCardBody>
                <ToneCardFooter>
                  <ToneButton variant="secondary" size="sm" onClick={() => onOpenItem(ws.selected!)}>
                    打开原文
                  </ToneButton>
                  <ToneButton variant="ghost" size="sm" onClick={() => exportItem(ws.selected!)}>
                    导出 Markdown
                  </ToneButton>
                  <ToneButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setIntent("organize");
                      setText(`围绕《${ws.selected!.title}》继续：`);
                      inputRef.current?.focus();
                    }}
                  >
                    继续追问
                  </ToneButton>
                </ToneCardFooter>
              </ToneCard>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pb-5 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-[12px] text-[var(--tone-ink-muted)]">
              当前会话「{sessionTitle || "新对话"}」 · {mm.counts.total} 个节点
              {mm.counts.speculative ? ` · ${mm.counts.speculative} 个待确认` : ""}
            </p>
            <div className="flex items-center gap-1.5">
              {mm.doc.status === "error" ? (
                <span className="text-[12px] text-[var(--tone-danger-ink)]">
                  上次更新失败
                </span>
              ) : null}
              <ToneButton
                variant="secondary"
                size="sm"
                onClick={() => mm.regenerate(messages, sessionTitle)}
              >
                按当前会话重新生成
              </ToneButton>
            </div>
          </div>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
            <MindMapCanvas
              doc={mm.doc}
              rows={mm.rows}
              emptyHint="在对话里继续提问，回复完成后会自动生成当前会话的导图；也可以重新生成。"
              onToggle={mm.toggleCollapse}
              onRename={mm.renameNode}
              onEditSummary={(id, summary) => mm.editNode(id, { summary })}
              onStatus={mm.setNodeStatus}
              onDelete={mm.deleteNode}
              onAddChild={mm.addChild}
              onJumpMessage={jumpToMessage}
              onOpenSource={(ref) => {
                if (ref.type === "message") {
                  jumpToMessage(ref.id);
                  return;
                }
                const target = ws.items.find(
                  (item) =>
                    (ref.type === "kb" && item.kind === "material" && item.ref.id === ref.id) ||
                    (ref.type === "study" && item.kind === "study" && item.ref.id === ref.id) ||
                    (ref.type === "artifact" &&
                      item.kind === "artifact" &&
                      item.ref.id === ref.id &&
                      item.ref.sessionId === ref.sessionId),
                );
                if (target) onOpenItem(target);
              }}
              onAskAI={(prompt) => onAsk(prompt)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
