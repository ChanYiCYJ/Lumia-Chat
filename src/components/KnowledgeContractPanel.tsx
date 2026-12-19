/**
 * 统一知识视图（只读预览，实验）
 * ------------------------------------------------------------------
 * - 仅在设置页开关打开时挂载；关闭后不读取、不渲染
 * - 聚合知识库/学习节点/复习卡/长期记忆，不提供编辑与写回
 *
 * 视觉：来源/类型用 ToneBadge 表达，检索区用 ToneInput + ToneSegmented，
 * 结果列表是细分隔线行（text-meta / text-sub），不嵌套默认卡片。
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
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneEmptyState,
  ToneInput,
  ToneSection,
  ToneSegmented,
} from "./tone";

const KIND_LABEL: Record<KnowledgeEntryKind, string> = {
  note: "笔记",
  concept: "知识点",
  collection: "集合",
  card: "卡片",
  memory: "记忆",
};

/** 来源 → Tone Badge 语义色（只用语义色，不用 Tailwind 默认调色板） */
const SOURCE_TONE: Record<
  KnowledgeSourceId,
  "neutral" | "accent" | "warning"
> = {
  kb: "accent",
  study: "neutral",
  srs: "warning",
  memory: "neutral",
};

const MAX_ROWS = 60;

const SOURCE_OPTIONS = [
  { value: "all" as const, label: "全部来源" },
  ...(Object.keys(KNOWLEDGE_SOURCES) as KnowledgeSourceId[]).map((id) => ({
    value: id,
    label: KNOWLEDGE_SOURCES[id].label,
  })),
];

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
    <div
      className="flex flex-col gap-3"
      data-testid="knowledge-contract-panel"
      aria-live="polite"
    >
      {/* 来源计数 + 总量 + 刷新 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(KNOWLEDGE_SOURCES) as KnowledgeSourceId[]).map((id) => (
          <ToneBadge key={id} size="sm" tone={SOURCE_TONE[id]}>
            {KNOWLEDGE_SOURCES[id].label}
            <span className="ml-1 font-semibold text-fg">{view.counts[id]}</span>
          </ToneBadge>
        ))}
        <span className="ml-auto text-meta text-fg-muted">
          共 {view.entries.length} 条
        </span>
        <ToneButton variant="secondary" size="xs" onClick={refresh}>
          刷新
        </ToneButton>
      </div>

      {view.warnings.length > 0 && (
        <ToneCard variant="subtle" radius="md" className="p-3">
          <p className="text-meta font-medium text-warning">
            {view.warnings.length} 条数据存在缺失字段（已按默认值展示）
          </p>
          <ul className="mt-1 flex list-none flex-col gap-0.5 text-meta leading-relaxed text-fg-muted">
            {warningPreview.map((w) => (
              <li key={`${w.sourceId}:${w.refId}:${w.field}:${w.message}`}>
                [{KNOWLEDGE_SOURCES[w.sourceId].label}] {w.refId} · {w.field}：
                {w.message}
              </li>
            ))}
          </ul>
          {view.warnings.length > warningPreview.length && (
            <p className="mt-1 text-meta text-fg-faint">
              仅显示前 {warningPreview.length} 条…
            </p>
          )}
        </ToneCard>
      )}

      {/* 检索 */}
      <ToneSection title="语义检索">
        <ToneInput
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="检索统一知识（标题/标签/正文）"
          aria-label="检索统一知识"
          leadingIcon={
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
            </svg>
          }
        />
        <ToneSegmented
          label="按来源筛选"
          value={sourceFilter}
          options={SOURCE_OPTIONS}
          onChange={setSourceFilter}
        />

        {bundle && (
          <div className="flex flex-col gap-2">
            <p className="text-meta text-fg-muted">
              命中 {bundle.items.length} 条 · {bundle.chars} 字符 ·{" "}
              {bundle.latencyMs}ms
              {bundle.truncated ? " · 已截断" : ""}
            </p>
            {bundle.items.length === 0 ? (
              <ToneEmptyState compact title="没有匹配结果" />
            ) : (
              <ul className="flex max-h-48 list-none flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-[var(--tone-radius-sm)] border border-line p-1.5">
                {bundle.items.map((hit) => (
                  <li
                    key={hit.id}
                    className="rounded-sm px-2 py-1 transition-colors duration-[var(--dur-quick)] hover:bg-[var(--tone-bg-hover)]"
                  >
                    <div className="flex items-center gap-1.5">
                      <ToneBadge size="sm" tone={SOURCE_TONE[hit.sourceId]}>
                        {KNOWLEDGE_SOURCES[hit.sourceId].label}
                      </ToneBadge>
                      <span className="min-w-0 truncate text-sub font-medium text-fg">
                        {hit.title}
                      </span>
                      <span className="ml-auto shrink-0 text-meta text-fg-faint">
                        {hit.score.toFixed(2)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-meta leading-relaxed text-fg-muted">
                      {hit.snippet}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </ToneSection>

      {/* 全量条目（未检索时） */}
      {!query.trim() &&
        (view.entries.length === 0 ? (
          <ToneEmptyState
            compact
            title="暂无知识数据"
            description="先在知识库、学习区或对话中产生内容，再回来查看。"
          />
        ) : (
          <ul
            key={nonce}
            className="flex max-h-80 list-none flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-[var(--tone-radius-sm)] border border-line p-1.5"
          >
            {view.entries.slice(0, MAX_ROWS).map((entry) => (
              <li
                key={entry.id}
                className="rounded-sm px-2 py-1.5 transition-colors duration-[var(--dur-quick)] hover:bg-[var(--tone-bg-hover)]"
              >
                <div className="flex items-center gap-1.5">
                  <ToneBadge size="sm" tone={SOURCE_TONE[entry.sourceId]}>
                    {KNOWLEDGE_SOURCES[entry.sourceId].label}
                  </ToneBadge>
                  <span className="shrink-0 text-meta text-fg-faint">
                    {KIND_LABEL[entry.kind]}
                  </span>
                  <span className="min-w-0 truncate text-sub font-medium text-fg">
                    {entry.title}
                  </span>
                  {entry.updatedAt > 0 && (
                    <span className="ml-auto shrink-0 text-meta text-fg-faint">
                      {new Date(entry.updatedAt).toLocaleDateString("zh-CN")}
                    </span>
                  )}
                </div>
                {entry.tags.length > 0 && (
                  <p className="mt-0.5 truncate text-meta text-fg-muted">
                    {entry.tags.map((t) => `#${t}`).join(" ")}
                  </p>
                )}
                {entry.text && (
                  <p className="mt-0.5 line-clamp-2 text-meta leading-relaxed text-fg-muted">
                    {entry.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ))}

      {!query.trim() && view.entries.length > MAX_ROWS && (
        <p className="text-meta text-fg-faint">
          仅显示前 {MAX_ROWS} 条，共 {view.entries.length} 条。
        </p>
      )}
    </div>
  );
}
