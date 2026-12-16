/**
 * retrieveKnowledge（第三阶段：只读检索 + 质量/延迟埋点）
 * ------------------------------------------------------------------
 * - 默认关闭：开关关闭时返回 enabled=false，不建索引、不返回内容、不写缓存
 * - 显式 id 优先于搜索结果，且与自动召回共用同一套过滤谓词
 * - 按模式做字符预算打包；sourceId/kind/tag/collection 过滤下传索引
 * - 返回 latencyMs、命中原因、裁剪统计与索引构建信息，供编排层与排查使用
 */
import { isKnowledgeContractEnabled } from "./flag";
import {
  getKnowledgeIndex,
  matchesKnowledgeFilters,
  tokenizeKnowledge,
  type KnowledgeHit,
  type KnowledgeIndexStats,
  type KnowledgeSearchOptions,
} from "./index";
import type {
  KnowledgeEntry,
  KnowledgeEntryKind,
  KnowledgeSourceId,
} from "./contract";

export type KnowledgeAgentMode = "fast" | "auto" | "deep";

export interface KnowledgePolicy {
  maxChars: number;
  maxItemChars: number;
  topK: number;
}

/** 初始预算与架构设计一致；后续接入编排前可用固定查询集校准 */
export const KNOWLEDGE_POLICY: Record<KnowledgeAgentMode, KnowledgePolicy> = {
  fast: { maxChars: 1200, maxItemChars: 400, topK: 2 },
  auto: { maxChars: 2400, maxItemChars: 500, topK: 4 },
  deep: { maxChars: 4800, maxItemChars: 700, topK: 8 },
};

export interface RetrieveKnowledgeInput {
  query: string;
  mode?: KnowledgeAgentMode;
  sourceIds?: KnowledgeSourceId[];
  kinds?: KnowledgeEntryKind[];
  tags?: string[];
  collectionId?: string;
  /** 置顶/附件/当前页：不参与评分，直接置顶 */
  explicitIds?: string[];
  /** 覆盖模式默认 topK；不会超过 50 */
  limit?: number;
}

/** 命中原因计数：按最终返回的 items 统计，一条结果可同时命中多个字段 */
export interface KnowledgeHitReasons {
  explicit: number;
  title: number;
  tag: number;
  body: number;
}

/** 裁剪统计：解释"为什么只拿到这些" */
export interface KnowledgeTruncationStats {
  /** 过滤后的匹配总数（索引匹配 + 显式，截断前） */
  matched: number;
  /** 去重后进入预算打包的候选数 */
  candidates: number;
  returned: number;
  /** 因 topK/limit 丢弃 */
  droppedByLimit: number;
  /** 因字符预算丢弃 */
  droppedByBudget: number;
  /** 片段被 maxItemChars 裁剪的条数 */
  trimmedItems: number;
  /** 丢弃候选本应占用的字符数 */
  droppedChars: number;
  /** 片段裁剪掉的字符数 */
  trimmedChars: number;
  budgetChars: number;
  usedChars: number;
  maxItemChars: number;
}

export interface KnowledgeRetrievalStats {
  queryTokens: number;
  hitReasons: KnowledgeHitReasons;
  truncation: KnowledgeTruncationStats;
  searchMs: number;
  latencyMs: number;
  /** 本次检索实际使用的索引快照 */
  index: KnowledgeIndexStats | null;
}

