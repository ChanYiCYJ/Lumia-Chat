/**
 * 统一知识视图（只读预览，实验）
 * ------------------------------------------------------------------
 * - 仅在设置页开关打开时挂载；关闭后不读取、不渲染
 * - 聚合知识库/学习节点/复习卡/长期记忆，不提供编辑与写回
 */
import { useMemo, useState } from "react";
import {
  getKnowledgeSnapshot,
  refreshKnowledgeStore,
} from "../lib/knowledge/store";
import {
  KNOWLEDGE_SOURCES,
  type KnowledgeEntryKind,
  type KnowledgeSourceId,
} from "../lib/knowledge/contract";
import { retrieveKnowledge } from "../lib/knowledge/retrieval";
import { btnSoft, inputCls } from "./ui";

const KIND_LABEL: Record<KnowledgeEntryKind, string> = {
  note: "笔记",
  concept: "知识点",
  collection: "集合",
  card: "卡片",
  memory: "记忆",
};

const SOURCE_BADGE: Record<KnowledgeSourceId, string> = {
  kb: "bg-accent-soft text-accent",
  study: "bg-lavender text-fg",
  srs: "bg-sand text-fg",
  memory: "bg-sunken text-fg-muted",
};

const MAX_ROWS = 60;

export function KnowledgeContractPanel() {
  const [view, setView] = useState(() => getKnowledgeSnapshot().view);
  const [nonce, setNonce] = useState(0);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | KnowledgeSourceId>("all");
  const warningPreview = useMemo(() => view.warnings.slice(0, 5), [view]);
  const bundle = useMemo(() => {
    if (!query.trim()) return null;
    return retrieveKnowledge({
      query,
      sourceIds: sourceFilter === "all" ? undefined : [sourceFilter],
      limit: 10,
    });
  }, [query, sourceFilter, view]);

  const refresh = () => {
    // 走 store 而不是直接读 view：同步递增 rev，索引才会增量重建
    setView(refreshKnowledgeStore().view);
    setNonce((n) => n + 1);
  };

  return (
    <div className="space-y-3" data-testid="knowledge-contract-panel" aria-live="polite">
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(KNOWLEDGE_SOURCES) as KnowledgeSourceId[]).map((id) => (
          <span
            key={id}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${SOURCE_BADGE[id]}`}
          >
            <span>{KNOWLEDGE_SOURCES[id].label}</span>
            <span className="font-semibold">{view.counts[id]}</span>
          </span>
        ))}
        <span className="ml-auto text-[11px] text-fg-muted">
          共 {view.entries.length} 条
        </span>
        <button type="button" onClick={refresh} className={`${btnSoft} min-h-7 px-2 text-[11px]`}>
          刷新
        </button>
      </div>

      {view.warnings.length > 0 && (
        <div className="rounded-control bg-sunken p-2.5 text-[11px] leading-relaxed text-fg-muted">
          <p className="font-medium text-warning">
            {view.warnings.length} 条数据存在缺失字段（已按默认值展示）
          </p>
          <ul className="mt-1 space-y-0.5">
            {warningPreview.map((w) => (
              <li key={`${w.sourceId}:${w.refId}:${w.field}:${w.message}`}>
                [{KNOWLEDGE_SOURCES[w.sourceId].label}] {w.refId} · {w.field}：{w.message}
              </li>
            ))}
          </ul>
          {view.warnings.length > warningPreview.length && (
            <p className="mt-1">仅显示前 {warningPreview.length} 条…</p>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="检索统一知识（标题/标签/正文）"
          aria-label="检索统一知识"
          className={`${inputCls} min-h-8 text-xs`}
        />
        <div className="flex flex-wrap items-center gap-1">
          {(["all", "kb", "study", "srs", "memory"] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setSourceFilter(id)}
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                sourceFilter === id
                  ? "bg-accent-soft text-accent"
                  : "bg-sunken text-fg-muted"
              }`}
            >
              {id === "all" ? "全部来源" : KNOWLEDGE_SOURCES[id].label}
            </button>
          ))}
        </div>
        {bundle && (
          <div className="space-y-1">
            <p className="text-[10px] text-fg-muted">
              命中 {bundle.items.length} 条 · {bundle.chars} 字符 ·{" "}
              {bundle.latencyMs}ms
              {bundle.truncated ? " · 已截断" : ""}
            </p>
            {bundle.items.length === 0 ? (
              <p className="rounded-control bg-sunken p-2 text-[11px] text-fg-muted">
                没有匹配结果。
              </p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-y-auto rounded-control border border-line/60 p-1.5">
                {bundle.items.map((hit) => (
                  <li key={hit.id} className="rounded-control px-2 py-1 hover:bg-sunken">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${SOURCE_BADGE[hit.sourceId]}`}
                      >
                        {KNOWLEDGE_SOURCES[hit.sourceId].label}
                      </span>
                      <span className="truncate text-xs font-medium text-fg">
                        {hit.title}
                      </span>
                      <span className="ml-auto shrink-0 text-[10px] text-fg-muted">
                        {hit.score.toFixed(2)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
                      {hit.snippet}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {!query.trim() &&
        (view.entries.length === 0 ? (
        <p className="rounded-control bg-sunken p-3 text-xs text-fg-muted">
          暂无知识数据。先在知识库、学习区或对话中产生内容，再回来查看。
        </p>
      ) : (
        <ul
          key={nonce}
          className="max-h-80 space-y-1 overflow-y-auto overscroll-contain rounded-control border border-line/60 p-1.5"
        >
          {view.entries.slice(0, MAX_ROWS).map((entry) => (
            <li key={entry.id} className="rounded-control px-2 py-1.5 hover:bg-sunken">
              <div className="flex items-center gap-1.5">
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${SOURCE_BADGE[entry.sourceId]}`}
                >
                  {KNOWLEDGE_SOURCES[entry.sourceId].label}
                </span>
                <span className="shrink-0 text-[10px] text-fg-muted">
                  {KIND_LABEL[entry.kind]}
                </span>
                <span className="truncate text-xs font-medium text-fg">{entry.title}</span>
                {entry.updatedAt > 0 && (
                  <span className="ml-auto shrink-0 text-[10px] text-fg-muted">
                    {new Date(entry.updatedAt).toLocaleDateString("zh-CN")}
                  </span>
                )}
              </div>
              {entry.tags.length > 0 && (
                <p className="mt-0.5 truncate text-[10px] text-fg-muted">
                  {entry.tags.map((t) => `#${t}`).join(" ")}
                </p>
              )}
              {entry.text && (
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
                  {entry.text}
                </p>
              )}
            </li>
          ))}
        </ul>
      ))}

      {!query.trim() && view.entries.length > MAX_ROWS && (
        <p className="text-[11px] text-fg-muted">
          仅显示前 {MAX_ROWS} 条，共 {view.entries.length} 条。
        </p>
      )}
    </div>
  );
}
