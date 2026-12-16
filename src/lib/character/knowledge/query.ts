/**
 * Character Knowledge Engine · 统一检索 API
 * ------------------------------------------------------------------
 * 设计原则：
 * 1. **按 character_id 限定**：先解析角色，再只在该角色的知识行内检索；
 *    不接受「全库模糊搜」来绕过角色边界。
 * 2. **无资料就返回未命中**：`status: "miss"` + 明确 `missReason`，绝不生成内容。
 * 3. **来源透明**：命中项带 official / user / ai-generated，引用同样带来源。
 * 4. **权限检查**：restricted 条目需显式授权，ai-generated 可被调用方关闭。
 * 5. **可插拔语义检索**：关键词为主；可选 retriever 做补充召回，失败不影响关键词结果。
 *
 * 同名消歧：只给 characterId 时精确命中；只给 characterName 时，若命中多个角色，
 * 返回 `status: "ambiguous"` 与候选列表，不猜测用户指谁。
 */

import type { CharacterRecord, CharacterSource } from "../types";
import { tokenizeKnowledge } from "../../knowledge";
import {
  loadCharacterCollection,
} from "../store";
import {
  loadCharacterKnowledge,
  loadCharacterKnowledgeCollection,
} from "./store";
import {
  getCharacterSemanticRetriever,
  type CharacterSemanticRetriever,
} from "./semantic";
import {
  CHARACTER_KNOWLEDGE_LAYER_LABEL,
  CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
  type CharacterKnowledgeCollectionRecord,
  type CharacterKnowledgeItem,
  type CharacterKnowledgeLayer,
  type CharacterKnowledgeRecord,
  type CharacterKnowledgeSource,
} from "./types";

export interface CharacterKnowledgeAccess {
  /** 调用方：UI / Agent 工具 / Persona 装配；用于未来审计与差异化权限 */
  readonly caller?: "ui" | "agent" | "persona";
  /** 是否允许读取 restricted 条目（默认 false） */
  readonly allowRestricted?: boolean;
  /** 是否允许读取 AI 生成条目（默认 true；关闭后只返回 official/user） */
  readonly allowAiGenerated?: boolean;
  /** 只允许这些来源（与 query.sources 取交集） */
  readonly sources?: readonly CharacterKnowledgeSource[];
}

export interface CharacterKnowledgeQuery {
  /** 精确角色 id；与 characterName 同时存在时以 id 为准 */
  readonly characterId?: string;
  /** 角色名/别名；用于同名消歧 */
  readonly characterName?: string;
  readonly query: string;
  readonly layers?: readonly CharacterKnowledgeLayer[];
  readonly sources?: readonly CharacterKnowledgeSource[];
  /** 默认 5，最大 20 */
  readonly limit?: number;
  readonly access?: CharacterKnowledgeAccess;
}

export type CharacterKnowledgeMissReason =
  | "empty-query"
  | "character-not-found"
  | "ambiguous-character"
  | "no-knowledge"
  | "no-match"
  | "permission-denied";

export type CharacterKnowledgeWhy = "title" | "keyword" | "tag" | "content" | "semantic";

export interface CharacterKnowledgeHit {
  /** 全局 id：`${characterId}:${itemId}` */
  readonly id: string;
  readonly characterId: string;
  readonly itemId: string;
  readonly layer: CharacterKnowledgeLayer;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly source: CharacterKnowledgeSource;
  readonly knowledgeVersion: string;
  readonly updatedAt: string;
  readonly why: readonly CharacterKnowledgeWhy[];
  readonly matchedTokens: number;
}

export interface CharacterKnowledgeCitation {
  readonly id: string;
  readonly itemId: string;
  readonly title: string;
  readonly layer: CharacterKnowledgeLayer;
  readonly source: CharacterKnowledgeSource;
  readonly knowledgeVersion: string;
}

export interface CharacterKnowledgeDenied {
  readonly itemId: string;
  readonly title: string;
  readonly source: CharacterKnowledgeSource;
  readonly reason: "visibility" | "source";
}

export interface CharacterKnowledgeCandidate {
  readonly characterId: string;
  readonly name: string;
  readonly source?: CharacterSource;
  readonly hasKnowledge: boolean;
}

export interface CharacterKnowledgeQueryStats {
  readonly totalItems: number;
  /** 命中但被权限/来源过滤的条目也计入 matched，便于解释“为什么少了” */
  readonly matched: number;
  readonly returned: number;
  readonly keywordHits: number;
  readonly semanticHits: number;
  readonly denied: number;
  readonly latencyMs: number;
}