export interface KnowledgeBundle {
  policyVersion: "kn-policy-1";
  mode: KnowledgeAgentMode;
  enabled: boolean;
  reason: "off" | "explicit" | "auto" | "none";
  items: KnowledgeHit[];
  citations: { id: string; title: string; sourceId: KnowledgeSourceId }[];
  chars: number;
  truncated: boolean;
  indexRev: number;
  latencyMs: number;
  stats: KnowledgeRetrievalStats;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function zeroTruncation(policy: KnowledgePolicy): KnowledgeTruncationStats {
  return {
    matched: 0,
    candidates: 0,
    returned: 0,
    droppedByLimit: 0,
    droppedByBudget: 0,
    trimmedItems: 0,
    droppedChars: 0,
    trimmedChars: 0,
    budgetChars: policy.maxChars,
    usedChars: 0,
    maxItemChars: policy.maxItemChars,
  };
}

function emptyBundle(
  mode: KnowledgeAgentMode,
  reason: KnowledgeBundle["reason"],
  started: number,
): KnowledgeBundle {
  const policy = KNOWLEDGE_POLICY[mode];
  return {
    policyVersion: "kn-policy-1",
    mode,
    enabled: reason !== "off",
    reason,
    items: [],
    citations: [],
    chars: 0,
    truncated: false,
    indexRev: 0,
    latencyMs: round2(nowMs() - started),
    stats: {
      queryTokens: 0,
      hitReasons: { explicit: 0, title: 0, tag: 0, body: 0 },
      truncation: zeroTruncation(policy),
      searchMs: 0,
      latencyMs: round2(nowMs() - started),
      index: null,
    },
  };
}

function explicitHit(entry: KnowledgeEntry): KnowledgeHit {
  return {
    id: entry.id,
    sourceId: entry.sourceId,
    kind: entry.kind,
    title: entry.title,
    snippet: entry.text.length > 160 ? `${entry.text.slice(0, 160)}…` : entry.text,
    score: 0,
    cite: `k:${entry.id}`,
    updatedAt: entry.updatedAt,
    why: ["explicit"],
    matchedTokens: 0,
  };
}

export function retrieveKnowledge(input: RetrieveKnowledgeInput): KnowledgeBundle {
  const started = nowMs();
  const mode = input.mode ?? "auto";
  if (!isKnowledgeContractEnabled()) return emptyBundle(mode, "off", started);

  const policy = KNOWLEDGE_POLICY[mode];
  const index = getKnowledgeIndex();
  const indexRev = index.rev;
  const limit = Math.min(50, Math.max(1, input.limit ?? policy.topK));
  const filters: KnowledgeSearchOptions = {
    sourceIds: input.sourceIds,
    kinds: input.kinds,
    tags: input.tags,
    collectionId: input.collectionId,
  };

  const candidates: KnowledgeHit[] = [];
  const seen = new Set<string>();
  let explicitAccepted = 0;
  for (const id of input.explicitIds || []) {
    if (seen.has(id)) continue;
    const entry = index.get(id);
    if (!entry || !matchesKnowledgeFilters(entry, filters)) continue;
    seen.add(id);
    explicitAccepted += 1;
    candidates.push(explicitHit(entry));
  }

  const query = (input.query || "").trim();
  let searchMs = 0;
  let matched = explicitAccepted;
  if (query) {
    // 多取 explicitAccepted 条，既保证置顶后仍有足够候选，也便于扣掉与显式 id 的重叠
    const meta = index.searchWithMeta(query, { ...filters, limit: limit + explicitAccepted });
    searchMs = meta.tookMs;
    const overlap = meta.hits.filter((hit) => seen.has(hit.id)).length;
    matched += meta.total - overlap;
    for (const hit of meta.hits) {
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      candidates.push(hit);
    }
  }

  const items: KnowledgeHit[] = [];
  const reasons: KnowledgeHitReasons = { explicit: 0, title: 0, tag: 0, body: 0 };
  const truncation = zeroTruncation(policy);
  truncation.matched = matched;
  truncation.candidates = candidates.length;

  for (let i = 0; i < candidates.length; i += 1) {
    const hit = candidates[i];
    if (items.length >= limit) break;
    const snippet =
      hit.snippet.length > policy.maxItemChars
        ? `${hit.snippet.slice(0, policy.maxItemChars)}…`
        : hit.snippet;
    const trimmed = snippet.length !== hit.snippet.length;
    const cost = hit.title.length + snippet.length + 8;
    if (truncation.usedChars + cost > policy.maxChars && items.length > 0) {
      truncation.droppedByBudget = candidates.length - i;
      truncation.droppedChars = remainingCost(candidates, i, policy.maxItemChars);
      break;
    }
    items.push(trimmed ? { ...hit, snippet } : hit);
    if (trimmed) {
      truncation.trimmedItems += 1;
      truncation.trimmedChars += hit.snippet.length - snippet.length;
    }
    truncation.usedChars += cost;
    for (const why of hit.why) reasons[why] += 1;
  }

  const chars = truncation.usedChars;
  truncation.returned = items.length;
  // 索引只返回 limit + 显式条数，超出部分用 matched 反推，保证"因 topK 丢弃"可解释
  truncation.droppedByLimit = Math.max(
    0,
    matched - items.length - truncation.droppedByBudget,
  );
  const latencyMs = round2(nowMs() - started);

  return {
    policyVersion: "kn-policy-1",
    mode,
    enabled: true,
    reason: items.length === 0 ? "none" : reasons.explicit > 0 ? "explicit" : "auto",
    items,
    citations: items.map((item) => ({
      id: item.id,
      title: item.title,
      sourceId: item.sourceId,
    })),
    chars,
    truncated: truncation.droppedByLimit + truncation.droppedByBudget > 0,
    indexRev,
    latencyMs,
    stats: {
      queryTokens: query ? tokenizeKnowledge(query).length : 0,
      hitReasons: reasons,
      truncation,
      searchMs,
      latencyMs,
      index: index.stats,
    },
  };
}

function remainingCost(
  candidates: KnowledgeHit[],
  from: number,
  maxItemChars: number,
): number {
  let total = 0;
  for (let i = from; i < candidates.length; i += 1) {
    const hit = candidates[i];
    total += hit.title.length + Math.min(hit.snippet.length, maxItemChars) + 8;
  }
  return total;
}
