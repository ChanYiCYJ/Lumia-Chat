/**
 * Character Knowledge Engine · 宿主存储
 * ------------------------------------------------------------------
 * 逻辑表 `character_knowledge` 在纯前端宿主落为：
 * `kimo_character_knowledge_v1` = { schemaVersion, updatedAt, records[] }
 *
 * 约束：
 * - 读写全部容错：损坏 JSON / 版本不符 / 隐私模式 → null / false，不抛异常；
 * - 一个 characterId 只保留一行；同 id 条目后写覆盖先写；
 * - 每次 save 自动递增 knowledgeVersion（也可显式传入）；
 * - 本模块不依赖 CharacterStore，避免角色数据与知识数据互相锁死。
 */

import {
  CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
  type CharacterKnowledgeCollectionRecord,
  type CharacterKnowledgeItem,
  type CharacterKnowledgeLayer,
  type CharacterKnowledgeRecord,
  type CharacterKnowledgeSource,
  type CharacterKnowledgeVisibility,
} from "./types";

/** 逻辑表名；后端接入时对应同名表。 */
export const CHARACTER_KNOWLEDGE_TABLE = "character_knowledge";
/** 逻辑表 `character_knowledge` 的宿主 storage key。 */
export const CHARACTER_KNOWLEDGE_KEY = "kimo_character_knowledge_v1";

export interface SaveCharacterKnowledgeInput {
  readonly characterId: string;
  readonly characterName?: string;
  readonly personaVersion: string;
  readonly items: readonly CharacterKnowledgeItem[];
  /** 不传则自动递增；首次写入默认 1.0.0 */
  readonly knowledgeVersion?: string;
  /** 注入时钟（毫秒），便于测试 */
  readonly now?: number;
}

const LAYERS: readonly CharacterKnowledgeLayer[] = ["profile", "lore", "world"];
const SOURCES: readonly CharacterKnowledgeSource[] = ["official", "user", "ai-generated"];
const VISIBILITIES: readonly CharacterKnowledgeVisibility[] = ["public", "restricted"];

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: string | null): unknown {
  if (raw === null || raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function normalizeItem(value: unknown): CharacterKnowledgeItem | null {
  if (!isRecord(value)) return null;
  const id = asString(value["id"]).trim();
  const title = asString(value["title"]).trim();
  const content = asString(value["content"]);
  const layer = value["layer"];
  const source = value["source"];
  if (!id || !title || content.trim() === "") return null;
  if (!LAYERS.includes(layer as CharacterKnowledgeLayer)) return null;
  if (!SOURCES.includes(source as CharacterKnowledgeSource)) return null;
  const visibility = VISIBILITIES.includes(value["visibility"] as CharacterKnowledgeVisibility)
    ? (value["visibility"] as CharacterKnowledgeVisibility)
    : "public";
  const keywords = asStringArray(value["keywords"]);
  const tags = asStringArray(value["tags"]);
  const version = asString(value["version"]).trim();
  const updatedAt = asString(value["updatedAt"]).trim();
  return {
    id,
    layer: layer as CharacterKnowledgeLayer,
    title,
    content,
    source: source as CharacterKnowledgeSource,
    visibility,
    ...(keywords.length === 0 ? {} : { keywords }),
    ...(tags.length === 0 ? {} : { tags }),
    ...(version === "" ? {} : { version }),
    ...(updatedAt === "" ? {} : { updatedAt }),
  };
}

/** 同 id 条目后写覆盖先写，保持首次出现的位置。 */
function normalizeItems(items: readonly unknown[]): CharacterKnowledgeItem[] {
  const byId = new Map<string, CharacterKnowledgeItem>();
  for (const item of items) {
    const normalized = normalizeItem(item);
    if (normalized) byId.set(normalized.id, normalized);
  }
  return [...byId.values()];
}

function normalizeRecord(value: unknown): CharacterKnowledgeRecord | null {
  if (!isRecord(value)) return null;
  if (value["schemaVersion"] !== CHARACTER_KNOWLEDGE_SCHEMA_VERSION) return null;
  const characterId = asString(value["characterId"]).trim();
  const personaVersion = asString(value["personaVersion"]).trim();
  const knowledgeVersion = asString(value["knowledgeVersion"]).trim();
  if (!characterId || !personaVersion || !knowledgeVersion) return null;
  if (!Array.isArray(value["items"])) return null;
  const characterName = asString(value["characterName"]).trim();
  return {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    characterId,
    personaVersion,
    knowledgeVersion,
    updatedAt: asString(value["updatedAt"]),
    items: normalizeItems(value["items"]),
    ...(characterName === "" ? {} : { characterName }),
  };
}

/** 读取 `character_knowledge` 全表；损坏/版本不符返回 null。 */
export function loadCharacterKnowledgeCollection(): CharacterKnowledgeCollectionRecord | null {
  const raw = parseJson(safeGet(CHARACTER_KNOWLEDGE_KEY));
  if (!isRecord(raw)) return null;
  if (raw["schemaVersion"] !== CHARACTER_KNOWLEDGE_SCHEMA_VERSION) return null;
  if (!Array.isArray(raw["records"])) return null;

  const byId = new Map<string, CharacterKnowledgeRecord>();
  for (const item of raw["records"]) {
    const record = normalizeRecord(item);
    if (record) byId.set(record.characterId, record);
  }
  return {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    updatedAt: asString(raw["updatedAt"]),
    records: [...byId.values()],
  };
}

/** 读取单个角色的知识行；没有或损坏返回 null。 */
export function loadCharacterKnowledge(characterId: string): CharacterKnowledgeRecord | null {
  const id = (characterId || "").trim();
  if (!id) return null;
  const collection = loadCharacterKnowledgeCollection();
  return collection?.records.find((record) => record.characterId === id) ?? null;
}

export function saveCharacterKnowledgeCollection(
  collection: CharacterKnowledgeCollectionRecord,
): boolean {
  return safeSet(CHARACTER_KNOWLEDGE_KEY, JSON.stringify(collection));
}

/**
 * 知识版本递增：`1.0.0` → `1.0.1`；非法/缺失 → `1.0.0`。
 * 只做最小可解释的语义化版本，不引入依赖。
 */
export function nextKnowledgeVersion(current: string | null | undefined): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec((current || "").trim());
  if (!match) return "1.0.0";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return "1.0.0";
  }
  return `${major}.${minor}.${patch + 1}`;
}

