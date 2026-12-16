/**
 * 统一知识索引（第三阶段：增量重建 + 持久化缓存 + 检索埋点）
 * ------------------------------------------------------------------
 * - 按 store 快照 rev 懒重建；条目按内容哈希比对，只有变化的条目重新分词
 * - 缓存写入独立 key `kimo_kn_index_v1`：版本 / 条目哈希 / 容量任一不匹配即失效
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
  /** 命中的查询词个数（显式置顶为 0），用于解释召回原因 */
  matchedTokens: number;
}

export interface KnowledgeSearchOptions {
  sourceIds?: KnowledgeSourceId[];
  kinds?: KnowledgeEntryKind[];
  tags?: string[];
  collectionId?: string;
  limit?: number;
}

export interface KnowledgeSearchMeta {
  hits: KnowledgeHit[];
  /** 过滤后命中的条目总数（截断前） */
  total: number;
  tookMs: number;
}

export type KnowledgeIndexSource = "fresh" | "memory" | "cache";

export type KnowledgeCacheReadStatus =
  | "hit"
  | "miss"
  | "corrupt"
  | "version"
  | "oversized"
  | "unavailable"
  | "skipped";

export type KnowledgeCacheWriteStatus =
  | "written"
  | "unchanged"
  | "skipped"
  | "oversized"
  | "unavailable";

export interface KnowledgeIndexStats {
  rev: number;
  /** 文档数 */
  docs: number;
  /** 词表大小 */
  tokens: number;
  source: KnowledgeIndexSource;
  /** 复用上次分词结果的条目数 */
  reused: number;
  added: number;
  updated: number;
  removed: number;
  tokenizeMs: number;
  buildMs: number;
  cache: {
    read: KnowledgeCacheReadStatus;
    write: KnowledgeCacheWriteStatus;
    /** 缓存 JSON 长度（UTF-16 code unit 估算） */
    chars: number;
  };
}

export interface KnowledgeIndex {
  rev: number;
  size: number;
  builtAt: number;
  stats: KnowledgeIndexStats;
  search: (query: string, opts?: KnowledgeSearchOptions) => KnowledgeHit[];
  searchWithMeta: (query: string, opts?: KnowledgeSearchOptions) => KnowledgeSearchMeta;
  get: (id: string) => KnowledgeEntry | undefined;
}

interface Posting {
  id: string;
  token: string;
  title: number;
  tag: number;
  body: number;
}

interface DocRecord {
  id: string;
  /** 内容哈希：只覆盖参与索引的 title/tags/text */
  hash: string;
  len: number;
  entry: KnowledgeEntry;
  postings: Posting[];
}

interface IndexCore {
  docs: Map<string, DocRecord>;
  postings: Map<string, Posting[]>;
  totalLen: number;
}

const K1 = 1.2;
const B = 0.75;

/** 索引缓存 key：与用户数据 key 完全隔离，可随时删除 */
export const KNOWLEDGE_INDEX_CACHE_KEY = "kimo_kn_index_v1";
/** 缓存结构版本：改字段/算法时递增，旧缓存自动失效 */
export const KNOWLEDGE_INDEX_CACHE_VERSION = 3;
/** 容量上限：超出即不读不写，避免 localStorage 膨胀 */
export const KNOWLEDGE_INDEX_CACHE_LIMITS = {
  maxDocs: 1000,
  maxCacheChars: 320_000,
} as const;

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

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