export interface CharacterKnowledgeQueryResult {
  readonly status: "hit" | "miss" | "ambiguous";
  readonly characterId: string | null;
  readonly characterName: string | null;
  readonly knowledgeVersion: string | null;
  readonly items: readonly CharacterKnowledgeHit[];
  readonly citations: readonly CharacterKnowledgeCitation[];
  readonly denied: readonly CharacterKnowledgeDenied[];
  readonly candidates: readonly CharacterKnowledgeCandidate[];
  readonly missReason: CharacterKnowledgeMissReason | null;
  readonly warnings: readonly string[];
  readonly stats: CharacterKnowledgeQueryStats;
}

/** 测试/宿主可注入依赖，避免读写 localStorage。 */
export interface CharacterKnowledgeRetrievalDeps {
  readonly collection?: CharacterKnowledgeCollectionRecord | null;
  readonly characters?: readonly CharacterRecord[] | null;
  readonly semanticRetriever?: CharacterSemanticRetriever | null;
  readonly now?: number;
}

interface ResolvedCharacter {
  readonly characterId: string;
  readonly characterName: string;
  readonly record: CharacterKnowledgeRecord | null;
}

type ResolveResult =
  | { readonly status: "resolved"; readonly value: ResolvedCharacter }
  | { readonly status: "not-found" }
  | { readonly status: "ambiguous"; readonly candidates: CharacterKnowledgeCandidate[] };

interface ScoredItem {
  readonly item: CharacterKnowledgeItem;
  score: number;
  readonly why: Set<CharacterKnowledgeWhy>;
  matchedTokens: number;
}

const MAX_LIMIT = 20;

function nowMs(): number {
  return Date.now();
}

