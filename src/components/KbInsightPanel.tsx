/**
 * 知识库右栏（Obsidian 风格）：搜索片段 / 反向链接 / 出链 / 最近 / 标签 / Notion 同步
 * 只在全屏知识库页显示（lg 以上）。
 *
 * 视觉：分区用 ToneSection（标题 + 计数 Badge），内容用小号 ToneCard variant="subtle"，
 * 不嵌套默认卡片；数据行保持 text-meta / text-fg-muted 的信息密度。
 */
import { useMemo, useState } from "react";
import type { KbEntryRecord } from "../lib/kb";
import { allTags, buildKbGraph, recentKb, searchKb } from "../lib/kbVault";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneEmptyState,
  ToneInput,
  ToneSection,
  cx,
} from "./tone";

const SearchIcon = () => (
  <svg
    className="h-3.5 w-3.5"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="7" />
    <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
  </svg>
);

function CountBadge({ count }: { count: number }) {
  return (
    <ToneBadge size="sm" tone="neutral">
      {count}
    </ToneBadge>
  );
}

function LinkRow({
  name,
  exists,
  onClick,
}: {
  name: string;
  exists: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!exists}
      className={cx(
        "flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-meta transition-colors duration-[var(--dur-quick)]",
        exists
          ? "cursor-pointer text-fg hover:bg-[var(--tone-bg-hover)]"
          : "cursor-default text-fg-faint line-through",
      )}
      title={exists ? "打开页面" : "页面不存在"}
    >
      <span
        className="h-1 w-1 shrink-0 rounded-full bg-current opacity-60"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate">{name}</span>
    </button>
  );
}

