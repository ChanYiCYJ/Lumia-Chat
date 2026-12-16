/**
 * Persona Engine · 用户覆盖存储
 * ------------------------------------------------------------------
 * 独立 key `kimo_character_persona_overrides_v1`，与角色/知识数据解耦：
 * - 覆盖按 characterId 一行；
 * - 保留 personaVersion，版本不匹配时由解析层忽略，不静默套用到新人格；
 * - 读写容错，损坏数据不阻塞聊天。
 */

import type { CharacterPersonaOverride, CharacterPersonaOverrideFields } from "./types";

export const PERSONA_OVERRIDES_KEY = "kimo_character_persona_overrides_v1";
export const PERSONA_OVERRIDE_SCHEMA_VERSION = 1;

interface PersonaOverrideCollection {
  readonly schemaVersion: typeof PERSONA_OVERRIDE_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly overrides: readonly CharacterPersonaOverride[];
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

function normalizeFields(value: unknown): CharacterPersonaOverrideFields {
  if (!isRecord(value)) return {};
  const rules = Array.isArray(value["behaviorRules"])
    ? value["behaviorRules"].filter((item): item is string => typeof item === "string")
    : [];
  const fields: CharacterPersonaOverrideFields = {
    ...(asString(value["personality"]).trim()
      ? { personality: asString(value["personality"]).trim() }
      : {}),
    ...(asString(value["tone"]).trim() ? { tone: asString(value["tone"]).trim() } : {}),
    ...(asString(value["languageStyle"]).trim()
      ? { languageStyle: asString(value["languageStyle"]).trim() }
      : {}),
    ...(rules.length > 0 ? { behaviorRules: rules } : {}),
    ...(asString(value["knowledgeBoundary"]).trim()
      ? { knowledgeBoundary: asString(value["knowledgeBoundary"]).trim() }
      : {}),
    ...(asString(value["firstPerson"]).trim()
      ? { firstPerson: asString(value["firstPerson"]).trim() }
      : {}),
  };
  return fields;
}

function normalizeOverride(value: unknown): CharacterPersonaOverride | null {
  if (!isRecord(value)) return null;
  const characterId = asString(value["characterId"]).trim();
  const personaVersion = asString(value["personaVersion"]).trim();
  if (!characterId || !personaVersion) return null;
  const fields = normalizeFields(value["fields"]);
  if (Object.keys(fields).length === 0) return null;
  const updatedAt = asString(value["updatedAt"]).trim();
  return {
    characterId,
    personaVersion,
    fields,
    ...(updatedAt === "" ? {} : { updatedAt }),
  };
}

function loadCollection(): PersonaOverrideCollection | null {
  const raw = safeGet(PERSONA_OVERRIDES_KEY);
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed["schemaVersion"] !== PERSONA_OVERRIDE_SCHEMA_VERSION) return null;
  if (!Array.isArray(parsed["overrides"])) return null;
  const byId = new Map<string, CharacterPersonaOverride>();
  for (const item of parsed["overrides"]) {
    const override = normalizeOverride(item);
    if (override) byId.set(override.characterId, override);
  }
  return {
    schemaVersion: PERSONA_OVERRIDE_SCHEMA_VERSION,
    updatedAt: asString(parsed["updatedAt"]),
    overrides: [...byId.values()],
  };
}

/** 读取单个角色的用户覆盖；没有/损坏返回 null。 */
export function loadPersonaOverride(characterId: string): CharacterPersonaOverride | null {
  const id = (characterId || "").trim();
  if (!id) return null;
  return loadCollection()?.overrides.find((item) => item.characterId === id) ?? null;
}

/** 保存用户覆盖；返回是否写入成功。 */
export function savePersonaOverride(
  override: CharacterPersonaOverride,
  now: number = Date.now(),
): boolean {
  const normalized = normalizeOverride({
    ...override,
    updatedAt: override.updatedAt || new Date(now).toISOString(),
  });
  if (!normalized) return false;
  const collection = loadCollection() ?? {
    schemaVersion: PERSONA_OVERRIDE_SCHEMA_VERSION,
    updatedAt: "",
    overrides: [],
  };
  const overrides = collection.overrides.filter(
    (item) => item.characterId !== normalized.characterId,
  );
  overrides.push(normalized);
  return safeSet(
    PERSONA_OVERRIDES_KEY,
    JSON.stringify({
      schemaVersion: PERSONA_OVERRIDE_SCHEMA_VERSION,
      updatedAt: normalized.updatedAt,
      overrides,
    }),
  );
}

/** 删除用户覆盖；返回是否确实删除了内容。 */
export function clearPersonaOverride(characterId: string): boolean {
  const id = (characterId || "").trim();
  if (!id) return false;
  const collection = loadCollection();
  if (!collection) return false;
  const overrides = collection.overrides.filter((item) => item.characterId !== id);
  if (overrides.length === collection.overrides.length) return false;
  return safeSet(
    PERSONA_OVERRIDES_KEY,
    JSON.stringify({
      schemaVersion: PERSONA_OVERRIDE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      overrides,
    }),
  );
}
