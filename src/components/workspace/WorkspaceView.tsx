/**
 * 统一工作区（非 Tone 分支）
 * ------------------------------------------------------------------
 * 资料（知识库）/ 学习内容 / AI 产物 共用一套搜索、筛选与详情，
 * 顶部是唯一的 AI 入口：自然语言直接交给现有对话（工具/知识库/学习/产物能力全复用），
 * 回复完成后会话导图自动更新。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { downloadText } from "../../lib/kb";
import { listArtifacts, removeArtifact, type Artifact } from "../../lib/artifacts";
import { ArtifactDetail } from "../ArtifactDetail";
import { ArtifactList, type ArtifactCategory } from "../ArtifactList";
import {
  loadItemDetail,
  workspaceKindLabel,
} from "../../lib/workspace/items";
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
  Badge,
  EmptyState,
  PageHeader,
  chipCls,
  chipOff,
  chipOn,
  ghostBtn,
  inputCls,
  btnPrimary,
} from "../ui";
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
  /** 当前会话消息（重新生成导图用） */
  messages: SessionMessageLike[];
  /** 上一轮仍在生成：禁用 AI 入口并提示处理中 */
  busy?: boolean;
  onAsk: (text: string) => void;
  onOpenItem: (item: WorkspaceItem) => void;
}

