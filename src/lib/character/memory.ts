/**
 * Character Relationship Memory（Phase 3 最小实现）
 * ------------------------------------------------------------------
 * `update_character_memory` 只写这里，不写 `character_knowledge`：
 * - 关系记忆属于「当前用户与角色的互动」，不是官方设定，不能污染知识来源；
 * - 独立 key，可单独导出/清除；后续可接会话关系状态与 Persona SESSION 层。
 */

export const CHARACTER_MEMORY_SCHEMA_VERSION = 1;
export const CHARACTER_MEMORY_KEY = "kimo_character_memory_v1";

export type CharacterMemorySource = "user" | "agent";

export interface CharacterMemoryEntry {
  readonly id: string;
  readonly characterId: string;
  readonly sessionId: string;
  readonly content: string;
  readonly source: CharacterMemorySource;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface MemoryCollection {
  readonly schemaVersion: typeof CHARACTER_MEMORY_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly entries: readonly CharacterMemoryEntry[];
}

export interface SaveCharacterMemoryInput {
  readonly characterId: string;
  readonly content: string;
  readonly sessionId?: string;
  readonly source?: CharacterMemorySource;
  /** 指定则更新已有记忆；不存在时返回 null（由工具层映射 NOT_FOUND） */
  readonly memoryId?: string;
  /** 注入时钟（毫秒） */
  readonly now?: number;
}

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

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeEntry(value: unknown): CharacterMemoryEntry | null {
  if (!isRecord(value)) return null;
  const id = asString(value["id"]).trim();
  const characterId = asString(value["characterId"]).trim();
  const content = asString(value["content"]).trim();
  if (!id || !characterId || !content) return null;
  const source = value["source"] === "agent" ? "agent" : "user";
  return {
    id,
    characterId,
    sessionId: asString(value["sessionId"]).trim(),
    content,
    source,
    createdAt: asString(value["createdAt"]),
    updatedAt: asString(value["updatedAt"]),
  };
}

function loadCollection(): MemoryCollection | null {
  const raw = safeGet(CHARACTER_MEMORY_KEY);
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["schemaVersion"] !== CHARACTER_MEMORY_SCHEMA_VERSION) {
    return null;
  }
  if (!Array.isArray(parsed["entries"])) return null;
  const entries: CharacterMemoryEntry[] = [];
  for (const item of parsed["entries"]) {
    const entry = normalizeEntry(item);
    if (entry) entries.push(entry);
  }
  return {
    schemaVersion: CHARACTER_MEMORY_SCHEMA_VERSION,
    updatedAt: asString(parsed["updatedAt"]),
    entries,
  };
}

function saveCollection(entries: readonly CharacterMemoryEntry[]): boolean {
  return safeSet(
    CHARACTER_MEMORY_KEY,
    JSON.stringify({
      schemaVersion: CHARACTER_MEMORY_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      entries,
    }),
  );
}

function normalizeContent(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

let seq = 0;

export function listCharacterMemories(characterId: string): readonly CharacterMemoryEntry[] {
  const id = (characterId || "").trim();
  if (!id) return [];
  const entries = loadCollection()?.entries ?? [];
  return entries
    .filter((entry) => entry.characterId === id)
    .slice()
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
}

export function getCharacterMemory(
  characterId: string,
  memoryId: string,
): CharacterMemoryEntry | null {
  const id = (characterId || "").trim();
  const memory = (memoryId || "").trim();
  if (!id || !memory) return null;
  return (
    (loadCollection()?.entries ?? []).find(
      (entry) => entry.characterId === id && entry.id === memory,
    ) ?? null
  );
}

/**
 * 新增/更新关系记忆。
 * - 没有 memoryId：同角色同内容（忽略空白）视为更新，避免重复堆叠；
 * - 有 memoryId：必须已存在，否则返回 null；
 * - 存储失败返回 null。
 */
export function saveCharacterMemory(
  input: SaveCharacterMemoryInput,
): CharacterMemoryEntry | null {
  const characterId = (input.characterId || "").trim();
  const content = normalizeContent(input.content || "");
  if (!characterId || !content) return null;
  const memoryId = (input.memoryId || "").trim();
  const now = input.now ?? Date.now();
  const iso = new Date(now).toISOString();
  const collection = loadCollection() ?? {
    schemaVersion: CHARACTER_MEMORY_SCHEMA_VERSION,
    updatedAt: "",
    entries: [],
  };
  const entries = [...collection.entries];

  if (memoryId) {
    const index = entries.findIndex(
      (entry) => entry.characterId === characterId && entry.id === memoryId,
    );
    if (index < 0) return null;
    const previous = entries[index];
    const updated: CharacterMemoryEntry = {
      ...previous,
      content,
      sessionId: (input.sessionId || previous.sessionId).trim(),
      source: input.source ?? previous.source,
      updatedAt: iso,
    };
    entries[index] = updated;
    return saveCollection(entries) ? updated : null;
  }

  const existingIndex = entries.findIndex(
    (entry) =>
      entry.characterId === characterId && normalizeContent(entry.content) === content,
  );
  if (existingIndex >= 0) {
    const previous = entries[existingIndex];
    const updated: CharacterMemoryEntry = {
      ...previous,
      sessionId: (input.sessionId || previous.sessionId).trim(),
      source: input.source ?? previous.source,
      updatedAt: iso,
    };
    entries[existingIndex] = updated;
    return saveCollection(entries) ? updated : null;
  }

  seq += 1;
  const entry: CharacterMemoryEntry = {
    id: `char-mem-${now}-${seq}`,
    characterId,
    sessionId: (input.sessionId || "").trim(),
    content,
    source: input.source ?? "user",
    createdAt: iso,
    updatedAt: iso,
  };
  entries.push(entry);
  return saveCollection(entries) ? entry : null;
}

export function deleteCharacterMemory(characterId: string, memoryId: string): boolean {
  const id = (characterId || "").trim();
  const memory = (memoryId || "").trim();
  if (!id || !memory) return false;
  const collection = loadCollection();
  if (!collection) return false;
  const entries = collection.entries.filter(
    (entry) => !(entry.characterId === id && entry.id === memory),
  );
  if (entries.length === collection.entries.length) return false;
  return saveCollection(entries);
}
