/**
 * Character Studio · 存储适配
 * ------------------------------------------------------------------
 * - 角色主体复用 Phase 1 `kimo_characters_v1`；
 * - 版本历史独立 `kimo_character_versions_v1`，不写官方知识；
 * - 所有写入失败统一抛 WRITE_FAILED。
 */

import {
  loadCharacterCollection,
  saveCharacterCollection,
} from "../store";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterCollectionRecord,
  type CharacterRecord,
} from "../types";
import {
  CharacterStudioError,
  type CharacterVersionAction,
  type CharacterVersionRecord,
  type CharacterVersionSummary,
} from "./types";

export const CHARACTER_STUDIO_VERSIONS_KEY = "kimo_character_versions_v1";
const MAX_VERSIONS = 30;

interface VersionStore {
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly records: Record<string, CharacterVersionRecord[]>;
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

export function loadStudioCollection(): CharacterCollectionRecord {
  return (
    loadCharacterCollection() ?? {
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters: [],
      updatedAt: "",
    }
  );
}

export function saveStudioCollection(collection: CharacterCollectionRecord): void {
  if (!saveCharacterCollection(collection)) {
    throw new CharacterStudioError("WRITE_FAILED", "角色集合写入失败。");
  }
}

function loadVersionStore(): VersionStore {
  const raw = safeGet(CHARACTER_STUDIO_VERSIONS_KEY);
  if (!raw) {
    return { schemaVersion: 1, updatedAt: "", records: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed["records"])) {
      return { schemaVersion: 1, updatedAt: "", records: {} };
    }
    const records: Record<string, CharacterVersionRecord[]> = {};
    for (const [key, value] of Object.entries(parsed["records"])) {
      if (!Array.isArray(value)) continue;
      const items = value.filter(
        (item): item is CharacterVersionRecord =>
          isRecord(item) &&
          typeof item["version"] === "number" &&
          typeof item["revision"] === "number" &&
          isRecord(item["snapshot"]),
      );
      if (items.length > 0) records[key] = items;
    }
    return {
      schemaVersion: 1,
      updatedAt: typeof parsed["updatedAt"] === "string" ? parsed["updatedAt"] : "",
      records,
    };
  } catch {
    return { schemaVersion: 1, updatedAt: "", records: {} };
  }
}

function saveVersionStore(store: VersionStore): void {
  if (!safeSet(CHARACTER_STUDIO_VERSIONS_KEY, JSON.stringify(store))) {
    throw new CharacterStudioError("WRITE_FAILED", "角色版本历史写入失败。");
  }
}

export function listVersionRecords(characterId: string): CharacterVersionRecord[] {
  return [...(loadVersionStore().records[characterId] ?? [])];
}

export function listVersionSummaries(
  characterId: string,
): CharacterVersionSummary[] {
  return listVersionRecords(characterId).map((record) => ({
    version: record.version,
    characterVersion: record.characterVersion,
    personaVersion: record.personaVersion,
    revision: record.revision,
    action: record.action,
    changedAt: record.changedAt,
    changedBy: record.changedBy,
    changedFields: record.changedFields,
    ...(record.note ? { note: record.note } : {}),
  }));
}

export function appendVersion(
  character: CharacterRecord,
  input: {
    readonly action: CharacterVersionAction;
    readonly changedBy: string;
    readonly changedAt: string;
    readonly changedFields?: readonly string[];
    readonly note?: string;
  },
): CharacterVersionRecord {
  const store = loadVersionStore();
  const history = store.records[character.identity.characterId] ?? [];
  const record: CharacterVersionRecord = {
    version: history.length + 1,
    characterVersion: character.identity.version,
    personaVersion:
      character.metadata.personaVersion || character.identity.version,
    revision: character.metadata.revision,
    action: input.action,
    changedAt: input.changedAt,
    changedBy: input.changedBy,
    changedFields: input.changedFields ?? [],
    ...(input.note ? { note: input.note } : {}),
    snapshot: character,
  };
  const next = [...history, record].slice(-MAX_VERSIONS);
  saveVersionStore({
    schemaVersion: 1,
    updatedAt: input.changedAt,
    records: { ...store.records, [character.identity.characterId]: next },
  });
  return record;
}

export function removeVersionRecords(characterId: string): void {
  const store = loadVersionStore();
  if (!(characterId in store.records)) return;
  const records = { ...store.records };
  delete records[characterId];
  saveVersionStore({ schemaVersion: 1, updatedAt: new Date().toISOString(), records });
}

export function findCharacterById(
  collection: CharacterCollectionRecord,
  characterId: string,
): CharacterRecord | null {
  return (
    collection.characters.find(
      (character) => character.identity.characterId === characterId,
    ) ?? null
  );
}

export function replaceCharacter(
  collection: CharacterCollectionRecord,
  next: CharacterRecord,
  updatedAt: string,
): CharacterCollectionRecord {
  const characters = collection.characters.map((character) =>
    character.identity.characterId === next.identity.characterId ? next : character,
  );
  return { schemaVersion: CHARACTER_SCHEMA_VERSION, characters, updatedAt };
}

export function addCharacter(
  collection: CharacterCollectionRecord,
  next: CharacterRecord,
  updatedAt: string,
): CharacterCollectionRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters: [...collection.characters, next],
    updatedAt,
  };
}

export function removeCharacter(
  collection: CharacterCollectionRecord,
  characterId: string,
  updatedAt: string,
): CharacterCollectionRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters: collection.characters.filter(
      (character) => character.identity.characterId !== characterId,
    ),
    updatedAt,
  };
}