/**
 * 写入一个角色的知识行：
 * - 新增：knowledgeVersion 默认 `1.0.0`；
 * - 更新：knowledgeVersion 默认在当前版本上 +1；
 * - characterId 非法 / 存储不可用 → null。
 */
export function saveCharacterKnowledge(
  input: SaveCharacterKnowledgeInput,
): CharacterKnowledgeRecord | null {
  const characterId = (input.characterId || "").trim();
  if (!characterId) return null;

  const collection = loadCharacterKnowledgeCollection() ?? {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    updatedAt: "",
    records: [],
  };
  const previous = collection.records.find((record) => record.characterId === characterId);
  const explicitVersion = (input.knowledgeVersion || "").trim();
  const knowledgeVersion =
    explicitVersion !== ""
      ? explicitVersion
      : previous
        ? nextKnowledgeVersion(previous.knowledgeVersion)
        : "1.0.0";

  const now = input.now ?? Date.now();
  const record: CharacterKnowledgeRecord = {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    characterId,
    personaVersion: (input.personaVersion || "").trim() || previous?.personaVersion || "1.0.0",
    knowledgeVersion,
    updatedAt: new Date(now).toISOString(),
    items: normalizeItems(input.items),
    ...(input.characterName?.trim() ? { characterName: input.characterName.trim() } : {}),
  };

  const records = collection.records.filter((item) => item.characterId !== characterId);
  records.push(record);
  const saved = saveCharacterKnowledgeCollection({
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    updatedAt: record.updatedAt,
    records,
  });
  return saved ? record : null;
}

/** 删除一个角色的知识行；返回是否确实删除了内容。 */
export function deleteCharacterKnowledge(characterId: string): boolean {
  const id = (characterId || "").trim();
  if (!id) return false;
  const collection = loadCharacterKnowledgeCollection();
  if (!collection) return false;
  const records = collection.records.filter((record) => record.characterId !== id);
  if (records.length === collection.records.length) return false;
  return saveCharacterKnowledgeCollection({
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    records,
  });
}
