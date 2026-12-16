/**
 * retrieveKnowledge（第二阶段：只读检索，不接入编排）
 * ------------------------------------------------------------------
 * - 默认关闭：开关关闭时返回 enabled=false，不建索引、不返回内容
 * - 显式 id 优先于搜索结果；其余按索引评分排序
 * - 按模式做字符预算打包；sourceId/kind/tag/collection 过滤下传索引
 */
import { isKnowledgeContractEnabled } from "./flag";
import { getKnowledgeIndex, type KnowledgeHit } from "./index";
import type {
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
}

function emptyBundle(
  mode: KnowledgeAgentMode,
  reason: KnowledgeBundle["reason"],
  started: number,
): KnowledgeBundle {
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
    latencyMs: Date.now() - started,
  };
}

export function retrieveKnowledge(input: RetrieveKnowledgeInput): KnowledgeBundle {
  const started = Date.now();
  const mode = input.mode ?? "auto";
  if (!isKnowledgeContractEnabled()) return emptyBundle(mode, "off", started);

  const policy = KNOWLEDGE_POLICY[mode];
  const index = getKnowledgeIndex();
  const indexRev = index.rev;
  const limit = Math.min(50, Math.max(1, input.limit ?? policy.topK));
  const filters = {
    sourceIds: input.sourceIds,
    kinds: input.kinds,
    tags: input.tags,
    collectionId: input.collectionId,
  };

  const candidates: KnowledgeHit[] = [];
  const seen = new Set<string>();
  for (const id of input.explicitIds || []) {
    const entry = index.get(id);
    if (!entry || seen.has(id)) continue;
    if (filters.sourceIds && !filters.sourceIds.includes(entry.sourceId)) continue;
    if (filters.kinds && !filters.kinds.includes(entry.kind)) continue;
    seen.add(id);
    candidates.push({
      id,
      sourceId: entry.sourceId,
      kind: entry.kind,
      title: entry.title,
      snippet: entry.text.length > 160 ? `${entry.text.slice(0, 160)}…` : entry.text,
      score: 0,
      cite: `k:${id}`,
      updatedAt: entry.updatedAt,
      why: ["explicit"],
    });
  }

  const query = (input.query || "").trim();
  if (query) {
    for (const hit of index.search(query, { ...filters, limit })) {
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      candidates.push(hit);
    }
  }

  const items: KnowledgeHit[] = [];
  let chars = 0;
  let truncated = false;
  for (const hit of candidates) {
    if (items.length >= limit) {
      truncated = true;
      break;
    }
    const cost = hit.title.length + hit.snippet.length + 8;
    if (chars + cost > policy.maxChars && items.length > 0) {
      truncated = true;
      break;
    }
    items.push({
      ...hit,
      snippet:
        hit.snippet.length > policy.maxItemChars
          ? `${hit.snippet.slice(0, policy.maxItemChars)}…`
          : hit.snippet,
    });
    chars += cost;
  }

  return {
    policyVersion: "kn-policy-1",
    mode,
    enabled: true,
    reason: items.length
      ? input.explicitIds && input.explicitIds.length
        ? "explicit"
        : "auto"
      : "none",
    items,
    citations: items.map((item) => ({
      id: item.id,
      title: item.title,
      sourceId: item.sourceId,
    })),
    chars,
    truncated,
    indexRev,
    latencyMs: Date.now() - started,
  };
}