function normalizeName(value: string): string {
  return (value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function emptyStats(latencyMs: number): CharacterKnowledgeQueryStats {
  return {
    totalItems: 0,
    matched: 0,
    returned: 0,
    keywordHits: 0,
    semanticHits: 0,
    denied: 0,
    latencyMs: round2(latencyMs),
  };
}

function missResult(
  reason: CharacterKnowledgeMissReason,
  started: number,
  extra: Partial<Pick<CharacterKnowledgeQueryResult, "characterId" | "characterName" | "candidates" | "warnings" | "denied">> = {},
): CharacterKnowledgeQueryResult {
  return {
    status: "miss",
    characterId: extra.characterId ?? null,
    characterName: extra.characterName ?? null,
    knowledgeVersion: null,
    items: [],
    citations: [],
    denied: extra.denied ?? [],
    candidates: extra.candidates ?? [],
    missReason: reason,
    warnings: extra.warnings ?? [],
    stats: emptyStats(nowMs() - started),
  };
}

function ambiguousResult(
  candidates: readonly CharacterKnowledgeCandidate[],
  characterName: string,
  started: number,
): CharacterKnowledgeQueryResult {
  return {
    status: "ambiguous",
    characterId: null,
    characterName,
    knowledgeVersion: null,
    items: [],
    citations: [],
    denied: [],
    candidates,
    missReason: "ambiguous-character",
    warnings: ["同名角色命中多个，请传 characterId 精确指定"],
    stats: emptyStats(nowMs() - started),
  };
}

/**
 * 解析角色：id 精确优先；否则按名字/别名精确匹配（忽略空格与大小写）。
 * 名字命中多个 → ambiguous，不猜测。
 */
function resolveCharacter(
  query: CharacterKnowledgeQuery,
  collection: CharacterKnowledgeCollectionRecord,
  characters: readonly CharacterRecord[],
): ResolveResult {
  const id = (query.characterId || "").trim();
  if (id) {
    const record = collection.records.find((item) => item.characterId === id) ?? null;
    const character = characters.find((item) => item.identity.characterId === id);
    if (!record && !character) return { status: "not-found" };
    return {
      status: "resolved",
      value: {
        characterId: id,
        characterName: character?.identity.name || record?.characterName || "",
        record,
      },
    };
  }

  const name = normalizeName(query.characterName || "");
  if (!name) return { status: "not-found" };

  const byId = new Map<string, CharacterKnowledgeCandidate>();
  for (const character of characters) {
    const names = [character.identity.name, ...(character.identity.aliases || [])];
    if (!names.some((item) => normalizeName(item) === name)) continue;
    const hasKnowledge = collection.records.some(
      (record) => record.characterId === character.identity.characterId,
    );
    byId.set(character.identity.characterId, {
      characterId: character.identity.characterId,
      name: character.identity.name,
      source: character.identity.source,
      hasKnowledge,
    });
  }
  for (const record of collection.records) {
    if (!record.characterName || normalizeName(record.characterName) !== name) continue;
    if (byId.has(record.characterId)) {
      const existing = byId.get(record.characterId);
      if (existing) byId.set(record.characterId, { ...existing, hasKnowledge: true });
      continue;
    }
    byId.set(record.characterId, {
      characterId: record.characterId,
      name: record.characterName,
      hasKnowledge: true,
    });
  }

  const candidates = [...byId.values()];
  if (candidates.length === 0) return { status: "not-found" };
  if (candidates.length > 1) return { status: "ambiguous", candidates };

  const only = candidates[0];
  const record =
    collection.records.find((item) => item.characterId === only.characterId) ?? null;
  return {
    status: "resolved",
    value: {
      characterId: only.characterId,
      characterName: only.name,
      record,
    },
  };
}

function asTokenSet(text: string): Set<string> {
  return new Set(tokenizeKnowledge(text));
}

function scoreItem(
  item: CharacterKnowledgeItem,
  queryTokens: readonly string[],
  queryText: string,
): ScoredItem | null {
  const titleTokens = asTokenSet(item.title);
  const keywordTokens = asTokenSet((item.keywords || []).join(" "));
  const tagTokens = asTokenSet((item.tags || []).join(" "));
  const contentTokens = asTokenSet(item.content);
  const why = new Set<CharacterKnowledgeWhy>();
  let score = 0;
  let matchedTokens = 0;

  for (const token of queryTokens) {
    if (titleTokens.has(token)) {
      score += 3;
      matchedTokens += 1;
      why.add("title");
    } else if (keywordTokens.has(token)) {
      score += 2.5;
      matchedTokens += 1;
      why.add("keyword");
    } else if (tagTokens.has(token)) {
      score += 2;
      matchedTokens += 1;
      why.add("tag");
    } else if (contentTokens.has(token)) {
      score += 1;
      matchedTokens += 1;
      why.add("content");
    }
  }

  const phrase = queryText.trim().toLowerCase();
  if (phrase) {
    if (item.title.toLowerCase().includes(phrase)) score += 6;
    else if (item.content.toLowerCase().includes(phrase)) score += 2;
  }

  if (score <= 0) return null;
  return { item, score, why, matchedTokens };
}

function makeSnippet(item: CharacterKnowledgeItem, queryText: string): string {
  const text = item.content.trim();
  if (!text) return item.title;
  const query = queryText.trim().toLowerCase();
  const index = query ? text.toLowerCase().indexOf(query) : -1;
  if (index < 0) return text.length > 160 ? `${text.slice(0, 160)}…` : text;
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + 120);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function sourceAllowed(
  source: CharacterKnowledgeSource,
  query: CharacterKnowledgeQuery,
  access: CharacterKnowledgeAccess,
): boolean {
  if (access.sources && !access.sources.includes(source)) return false;
  if (query.sources && !query.sources.includes(source)) return false;
  if (access.allowAiGenerated === false && source === "ai-generated") return false;
  return true;
}

function denialReason(
  item: CharacterKnowledgeItem,
  query: CharacterKnowledgeQuery,
  access: CharacterKnowledgeAccess,
): CharacterKnowledgeDenied["reason"] | null {
  if (!sourceAllowed(item.source, query, access)) return "source";
  if ((item.visibility ?? "public") === "restricted" && !access.allowRestricted) {
    return "visibility";
  }
  return null;
}

function itemAllowedByLayer(
  item: CharacterKnowledgeItem,
  layers: readonly CharacterKnowledgeLayer[] | undefined,
): boolean {
  return !layers || layers.length === 0 || layers.includes(item.layer);
}

function sortScored(a: ScoredItem, b: ScoredItem): number {
  if (b.score !== a.score) return b.score - a.score;
  const updatedA = a.item.updatedAt || "";
  const updatedB = b.item.updatedAt || "";
  if (updatedA !== updatedB) return updatedB.localeCompare(updatedA);
  return a.item.id.localeCompare(b.item.id);
}

function toHit(
  scored: ScoredItem,
  characterId: string,
  knowledgeVersion: string,
  queryText: string,
): CharacterKnowledgeHit {
  return {
    id: `${characterId}:${scored.item.id}`,
    characterId,
    itemId: scored.item.id,
    layer: scored.item.layer,
    title: scored.item.title,
    snippet: makeSnippet(scored.item, queryText),
    score: round2(scored.score),
    source: scored.item.source,
    knowledgeVersion,
    updatedAt: scored.item.updatedAt || "",
    why: [...scored.why],
    matchedTokens: scored.matchedTokens,
  };
}

async function collectSemanticScores(
  retriever: CharacterSemanticRetriever | null,
  query: CharacterKnowledgeQuery,
  characterId: string,
  limit: number,
  warnings: string[],
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  if (!retriever) return scores;
  try {
    const hits = await retriever.search({
      characterId,
      query: query.query,
      limit,
      ...(query.layers ? { layers: query.layers } : {}),
      ...(query.sources ? { sources: query.sources } : {}),
    });
    for (const hit of hits) {
      if (!hit || typeof hit.itemId !== "string" || hit.itemId.trim() === "") continue;
      if (typeof hit.score !== "number" || !Number.isFinite(hit.score)) continue;
      const previous = scores.get(hit.itemId) || 0;
      scores.set(hit.itemId, Math.max(previous, hit.score));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`semantic-error:${message}`);
  }
  return scores;
}

/**
 * 统一检索入口：关键词 + 可选语义补充；按 character_id 限定，返回来源/版本/权限信息。
 *
 * 注意：即使 `status: "hit"`，也应检查 `items.length`；无资料时不会返回任何编造内容。
 */
export async function retrieveCharacterKnowledge(
  query: CharacterKnowledgeQuery,
  deps: CharacterKnowledgeRetrievalDeps = {},
): Promise<CharacterKnowledgeQueryResult> {
  const started = nowMs();
  const loadedCollection =
    deps.collection !== undefined ? deps.collection : loadCharacterKnowledgeCollection();
  const collection: CharacterKnowledgeCollectionRecord = loadedCollection ?? {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    updatedAt: "",
    records: [],
  };
  const characters =
    deps.characters !== undefined
      ? deps.characters ?? []
      : loadCharacterCollection()?.characters ?? [];

  const resolved = resolveCharacter(query, collection, characters);
  if (resolved.status === "not-found") {
    return missResult("character-not-found", started, {
      characterName: (query.characterName || "").trim() || null,
    });
  }
  if (resolved.status === "ambiguous") {
    return ambiguousResult(
      resolved.candidates,
      (query.characterName || "").trim(),
      started,
    );
  }

  const { characterId, characterName, record } = resolved.value;
  const warnings: string[] = [];
  const normalizedQueryId = (query.characterId || "").trim();
  if (normalizedQueryId) {
    const requestedName = normalizeName(query.characterName || "");
    if (requestedName && characterName && requestedName !== normalizeName(characterName)) {
      warnings.push("character-id-name-mismatch: 已按 characterId 检索");
    }
  }

  const queryText = (query.query || "").trim();
  if (!queryText) {
    return missResult("empty-query", started, { characterId, characterName, warnings });
  }
  const queryTokens = tokenizeKnowledge(queryText);
  if (queryTokens.length === 0) {
    return missResult("empty-query", started, { characterId, characterName, warnings });
  }
  if (!record || record.items.length === 0) {
    return missResult("no-knowledge", started, { characterId, characterName, warnings });
  }

  const access = query.access ?? {};
  const limit = Math.min(MAX_LIMIT, Math.max(1, query.limit ?? 5));
  const deniedById = new Map<string, CharacterKnowledgeDenied>();
  const scoredById = new Map<string, ScoredItem>();
  const itemById = new Map(record.items.map((item) => [item.id, item]));
  let keywordHits = 0;

  for (const item of record.items) {
    if (!itemAllowedByLayer(item, query.layers)) continue;
    const scored = scoreItem(item, queryTokens, queryText);
    if (!scored) continue;
    const denial = denialReason(item, query, access);
    if (denial) {
      deniedById.set(item.id, {
        itemId: item.id,
        title: item.title,
        source: item.source,
        reason: denial,
      });
      continue;
    }
    keywordHits += 1;
    scoredById.set(item.id, scored);
  }

  const semanticRetriever =
    deps.semanticRetriever !== undefined
      ? deps.semanticRetriever
      : getCharacterSemanticRetriever();
  const semanticScores = await collectSemanticScores(
    semanticRetriever,
    query,
    characterId,
    limit,
    warnings,
  );
  let semanticHits = 0;
  for (const [itemId, score] of semanticScores) {
    const item = itemById.get(itemId);
    if (!item) continue;
    if (!itemAllowedByLayer(item, query.layers)) continue;
    const denial = denialReason(item, query, access);
    if (denial) {
      if (!deniedById.has(itemId)) {
        deniedById.set(itemId, {
          itemId,
          title: item.title,
          source: item.source,
          reason: denial,
        });
      }
      continue;
    }
    semanticHits += 1;
    const existing = scoredById.get(itemId);
    if (existing) {
      existing.score = Math.max(existing.score, score);
      existing.why.add("semantic");
    } else {
      scoredById.set(itemId, {
        item,
        score,
        why: new Set<CharacterKnowledgeWhy>(["semantic"]),
        matchedTokens: 0,
      });
    }
  }

  const ranked = [...scoredById.values()].sort(sortScored);
  const items = ranked
    .slice(0, limit)
    .map((scored) => toHit(scored, characterId, record.knowledgeVersion, queryText));
  const denied = [...deniedById.values()];

  if (items.length === 0) {
    const reason: CharacterKnowledgeMissReason =
      denied.length > 0 ? "permission-denied" : "no-match";
    return {
      status: "miss",
      characterId,
      characterName,
      knowledgeVersion: record.knowledgeVersion,
      items: [],
      citations: [],
      denied,
      candidates: [],
      missReason: reason,
      warnings,
      stats: {
        totalItems: record.items.length,
        matched: denied.length,
        returned: 0,
        keywordHits,
        semanticHits,
        denied: denied.length,
        latencyMs: round2(nowMs() - started),
      },
    };
  }

  return {
    status: "hit",
    characterId,
    characterName,
    knowledgeVersion: record.knowledgeVersion,
    items,
    citations: items.map((item) => ({
      id: item.id,
      itemId: item.itemId,
      title: item.title,
      layer: item.layer,
      source: item.source,
      knowledgeVersion: item.knowledgeVersion,
    })),
    denied,
    candidates: [],
    missReason: null,
    warnings,
    stats: {
      totalItems: record.items.length,
      matched: scoredById.size + denied.length,
      returned: items.length,
      keywordHits,
      semanticHits,
      denied: denied.length,
      latencyMs: round2(nowMs() - started),
    },
  };
}

/**
 * 跨角色关系查询：读取 CharacterStore 的 relationships，并解析目标角色名。
 * 不存在的目标保留 id 并给 warning，不伪造名字。
 */
export interface CharacterRelationQueryResult {
  readonly characterId: string;
  readonly characterName: string;
  readonly relations: readonly {
    readonly targetCharacterId: string;
    readonly targetName: string | null;
    readonly type: string;
    readonly label: string | null;
    readonly description: string | null;
    readonly mutual: boolean;
  }[];
  readonly warnings: readonly string[];
}

export function queryCharacterRelationships(
  characterId: string,
  deps: Pick<CharacterKnowledgeRetrievalDeps, "characters"> = {},
): CharacterRelationQueryResult {
  const id = (characterId || "").trim();
  const characters =
    deps.characters !== undefined
      ? deps.characters ?? []
      : loadCharacterCollection()?.characters ?? [];
  const character = characters.find((item) => item.identity.characterId === id);
  if (!character) {
    return {
      characterId: id,
      characterName: "",
      relations: [],
      warnings: ["character-not-found"],
    };
  }
  const byId = new Map(characters.map((item) => [item.identity.characterId, item]));
  const warnings: string[] = [];
  const relations = (character.relationships.items || []).map((item) => {
    const target = byId.get(item.targetCharacterId);
    if (!target) warnings.push(`unknown-target:${item.targetCharacterId}`);
    return {
      targetCharacterId: item.targetCharacterId,
      targetName: target?.identity.name ?? null,
      type: item.type,
      label: item.label?.trim() || null,
      description: item.description?.trim() || null,
      mutual: item.mutual === true,
    };
  });
  return {
    characterId: character.identity.characterId,
    characterName: character.identity.name,
    relations,
    warnings,
  };
}

/** 便捷函数：只读单角色知识行（不触发检索）。 */
export function getCharacterKnowledge(characterId: string): CharacterKnowledgeRecord | null {
  return loadCharacterKnowledge(characterId);
}

/** 层标签（供 UI/工具展示，避免重复硬编码）。 */
export function characterKnowledgeLayerLabel(layer: CharacterKnowledgeLayer): string {
  return CHARACTER_KNOWLEDGE_LAYER_LABEL[layer];
}