export function KbInsightPanel({
  entries,
  active,
  onOpen,
  onTag,
  notionReady,
  syncedCount,
  unsyncedCount,
  syncing,
  onSync,
  visible = true,
}: {
  entries: KbEntryRecord[];
  active?: KbEntryRecord;
  onOpen: (id: string) => void;
  onTag?: (tag: string) => void;
  notionReady: boolean;
  syncedCount: number;
  unsyncedCount: number;
  syncing?: boolean;
  onSync?: () => void;
  visible?: boolean;
}) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => searchKb(entries, q, 8), [entries, q]);
  const graph = useMemo(
    () => (active ? buildKbGraph(entries, active) : null),
    [entries, active],
  );
  const recent = useMemo(() => recentKb(entries, 4), [entries]);
  const tags = useMemo(() => allTags(entries).slice(0, 12), [entries]);

  if (!visible) return null;

  return (
    <aside className="hidden w-64 shrink-0 flex-col gap-4 overflow-y-auto border-l border-line bg-surface p-3 lg:flex">
      {/* 面板头：标题 + 总量 */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate text-sub font-semibold text-fg">
          知识库洞察
        </h2>
        <ToneBadge size="sm" tone="neutral">
          {entries.length} 页
        </ToneBadge>
      </div>

      {/* 全文搜索 */}
      <ToneSection>
        <ToneInput
          size="sm"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onClear={() => setQ("")}
          placeholder="全文搜索…"
          aria-label="全文搜索知识库"
          leadingIcon={<SearchIcon />}
        />
        {q.trim() && (
          <div className="flex flex-col gap-1">
            {hits.length === 0 ? (
              <ToneEmptyState compact title="没有匹配内容" />
            ) : (
              hits.map((h) => (
                <button
                  key={h.entry.id}
                  type="button"
                  onClick={() => onOpen(h.entry.id)}
                  className="w-full cursor-pointer rounded-md border border-line bg-surface-raised px-2 py-1.5 text-left transition-colors duration-[var(--dur-quick)] hover:border-line-strong"
                >
                  <span className="block truncate text-sub font-medium text-fg">
                    {h.entry.name}
                  </span>
                  {h.snippet && (
                    <span className="mt-0.5 line-clamp-2 block text-meta leading-snug text-fg-muted">
                      {h.snippet}
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        )}
      </ToneSection>

      {/* 双链：反向链接 / 出链 */}
      {active && graph && (
        <>
          <ToneSection
            title="反向链接"
            actions={<CountBadge count={graph.backlinks.length} />}
          >
            <ToneCard variant="subtle" radius="md" className="p-1.5">
              {graph.backlinks.length ? (
                graph.backlinks.map((l) => (
                  <LinkRow
                    key={l.id || l.name}
                    name={l.name}
                    exists
                    onClick={() => l.id && onOpen(l.id)}
                  />
                ))
              ) : (
                <ToneEmptyState
                  compact
                  title="暂无反向链接"
                  description="还没有页面链接到这里。"
                />
              )}
            </ToneCard>
          </ToneSection>

          <ToneSection
            title="出链"
            actions={
              <CountBadge count={graph.outgoing.length + graph.dead.length} />
            }
          >
            <ToneCard variant="subtle" radius="md" className="p-1.5">
              {graph.outgoing.length === 0 && graph.dead.length === 0 ? (
                <ToneEmptyState
                  compact
                  title="暂无出链"
                  description="用 [[页面名]] 建立双链。"
                />
              ) : (
                <>
                  {graph.outgoing.map((l) => (
                    <LinkRow
                      key={l.id || l.name}
                      name={l.name}
                      exists
                      onClick={() => l.id && onOpen(l.id)}
                    />
                  ))}
                  {graph.dead.map((name) => (
                    <LinkRow
                      key={name}
                      name={`${name}（未创建）`}
                      exists={false}
                    />
                  ))}
                </>
              )}
            </ToneCard>
          </ToneSection>
        </>
      )}

      {/* 最近更新 */}
      <ToneSection title="最近更新">
        <ToneCard variant="subtle" radius="md" className="p-1.5">
          {recent.length === 0 ? (
            <ToneEmptyState compact title="暂无页面" />
          ) : (
            recent.map((e) => (
              <LinkRow
                key={e.id}
                name={e.name}
                exists
                onClick={() => onOpen(e.id)}
              />
            ))
          )}
        </ToneCard>
      </ToneSection>

      {/* 标签 */}
      <ToneSection
        title="标签"
        actions={<CountBadge count={tags.length} />}
      >
        {tags.length === 0 ? (
          <ToneCard variant="subtle" radius="md" className="p-1.5">
            <ToneEmptyState
              compact
              title="暂无标签"
              description="在正文里写 #标签 即可。"
            />
          </ToneCard>
        ) : (
          <div className="flex flex-wrap gap-1">
            {tags.map((t) => (
              <ToneButton
                key={t.tag}
                variant="secondary"
                size="xs"
                onClick={() => onTag?.(t.tag)}
              >
                #{t.tag}
                {t.count > 1 ? ` · ${t.count}` : ""}
              </ToneButton>
            ))}
          </div>
        )}
      </ToneSection>

      {/* Notion 同步 */}
      <ToneCard variant="subtle" radius="md" className="p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-meta font-medium text-fg">
            Notion 同步
          </span>
          <ToneBadge size="sm" tone={notionReady ? "success" : "neutral"}>
            {notionReady ? `${syncedCount}/${entries.length}` : "未连接"}
          </ToneBadge>
        </div>
        {notionReady ? (
          unsyncedCount > 0 ? (
            <ToneButton
              variant="secondary"
              size="sm"
              className="mt-2 w-full"
              loading={!!syncing}
              disabled={!!syncing}
              onClick={() => onSync?.()}
            >
              {syncing ? "同步中…" : `同步 ${unsyncedCount} 条到 Notion`}
            </ToneButton>
          ) : (
            <p className="mt-1.5 text-meta text-fg-muted">全部已同步</p>
          )
        ) : (
          <p className="mt-1.5 text-meta leading-relaxed text-fg-muted">
            设置 → Notion 填 Token 后自动双向同步。
          </p>
        )}
      </ToneCard>
    </aside>
  );
}
