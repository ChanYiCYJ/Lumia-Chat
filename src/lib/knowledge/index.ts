/**
 * 统一知识索引（第二阶段：内存倒排，不落盘、不做向量）
 * ------------------------------------------------------------------
 * - CJK bigram + 拉丁词；字段权重 title×3 / tags×2 / body×1
 * - BM25-lite 评分；过滤（sourceId/kind/tag/collection）先于截断
 * - 排序稳定：score desc → updatedAt desc → id asc
 */
import type {
  KnowledgeEntry,
  KnowledgeEntryKind,
  KnowledgeSourceId,
} from "./contract";
import { getKnowledgeSnapshot } from "./store";

export interface KnowledgeHit {
  id: string;
  sourceId: KnowledgeSourceId;
  kind: KnowledgeEntryKind;
  title: string;
  snippet: string;
  score: number;
  cite: string;
  updatedAt: number;
  why: ("title" | "tag" | "body" | "explicit")[];
}

export interface KnowledgeSearchOptions {
  sourceIds?: KnowledgeSourceId[];
  kinds?: KnowledgeEntryKind[];
  tags?: string[];
  collectionId?: string;
  limit?: number;
}

export interface KnowledgeIndex {
  rev: number;
  size: number;
  builtAt: number;
  search: (query: string, opts?: KnowledgeSearchOptions) => KnowledgeHit[];
  get: (id: string) => KnowledgeEntry | undefined;
}

interface Posting {
  id: string;
  title: number;
  tag: number;
  body: number;
}

interface DocInfo {
  entry: KnowledgeEntry;
  len: number;
}

const K1 = 1.2;
const B = 0.75;

function rawTokens(text: string): string[] {
  const lower = (text || "").toLowerCase();
  const words = lower.match(/[a-z0-9_]{2,}/g) || [];
  const chars = (lower.match(/[\u3400-\u9fff]/g) || []) as string[];
  const tokens = [...words];
  if (chars.length === 1) tokens.push(chars[0]);
  for (let i = 0; i < chars.length - 1; i += 1) {
    tokens.push(chars[i] + chars[i + 1]);
  }
  return tokens;
}

/** 查询/索引用同一套分词：拉丁词小写，CJK 取 bigram（单字保留 unigram） */
export function tokenizeKnowledge(text: string): string[] {
  return [...new Set(rawTokens(text))];
}

function countTokens(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const token of rawTokens(text)) {
    out.set(token, (out.get(token) || 0) + 1);
  }
  return out;
}

function addPosting(
  postings: Map<string, Posting[]>,
  token: string,
  id: string,
  field: "title" | "tag" | "body",
  count: number,
): void {
  const list = postings.get(token);
  const posting: Posting =
    field === "title"
      ? { id, title: count, tag: 0, body: 0 }
      : field === "tag"
        ? { id, title: 0, tag: count, body: 0 }
        : { id, title: 0, tag: 0, body: count };
  if (list) list.push(posting);
  else postings.set(token, [posting]);
}

function matches(entry: KnowledgeEntry, opts: KnowledgeSearchOptions): boolean {
  if (opts.sourceIds && !opts.sourceIds.includes(entry.sourceId)) return false;
  if (opts.kinds && !opts.kinds.includes(entry.kind)) return false;
  if (opts.collectionId && entry.collectionId !== opts.collectionId) return false;
  if (opts.tags && opts.tags.length > 0) {
    for (const tag of opts.tags) {
      if (!entry.tags.includes(tag)) return false;
    }
  }
  return true;
}

function makeSnippet(entry: KnowledgeEntry, query: string): string {
  const text = entry.text || entry.title || "";
  if (!text) return "";
  const lower = text.toLowerCase();
  const q = query.trim().toLowerCase();
  const first = tokenizeKnowledge(query)[0] || "";
  const idx = q && lower.includes(q) ? lower.indexOf(q) : first ? lower.indexOf(first) : -1;
  if (idx < 0) {
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
  }
  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + 120);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export function buildKnowledgeIndex(
  entries: KnowledgeEntry[],
  rev = 0,
): KnowledgeIndex {
  const docs = new Map<string, DocInfo>();
  const postings = new Map<string, Posting[]>();
  let totalLen = 0;

  for (const entry of entries) {
    const title = countTokens(entry.title);
    const tags = countTokens(entry.tags.join(" "));
    const body = countTokens(entry.text);
    const len =
      [...title.values()].reduce((a, b) => a + b, 0) +
      [...tags.values()].reduce((a, b) => a + b, 0) +
      [...body.values()].reduce((a, b) => a + b, 0);
    docs.set(entry.id, { entry, len });
    totalLen += len;
    for (const [token, count] of title) addPosting(postings, token, entry.id, "title", count);
    for (const [token, count] of tags) addPosting(postings, token, entry.id, "tag", count);
    for (const [token, count] of body) addPosting(postings, token, entry.id, "body", count);
  }

  const avgLen = docs.size ? totalLen / docs.size : 1;
  const builtAt = Date.now();

  return {
    rev,
    size: docs.size,
    builtAt,
    get: (id) => docs.get(id)?.entry,
    search: (query, opts = {}) => {
      const tokens = tokenizeKnowledge(query);
      if (!tokens.length) return [];
      const limit = Math.max(1, opts.limit ?? 20);
      const scored = new Map<string, { score: number; why: Set<KnowledgeHit["why"][number]> }>();
      for (const token of tokens) {
        const list = postings.get(token);
        if (!list) continue;
        const df = list.length;
        const idf = Math.log(1 + (docs.size - df + 0.5) / (df + 0.5));
        for (const posting of list) {
          const doc = docs.get(posting.id);
          if (!doc || !matches(doc.entry, opts)) continue;
          const tf = posting.title * 3 + posting.tag * 2 + posting.body;
          if (tf <= 0) continue;
          const denom = tf + K1 * (1 - B + (B * doc.len) / avgLen);
          const gain = idf * ((tf * (K1 + 1)) / denom);
          const cur = scored.get(posting.id) || { score: 0, why: new Set() };
          cur.score += gain;
          if (posting.title > 0) cur.why.add("title");
          if (posting.tag > 0) cur.why.add("tag");
          if (posting.body > 0) cur.why.add("body");
          scored.set(posting.id, cur);
        }
      }
      const hits: KnowledgeHit[] = [];
      for (const [id, value] of scored) {
        const entry = docs.get(id);
        if (!entry) continue;
        hits.push({
          id,
          sourceId: entry.entry.sourceId,
          kind: entry.entry.kind,
          title: entry.entry.title,
          snippet: makeSnippet(entry.entry, query),
          score: Math.round(value.score * 1000) / 1000,
          cite: `k:${id}`,
          updatedAt: entry.entry.updatedAt,
          why: [...value.why],
        });
      }
      hits.sort(
        (a, b) =>
          b.score - a.score ||
          b.updatedAt - a.updatedAt ||
          a.id.localeCompare(b.id),
      );
      return hits.slice(0, limit);
    },
  };
}

let cached: { rev: number; index: KnowledgeIndex } | null = null;

/** 按 store 快照 rev 缓存索引；store refresh 后自动重建 */
export function getKnowledgeIndex(): KnowledgeIndex {
  const snap = getKnowledgeSnapshot();
  if (!cached || cached.rev !== snap.rev) {
    cached = { rev: snap.rev, index: buildKnowledgeIndex(snap.view.entries, snap.rev) };
  }
  return cached.index;
}

export function resetKnowledgeIndexForTests(): void {
  cached = null;
}