/** FNV-1a 32 位：只覆盖参与索引的字段，内容不变即可复用分词结果 */
export function hashKnowledgeEntry(entry: KnowledgeEntry): string {
  const src = `${entry.title}\u0000${entry.tags.join("\u0001")}\u0000${entry.text}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** 过滤谓词：索引内部与显式 id 置顶共用，避免两套语义 */
export function matchesKnowledgeFilters(
  entry: KnowledgeEntry,
  opts: KnowledgeSearchOptions,
): boolean {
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

function buildDocRecord(entry: KnowledgeEntry, hash: string): DocRecord {
  const title = countTokens(entry.title);
  const tags = countTokens(entry.tags.join(" "));
  const body = countTokens(entry.text);
  const postings: Posting[] = [];
  let len = 0;
  for (const [token, count] of title) {
    postings.push({ id: entry.id, token, title: count, tag: 0, body: 0 });
    len += count;
  }
  for (const [token, count] of tags) {
    postings.push({ id: entry.id, token, title: 0, tag: count, body: 0 });
    len += count;
  }
  for (const [token, count] of body) {
    postings.push({ id: entry.id, token, title: 0, tag: 0, body: count });
    len += count;
  }
  return { id: entry.id, hash, len, entry, postings };
}

function applyDoc(core: IndexCore, doc: DocRecord): void {
  core.docs.set(doc.id, doc);
  core.totalLen += doc.len;
  for (const posting of doc.postings) {
    const list = core.postings.get(posting.token);
    if (list) list.push(posting);
    else core.postings.set(posting.token, [posting]);
  }
}

interface RebuildCounts {
  reused: number;
  added: number;
  updated: number;
  removed: number;
  tokenizeMs: number;
}

/**
 * 增量重建：未变化条目直接复用上一次的 DocRecord（不重新分词）。
 * 返回新的 core，避免旧索引对象被就地修改。
 */
function rebuildCore(prev: IndexCore | null, entries: KnowledgeEntry[]): RebuildCounts & {
  core: IndexCore;
} {
  const core: IndexCore = { docs: new Map(), postings: new Map(), totalLen: 0 };
  const nextIds = new Set<string>();
  const counts: RebuildCounts = { reused: 0, added: 0, updated: 0, removed: 0, tokenizeMs: 0 };

  for (const entry of entries) {
    nextIds.add(entry.id);
    const hash = hashKnowledgeEntry(entry);
    const prior = prev?.docs.get(entry.id);
    if (prior?.hash === hash) {
      applyDoc(core, { ...prior, entry });
      counts.reused += 1;
      continue;
    }
    if (prior) counts.updated += 1;
    else counts.added += 1;
    const startedAt = nowMs();
    const doc = buildDocRecord(entry, hash);
    counts.tokenizeMs += nowMs() - startedAt;
    applyDoc(core, doc);
  }

  if (prev) {
    for (const id of prev.docs.keys()) {
      if (!nextIds.has(id)) counts.removed += 1;
    }
  }
  return { core, ...counts };
}

interface ScoredDoc {
  score: number;
  why: Set<KnowledgeHit["why"][number]>;
  matched: Set<string>;
}

function searchCore(
  core: IndexCore,
  query: string,
  opts: KnowledgeSearchOptions,
): KnowledgeSearchMeta {
  const startedAt = nowMs();
  const tokens = tokenizeKnowledge(query);
  if (!tokens.length) return { hits: [], total: 0, tookMs: round2(nowMs() - startedAt) };
  const limit = Math.max(1, opts.limit ?? 20);
  const docsSize = core.docs.size;
  if (!docsSize) return { hits: [], total: 0, tookMs: round2(nowMs() - startedAt) };
  const avgLen = core.totalLen / docsSize;
  const scored = new Map<string, ScoredDoc>();

  for (const token of tokens) {
    const list = core.postings.get(token);
    if (!list) continue;
    const df = list.length;
    const idf = Math.log(1 + (docsSize - df + 0.5) / (df + 0.5));
    for (const posting of list) {
      const doc = core.docs.get(posting.id);
      if (!doc || !matchesKnowledgeFilters(doc.entry, opts)) continue;
      const tf = posting.title * 3 + posting.tag * 2 + posting.body;
      if (tf <= 0) continue;
      const denom = tf + K1 * (1 - B + (B * doc.len) / avgLen);
      const gain = idf * ((tf * (K1 + 1)) / denom);
      const cur = scored.get(posting.id) || { score: 0, why: new Set(), matched: new Set() };
      cur.score += gain;
      if (posting.title > 0) cur.why.add("title");
      if (posting.tag > 0) cur.why.add("tag");
      if (posting.body > 0) cur.why.add("body");
      cur.matched.add(token);
      scored.set(posting.id, cur);
    }
  }

  const hits: KnowledgeHit[] = [];
  for (const [id, value] of scored) {
    const doc = core.docs.get(id);
    if (!doc) continue;
    hits.push({
      id,
      sourceId: doc.entry.sourceId,
      kind: doc.entry.kind,
      title: doc.entry.title,
      snippet: makeSnippet(doc.entry, query),
      score: Math.round(value.score * 1000) / 1000,
      cite: `k:${id}`,
      updatedAt: doc.entry.updatedAt,
      why: [...value.why],
      matchedTokens: value.matched.size,
    });
  }
  hits.sort(
    (a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
  );
  return {
    hits: hits.slice(0, limit),
    total: hits.length,
    tookMs: round2(nowMs() - startedAt),
  };
}

function makeIndex(
  core: IndexCore,
  rev: number,
  builtAt: number,
  stats: KnowledgeIndexStats,
): KnowledgeIndex {
  return {
    rev,
    size: core.docs.size,
    builtAt,
    stats,
    get: (id) => core.docs.get(id)?.entry,
    search: (query, opts = {}) => searchCore(core, query, opts).hits,
    searchWithMeta: (query, opts = {}) => searchCore(core, query, opts),
  };
}

function removeCache(): void {
  try {
    localStorage.removeItem(KNOWLEDGE_INDEX_CACHE_KEY);
  } catch {
    /* 存储不可用：忽略 */
  }
}

interface CacheReadResult {
  status: KnowledgeCacheReadStatus;
  core: IndexCore | null;
  chars: number;
}

function readCache(entries: KnowledgeEntry[]): CacheReadResult {
  const limits = KNOWLEDGE_INDEX_CACHE_LIMITS;
  if (entries.length > limits.maxDocs) {
    removeCache();
    return { status: "oversized", core: null, chars: 0 };
  }
  let raw: string | null;
  try {
    raw = localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY);
  } catch {
    return { status: "unavailable", core: null, chars: 0 };
  }
  if (raw === null) return { status: "miss", core: null, chars: 0 };
  if (raw.length > limits.maxCacheChars) {
    removeCache();
    return { status: "oversized", core: null, chars: raw.length };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    removeCache();
    return { status: "corrupt", core: null, chars: raw.length };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    removeCache();
    return { status: "corrupt", core: null, chars: raw.length };
  }
  const obj = payload as Record<string, unknown>;
  if (obj.v !== KNOWLEDGE_INDEX_CACHE_VERSION) {
    removeCache();
    return { status: "version", core: null, chars: raw.length };
  }

  const restored = deserializeCore(obj, entries);
  if (restored === "stale") return { status: "miss", core: null, chars: raw.length };
  if (!restored) {
    removeCache();
    return { status: "corrupt", core: null, chars: raw.length };
  }
  return { status: "hit", core: restored, chars: raw.length };
}

function deserializeCore(
  payload: Record<string, unknown>,
  entries: KnowledgeEntry[],
): IndexCore | "stale" | null {
  const docsRaw = payload.docs;
  const tokensRaw = payload.tokens;
  if (!Array.isArray(docsRaw) || !tokensRaw || typeof tokensRaw !== "object") return null;
  if (docsRaw.length !== entries.length) return "stale";

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const records: DocRecord[] = [];
  const docs = new Map<string, DocRecord>();
  for (const item of docsRaw) {
    if (!Array.isArray(item) || item.length !== 3) return null;
    const [id, hash, len] = item;
    if (typeof id !== "string" || typeof hash !== "string") return null;
    if (typeof len !== "number" || !Number.isFinite(len) || len < 0) return null;
    const entry = byId.get(id);
    if (!entry) return "stale";
    if (hashKnowledgeEntry(entry) !== hash) return "stale";
    const doc: DocRecord = { id, hash, len, entry, postings: [] };
    records.push(doc);
    docs.set(id, doc);
  }

  const postings = new Map<string, Posting[]>();
  let totalLen = 0;
  for (const doc of records) totalLen += doc.len;

  for (const [token, list] of Object.entries(tokensRaw as Record<string, unknown>)) {
    if (!Array.isArray(list)) return null;
    const out: Posting[] = [];
    for (const item of list) {
      if (!Array.isArray(item) || item.length !== 3) return null;
      const [docIndex, field, count] = item;
      if (!Number.isInteger(docIndex) || docIndex < 0 || docIndex >= records.length) return null;
      if (field !== 0 && field !== 1 && field !== 2) return null;
      if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return null;
      const doc = records[docIndex as number];
      const posting: Posting = {
        id: doc.id,
        token,
        title: field === 0 ? count : 0,
        tag: field === 1 ? count : 0,
        body: field === 2 ? count : 0,
      };
      out.push(posting);
      doc.postings.push(posting);
    }
    if (out.length) postings.set(token, out);
  }

  return { docs, postings, totalLen };
}

function serializeCore(core: IndexCore): string {
  const docs = [...core.docs.values()];
  const docIndex = new Map(docs.map((doc, index) => [doc.id, index]));
  const tokens: Record<string, number[][]> = Object.create(null);
  for (const [token, list] of core.postings) {
    const compact: number[][] = [];
    for (const posting of list) {
      const index = docIndex.get(posting.id);
      if (index === undefined) continue;
      const field = posting.title > 0 ? 0 : posting.tag > 0 ? 1 : 2;
      const count = posting.title || posting.tag || posting.body;
      compact.push([index, field, count]);
    }
    if (compact.length) tokens[token] = compact;
  }
  return JSON.stringify({
    v: KNOWLEDGE_INDEX_CACHE_VERSION,
    docs: docs.map((doc) => [doc.id, doc.hash, doc.len]),
    tokens,
  });
}

interface CacheWriteResult {
  status: KnowledgeCacheWriteStatus;
  chars: number;
}

function writeCache(
  core: IndexCore,
  entries: KnowledgeEntry[],
  opts: {
    hadCache: boolean;
    assumeValid: boolean;
    changed: number;
    reusedAll: boolean;
    cacheChars: number;
  },
): CacheWriteResult {
  const limits = KNOWLEDGE_INDEX_CACHE_LIMITS;
  if (entries.length === 0 || entries.length > limits.maxDocs) {
    removeCache();
    return { status: entries.length === 0 ? "skipped" : "oversized", chars: 0 };
  }
  // 内容未变且已知缓存与当前索引一致：直接复用，避免每次 refresh 重写几百 KB
  if (opts.changed === 0 && opts.reusedAll && (opts.hadCache || opts.assumeValid)) {
    return { status: "unchanged", chars: opts.cacheChars };
  }
  const payload = serializeCore(core);
  if (payload.length > limits.maxCacheChars) {
    removeCache();
    return { status: "oversized", chars: payload.length };
  }
  try {
    localStorage.setItem(KNOWLEDGE_INDEX_CACHE_KEY, payload);
  } catch {
    return { status: "unavailable", chars: payload.length };
  }
  return { status: "written", chars: payload.length };
}

export function buildKnowledgeIndex(
  entries: KnowledgeEntry[],
  rev = 0,
): KnowledgeIndex {
  const startedAt = nowMs();
  const rebuilt = rebuildCore(null, entries);
  return makeIndex(rebuilt.core, rev, Date.now(), {
    rev,
    docs: rebuilt.core.docs.size,
    tokens: rebuilt.core.postings.size,
    source: "fresh",
    reused: rebuilt.reused,
    added: rebuilt.added,
    updated: rebuilt.updated,
    removed: rebuilt.removed,
    tokenizeMs: round2(rebuilt.tokenizeMs),
    buildMs: round2(nowMs() - startedAt),
    cache: { read: "skipped", write: "skipped", chars: 0 },
  });
}

interface CachedIndex {
  rev: number;
  core: IndexCore;
  index: KnowledgeIndex;
  /** 持久化缓存是否与当前 core 一致（用于跳过未变化时的重复写入） */
  cacheValid: boolean;
  cacheChars: number;
}

let cached: CachedIndex | null = null;

/**
 * 按 store 快照 rev 取索引：
 * 1) rev 未变 → 直接复用
 * 2) 内存里有上一版 → 增量重建（只对变化条目重新分词）
 * 3) 首次/内存被清 → 尝试读持久化缓存，校验失败则全量重建
 */
export function getKnowledgeIndex(): KnowledgeIndex {
  const snap = getKnowledgeSnapshot();
  if (cached && cached.rev === snap.rev) return cached.index;

  const startedAt = nowMs();
  const entries = snap.view.entries;
  let base: IndexCore | null = null;
  let cacheRead: KnowledgeCacheReadStatus = "skipped";
  let cacheChars = 0;

  if (cached) {
    base = cached.core;
  } else {
    const restored = readCache(entries);
    cacheRead = restored.status;
    base = restored.core;
    cacheChars = restored.chars;
  }

  const rebuilt = rebuildCore(base, entries);
  const changed = rebuilt.added + rebuilt.updated + rebuilt.removed;
  const write = writeCache(rebuilt.core, entries, {
    hadCache: cacheRead === "hit",
    assumeValid: cached?.cacheValid ?? false,
    changed,
    reusedAll: entries.length > 0 && rebuilt.reused === entries.length,
    cacheChars: cached?.cacheChars ?? cacheChars,
  });

  const source: KnowledgeIndexSource = cacheRead === "hit" ? "cache" : base ? "memory" : "fresh";
  const index = makeIndex(rebuilt.core, snap.rev, Date.now(), {
    rev: snap.rev,
    docs: rebuilt.core.docs.size,
    tokens: rebuilt.core.postings.size,
    source,
    reused: rebuilt.reused,
    added: rebuilt.added,
    updated: rebuilt.updated,
    removed: rebuilt.removed,
    tokenizeMs: round2(rebuilt.tokenizeMs),
    buildMs: round2(nowMs() - startedAt),
    cache: { read: cacheRead, write: write.status, chars: write.chars },
  });
  cached = {
    rev: snap.rev,
    core: rebuilt.core,
    index,
    cacheValid: write.status === "written" || write.status === "unchanged",
    cacheChars: write.chars,
  };
  return index;
}

/** 清空持久化索引缓存（不影响用户数据） */
export function clearKnowledgeIndexCache(): void {
  removeCache();
  if (cached) cached = { ...cached, cacheValid: false, cacheChars: 0 };
}

/** 测试用：清空内存索引（保留持久化缓存，便于验证缓存命中） */
export function resetKnowledgeIndexMemoryForTests(): void {
  cached = null;
}

/** 测试用：清空内存与持久化索引缓存 */
export function resetKnowledgeIndexForTests(): void {
  cached = null;
  removeCache();
}