function KindBadge({ kind }: { kind: WorkspaceItemKind }) {
  const tone = kind === "material" ? "blue" : kind === "study" ? "green" : "gray";
  return <Badge tone={tone}>{workspaceKindLabel(kind)}</Badge>;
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
  const [tab, setTab] = useState<"items" | "artifacts" | "mindmap">("items");
  const [intent, setIntent] = useState<WorkspaceIntentId>("find");
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 产物页：直接复用原产物列表/详情，工作区内不再另起一套交互
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [artifactId, setArtifactId] = useState<string>();
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [artifactCategory, setArtifactCategory] =
    useState<ArtifactCategory>("all");
  const [artifactQuery, setArtifactQuery] = useState("");
  const [artifactSearchOpen, setArtifactSearchOpen] = useState(false);
  const artifactScrollTop = useRef(0);
  useEffect(() => {
    if (tab === "artifacts") setArtifacts(listArtifacts(pageId, sessionId));
  }, [tab, pageId, sessionId]);
  const currentArtifact =
    artifacts.find((item) => item.id === artifactId) || artifacts[0];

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

  /** 跳到聊天里对应的消息（节点来源引用 / 查看对应消息共用） */
  const jumpToMessage = (id: string) => {
    if (!id) return;
    const selector = `[data-message-id="${id.replace(/["\\]/g, "\\$&")}"]`;
    document
      .querySelector(selector)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const countsLine = [
    `${ws.counts.material} 条资料`,
    `${ws.counts.study} 个学习科目`,
    `${ws.counts.artifact} 份产物`,
  ].join(" · ");

  return (    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="shrink-0 px-5 pt-5">
        <PageHeader
          title="工作区"
          desc={<>资料、学习与产物在这里统一查找；交给 AI 处理，结果可追溯。<span className="ml-2 text-fg-faint">{countsLine}</span></>}
          action={
            <div className="flex items-center gap-1 rounded-control bg-sunken/70 p-1" role="tablist" aria-label="工作区视图">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "items"}
                onClick={() => setTab("items")}
                className={`flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-sub transition-colors ${
                  tab === "items" ? "bg-surface text-fg shadow-soft" : "text-fg-muted hover:text-fg"
                }`}
              >
                内容
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "artifacts"}
                onClick={() => setTab("artifacts")}
                className={`flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-sub transition-colors ${
                  tab === "artifacts" ? "bg-surface text-fg shadow-soft" : "text-fg-muted hover:text-fg"
                }`}
              >
                产物
                {ws.counts.artifact ? (
                  <span className="ml-1.5 text-[11px] tabular-nums text-fg-faint">
                    {ws.counts.artifact}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "mindmap"}
                onClick={() => setTab("mindmap")}
                className={`flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-sub transition-colors ${
                  tab === "mindmap" ? "bg-surface text-fg shadow-soft" : "text-fg-muted hover:text-fg"
                }`}
              >
                导图
                {mm.counts.total ? (
                  <span className="ml-1.5 text-[11px] tabular-nums text-fg-faint">
                    {mm.counts.total}
                  </span>
                ) : null}
              </button>
            </div>
          }
        />

        {/* AI 入口：唯一的主操作，其余操作都在列表/详情里按需出现 */}
        <section
          aria-label="交给 AI 处理"
          className="rounded-card border border-line bg-surface p-3"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {WORKSPACE_INTENTS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={intent === item.id}
                onClick={() => {
                  setIntent(item.id);
                  inputRef.current?.focus();
                }}
                className={chipCls + " " + (intent === item.id ? chipOn : chipOff)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <textarea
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
              className={inputCls + " min-h-[52px] resize-y"}
            />
            <button
              type="button"
              onClick={submitAsk}
              disabled={busy || !text.trim()}
              className={btnPrimary + " h-10 shrink-0 !px-4"}
            >
              交给 AI
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-faint">
            <span>回复在对话里生成，导图按当前会话自动更新。</span>
            {ws.selected ? (
              <button
                type="button"
                onClick={() => ws.select(null)}
                className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-0.5 text-fg-muted hover:text-fg"
                title="移除上下文"
              >
                已选：{ws.selected.title.slice(0, 18)} ×
              </button>
            ) : null}
            {sent ? <span className="text-accent">已交给 AI，可在对话中查看进展。</span> : null}
          </div>
        </section>
      </div>

      {tab === "artifacts" ? (
        <div className="flex min-h-0 flex-1 flex-col px-5 pb-5 pt-3">
          {artifactOpen && currentArtifact ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ArtifactDetail
                artifact={currentArtifact}
                onBack={() => setArtifactOpen(false)}
                onAsk={onAsk}
                onDelete={() => {
                  removeArtifact(pageId, sessionId, currentArtifact.id);
                  setArtifacts(listArtifacts(pageId, sessionId));
                  setArtifactOpen(false);
                }}
              />
            </div>
          ) : (
            <ArtifactList
              items={artifacts}
              activeId={currentArtifact?.id}
              onSelect={(id) => {
                setArtifactId(id);
                setArtifactOpen(true);
              }}
              onDelete={(id) => {
                removeArtifact(pageId, sessionId, id);
                setArtifacts(listArtifacts(pageId, sessionId));
              }}
              category={artifactCategory}
              onCategoryChange={setArtifactCategory}
              query={artifactQuery}
              onQueryChange={setArtifactQuery}
              searchOpen={artifactSearchOpen}
              onSearchOpenChange={setArtifactSearchOpen}
              scrollTopRef={artifactScrollTop}
            />
          )}
        </div>
      ) : tab === "items" ? (
        <div className="flex min-h-0 flex-1 flex-col px-5 pb-5 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={ws.query}
              onChange={(e) => ws.setQuery(e.target.value)}
              placeholder="搜索标题、摘要或标签"
              aria-label="搜索工作区"
              className={inputCls + " max-w-xs"}
            />
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按类型筛选">
              {KIND_FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={ws.kind === f.value}
                  onClick={() => ws.setKind(f.value)}
                  className={chipCls + " " + (ws.kind === f.value ? chipOn : chipOff)}
                >
                  {f.label}
                  <span className="ml-1 text-[11px] tabular-nums opacity-70">
                    {f.value === "all" ? ws.counts.all : ws.counts[f.value]}
                  </span>
                </button>
              ))}
            </div>
            {ws.tags.length ? (
              <div className="flex flex-wrap items-center gap-1" aria-label="按标签筛选">
                {ws.tags.slice(0, 6).map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    aria-pressed={ws.tag === t.tag}
                    onClick={() => ws.setTag(ws.tag === t.tag ? undefined : t.tag)}
                    className={chipCls + " " + (ws.tag === t.tag ? chipOn : chipOff) + " !py-1"}
                  >
                    {t.tag}
                  </button>
                ))}
              </div>
            ) : null}
            {(ws.query || ws.kind !== "all" || ws.tag) && (
              <button type="button" className={ghostBtn + " !py-1.5"} onClick={ws.clearFilters}>
                清除筛选
              </button>
            )}
          </div>

          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-4 overflow-hidden lg:flex-row">
            <div className="min-h-0 flex-1 overflow-y-auto">
              {ws.error ? (
                <div className="rounded-card border border-danger/30 bg-danger/5 p-4">
                  <p className="text-sm text-fg">工作区数据读取失败：{ws.error}</p>
                  <button type="button" className={ghostBtn + " mt-2"} onClick={ws.refresh}>
                    重试
                  </button>
                </div>
              ) : ws.items.length === 0 ? (
                <EmptyState
                  title="工作区还是空的"
                  description="在对话里让 AI 整理资料、制定学习计划或生成内容，完成后会出现在这里。"
                />
              ) : ws.filtered.length === 0 ? (
                <EmptyState
                  title="没有匹配内容"
                  description="换个关键词，或清除筛选条件。"
                  action={
                    <button type="button" className={ghostBtn} onClick={ws.clearFilters}>
                      清除筛选
                    </button>
                  }
                />
              ) : (
                <ul className="space-y-1">
                  {ws.filtered.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={() => ws.select(ws.selected?.key === item.key ? null : item.key)}
                        aria-pressed={ws.selected?.key === item.key}
                        className={`w-full cursor-pointer rounded-control border px-3 py-2.5 text-left transition-colors duration-[var(--dur-quick)] ${
                          ws.selected?.key === item.key
                            ? "border-line-strong bg-sunken/60"
                            : "border-transparent hover:bg-sunken/40"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <KindBadge kind={item.kind} />
                          <span className="min-w-0 flex-1 truncate text-sub font-medium text-fg">
                            {item.title}
                          </span>
                          {item.progress ? (
                            <span className="shrink-0 text-[11px] tabular-nums text-fg-faint">
                              {item.progress.pct}%
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                          <span className="min-w-0 flex-1 truncate">{item.summary}</span>
                          {item.sessionTitle ? (
                            <span className="shrink-0 text-fg-faint">{item.sessionTitle}</span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {ws.selected ? (
              <aside className="order-first max-h-[45vh] w-full shrink-0 overflow-y-auto rounded-card border border-line bg-surface p-3 lg:order-none lg:max-h-none lg:w-[340px]">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <KindBadge kind={ws.selected.kind} />
                      {detail?.meta ? (
                        <span className="text-[11px] text-fg-faint">{detail.meta}</span>
                      ) : null}
                    </div>
                    <h3 className="mt-1 break-words text-sub font-semibold text-fg">
                      {ws.selected.title}
                    </h3>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭详情"
                    onClick={() => ws.select(null)}
                    className="shrink-0 text-fg-faint hover:text-fg"
                  >
                    ×
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {ws.selected.tags.map((t) => (
                    <span key={t} className="rounded-full bg-sunken px-2 py-0.5 text-[11px] text-fg-muted">
                      {t}
                    </span>
                  ))}
                  {ws.selected.sessionTitle ? (
                    <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] text-fg-muted">
                      {ws.selected.sessionTitle}
                    </span>
                  ) : null}
                </div>
                <pre className="mt-2 max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded-control bg-sunken/60 p-2.5 text-xs leading-relaxed text-fg-muted">
                  {detail?.content || "（无内容）"}
                </pre>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button type="button" className={ghostBtn + " !py-1.5"} onClick={() => onOpenItem(ws.selected!)}>
                    打开原文
                  </button>
                  <button type="button" className={ghostBtn + " !py-1.5"} onClick={() => exportItem(ws.selected!)}>
                    导出 Markdown
                  </button>
                  <button
                    type="button"
                    className={ghostBtn + " !py-1.5"}
                    onClick={() => {
                      setIntent("organize");
                      setText(`围绕《${ws.selected!.title}》继续：`);
                      inputRef.current?.focus();
                    }}
                  >
                    继续追问
                  </button>
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-5 pb-5 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-fg-muted">
              当前会话「{sessionTitle || "新对话"}」 · {mm.counts.total} 个节点
              {mm.counts.speculative ? ` · ${mm.counts.speculative} 个待确认` : ""}
            </p>
            <div className="flex items-center gap-1.5">
              {mm.doc.status === "error" ? (
                <span className="text-xs text-danger">上次更新失败</span>
              ) : null}
              <button
                type="button"
                className={ghostBtn + " !py-1.5"}
                onClick={() => mm.regenerate(messages, sessionTitle)}
              >
                按当前会话重新生成
              </button>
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
              onJumpMessage={(id) => jumpToMessage(id)}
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
