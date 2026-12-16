/**
 * 角色引擎宿主存储（lumia-chat · localStorage）。
 * ------------------------------------------------------------------
 * 职责边界：
 * - 只做「读写 + 迁移编排 + 回滚」，不含 UI，也不接管 Live2D 渲染；
 * - 新数据写在独立 key（`kimo_characters_v1` 等），**不修改、不删除任何旧 key**，
 *   因此回滚只需删除新 key，旧版功能立即恢复原状；
 * - 读路径全部容错：JSON 损坏、配额满、隐私模式一律降级为 null / false，不抛异常；
 * - 迁移幂等：有迁移记录即跳过，`force` 才重跑（重跑不会影响旧数据）。
 */

import {
  LIVE2D_CHARACTERS,
  LIVE2D_CUSTOM_KEY,
  LIVE2D_MODEL_KEY,
} from "../live2d";
import { L2D_LORE_PREFIX, L2D_LORE_TO_KB_KEY, L2D_PERSONA_MODE_KEY } from "../live2dLore";
import {
  hasLegacyCharacterData,
  isLegacyCustomModel,
  isLegacyLive2dLore,
  migrateLegacyCharacters,
  type LegacyCharacterSnapshot,
  type LegacyCustomModel,
  type LegacyLoreRecord,
} from "./migrate";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterCollectionRecord,
  type CharacterMigrationRecord,
  type CharacterModelRef,
  type CharacterRecord,
  type CharacterStateRecord,
} from "./types";

/** 新角色集合（schema v1）。 */
export const CHARACTERS_KEY = "kimo_characters_v1";
/** 当前角色/模型选择与全局偏好。 */
export const CHARACTER_STATE_KEY = "kimo_character_state_v1";
/** 迁移记录（幂等标记）。 */
export const CHARACTER_MIGRATION_KEY = "kimo_character_migration_v1";
/** 迁移前的旧数据快照，供人工核对与回滚兜底。 */
export const CHARACTER_MIGRATION_BACKUP_KEY = "kimo_character_migration_backup_v1";

/** 迁移结果。 */
export type CharacterMigrationOutcome =
  | {
      readonly status: "migrated";
      readonly collection: CharacterCollectionRecord;
      readonly state: CharacterStateRecord;
      readonly record: CharacterMigrationRecord;
    }
  | { readonly status: "skipped"; readonly reason: "already-migrated" | "store-exists" }
  | { readonly status: "no-source" }
  | { readonly status: "write-failed" };

export interface CharacterMigrationOptions {
  /** 忽略迁移记录并重跑（旧数据不受影响）。 */
  readonly force?: boolean;
  /** 注入时钟（毫秒），便于测试。 */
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

function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* 忽略 */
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

/** 读取旧 Live2D 数据快照；不修改任何旧 key。 */
export function readLegacySnapshot(): LegacyCharacterSnapshot {
  const legacyKeys: string[] = [];
  const lore: LegacyLoreRecord[] = [];

  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(L2D_LORE_PREFIX)) continue;
      // 偏好 key 也以 lore 前缀开头（kimo_live2d_lore_to_kb），不能当作档案枚举。
      if (key === L2D_LORE_TO_KB_KEY) continue;
      legacyKeys.push(key);
      const parsed = parseJson(safeGet(key));
      if (!isLegacyLive2dLore(parsed)) continue;
      lore.push({ ...parsed, storageKey: key });
    }
  } catch {
    /* 枚举失败：退化为空档案 */
  }

  const customModels: LegacyCustomModel[] = [];
  const customRaw = safeGet(LIVE2D_CUSTOM_KEY);
  if (customRaw !== null) {
    legacyKeys.push(LIVE2D_CUSTOM_KEY);
    const parsed = parseJson(customRaw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (isLegacyCustomModel(item)) customModels.push(item);
      }
    }
  }

  const selectedModel = safeGet(LIVE2D_MODEL_KEY) ?? "";
  if (selectedModel !== "") legacyKeys.push(LIVE2D_MODEL_KEY);

  const personaRaw = safeGet(L2D_PERSONA_MODE_KEY);
  if (personaRaw !== null) legacyKeys.push(L2D_PERSONA_MODE_KEY);

  const loreToKbRaw = safeGet(L2D_LORE_TO_KB_KEY);
  if (loreToKbRaw !== null) legacyKeys.push(L2D_LORE_TO_KB_KEY);

  return {
    lore,
    customModels,
    selectedModel,
    personaMode: personaRaw === "prompt" ? "prompt" : "role",
    loreToKb: loreToKbRaw === "1",
    legacyKeys,
  };
}

function isCharacterRecord(value: unknown): value is CharacterRecord {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== CHARACTER_SCHEMA_VERSION) return false;
  const identity = value["identity"];
  if (!isRecord(identity)) return false;
  if (typeof identity["characterId"] !== "string" || identity["characterId"].trim() === "") {
    return false;
  }
  const appearance = value["appearance"];
  if (!isRecord(appearance) || !Array.isArray(appearance["models"])) return false;
  return isRecord(value["persona"]) && isRecord(value["metadata"]);
}

/** 读取角色集合；损坏/版本不符/空数据一律返回 null。 */
export function loadCharacterCollection(): CharacterCollectionRecord | null {
  const raw = parseJson(safeGet(CHARACTERS_KEY));
  if (!isRecord(raw)) return null;
  if (raw["schemaVersion"] !== CHARACTER_SCHEMA_VERSION) return null;
  const list = raw["characters"];
  if (!Array.isArray(list)) return null;

  const seen = new Set<string>();
  const characters: CharacterRecord[] = [];
  for (const item of list) {
    if (!isCharacterRecord(item)) continue;
    const id = item.identity.characterId;
    if (seen.has(id)) continue;
    seen.add(id);
    characters.push(item);
  }
  const updatedAt = typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : "";
  return { schemaVersion: CHARACTER_SCHEMA_VERSION, characters, updatedAt };
}

/** 写入角色集合。 */
export function saveCharacterCollection(collection: CharacterCollectionRecord): boolean {
  return safeSet(CHARACTERS_KEY, JSON.stringify(collection));
}

/** 读取当前角色状态；缺失或损坏返回 null。 */
export function loadCharacterState(): CharacterStateRecord | null {
  const raw = parseJson(safeGet(CHARACTER_STATE_KEY));
  if (!isRecord(raw)) return null;
  if (raw["schemaVersion"] !== CHARACTER_SCHEMA_VERSION) return null;
  const mode = raw["mode"];
  const personaMode = raw["personaMode"];
  if (mode !== "manual" && mode !== "auto") return null;
  if (personaMode !== "prompt" && personaMode !== "role") return null;
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    activeCharacterId: typeof raw["activeCharacterId"] === "string" ? raw["activeCharacterId"] : "",
    activeModelId: typeof raw["activeModelId"] === "string" ? raw["activeModelId"] : "",
    mode,
    personaMode,
    loreToKb: raw["loreToKb"] === true,
    updatedAt: typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : "",
  };
}

/** 写入当前角色状态。 */
export function saveCharacterState(state: CharacterStateRecord): boolean {
  return safeSet(CHARACTER_STATE_KEY, JSON.stringify(state));
}

/** 读取迁移记录；没有或损坏返回 null。 */
export function loadMigrationRecord(): CharacterMigrationRecord | null {
  const raw = parseJson(safeGet(CHARACTER_MIGRATION_KEY));
  if (!isRecord(raw)) return null;
  if (raw["schemaVersion"] !== CHARACTER_SCHEMA_VERSION) return null;
  if (raw["source"] !== "legacy-live2d") return null;
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    migratedAt: typeof raw["migratedAt"] === "string" ? raw["migratedAt"] : "",
    source: "legacy-live2d",
    characterCount:
      typeof raw["characterCount"] === "number" && Number.isFinite(raw["characterCount"])
        ? raw["characterCount"]
        : 0,
    modelCount:
      typeof raw["modelCount"] === "number" && Number.isFinite(raw["modelCount"])
        ? raw["modelCount"]
        : 0,
    legacyKeys: Array.isArray(raw["legacyKeys"])
      ? raw["legacyKeys"].filter((item): item is string => typeof item === "string")
      : [],
  };
}

/** 保存旧数据快照（仅用于核对/兜底；写失败不阻塞迁移）。 */
function saveLegacyBackup(snapshot: LegacyCharacterSnapshot): void {
  const lore: Record<string, string> = {};
  for (const item of snapshot.lore) {
    const raw = safeGet(item.storageKey);
    if (raw !== null) lore[item.storageKey] = raw;
  }
  const backup = {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    capturedAt: new Date().toISOString(),
    lore,
    customModels: safeGet(LIVE2D_CUSTOM_KEY),
    selectedModel: safeGet(LIVE2D_MODEL_KEY),
    personaMode: safeGet(L2D_PERSONA_MODE_KEY),
    loreToKb: safeGet(L2D_LORE_TO_KB_KEY),
  };
  safeSet(CHARACTER_MIGRATION_BACKUP_KEY, JSON.stringify(backup));
}

function runMigration(
  snapshot: LegacyCharacterSnapshot,
  options: CharacterMigrationOptions,
): CharacterMigrationOutcome {
  const now = options.now ?? Date.now();
  const output = migrateLegacyCharacters(snapshot, LIVE2D_CHARACTERS, now);
  if (!saveCharacterCollection(output.collection)) return { status: "write-failed" };
  if (!saveCharacterState(output.state)) return { status: "write-failed" };

  const record: CharacterMigrationRecord = {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    migratedAt: new Date(now).toISOString(),
    source: "legacy-live2d",
    characterCount: output.collection.characters.length,
    modelCount: output.collection.characters.reduce(
      (total, character) => total + character.appearance.models.length,
      0,
    ),
    legacyKeys: output.legacyKeys,
  };
  if (!safeSet(CHARACTER_MIGRATION_KEY, JSON.stringify(record))) {
    return { status: "write-failed" };
  }
  saveLegacyBackup(snapshot);
  return { status: "migrated", collection: output.collection, state: output.state, record };
}

/**
 * 执行旧数据迁移。
 *
 * 幂等：已有迁移记录 → `skipped(already-migrated)`；已有角色集合但无记录 → `skipped(store-exists)`。
 */
export function migrateCharacterStore(
  options: CharacterMigrationOptions = {},
): CharacterMigrationOutcome {
  const snapshot = readLegacySnapshot();
  return migrateWithSnapshot(snapshot, options);
}

function migrateWithSnapshot(
  snapshot: LegacyCharacterSnapshot,
  options: CharacterMigrationOptions,
): CharacterMigrationOutcome {
  if (!options.force) {
    if (loadMigrationRecord()) return { status: "skipped", reason: "already-migrated" };
    if (loadCharacterCollection()) return { status: "skipped", reason: "store-exists" };
  }
  if (!hasLegacyCharacterData(snapshot)) return { status: "no-source" };
  return runMigration(snapshot, options);
}

/**
 * 应用启动时的幂等入口：只有「存在旧数据且尚未迁移」才写入新 key。
 * 新用户/从未用过 Live2D 的用户不会产生任何写入。任何异常都不影响启动。
 */
export function ensureCharacterStore(options: CharacterMigrationOptions = {}): CharacterMigrationOutcome | null {
  try {
    if (!options.force) {
      if (loadMigrationRecord()) return null;
      if (loadCharacterCollection()) return null;
    }
    const snapshot = readLegacySnapshot();
    if (!hasLegacyCharacterData(snapshot)) return null;
    return migrateWithSnapshot(snapshot, options);
  } catch {
    return null;
  }
}

function modelSourceKey(model: CharacterModelRef): string {
  const source = model.source;
  if (source.type === "bestdori") return `bestdori:${source.modelName}`;
  if (source.type === "url") return `url:${source.url}`;
  return `local:${source.path}`;
}

/** 保留已有角色资料，仅把新出现的模型补进 appearance.models。 */
function mergeCharacterModels(
  existing: CharacterRecord,
  candidate: CharacterRecord,
): CharacterRecord {
  const known = new Set(existing.appearance.models.map(modelSourceKey));
  const additions = candidate.appearance.models.filter(
    (model) => !known.has(modelSourceKey(model)),
  );
  if (additions.length === 0) return existing;
  return {
    ...existing,
    appearance: {
      ...existing.appearance,
      models: [...existing.appearance.models, ...additions],
      defaultModelId:
        existing.appearance.defaultModelId || candidate.appearance.defaultModelId,
    },
    metadata: {
      ...existing.metadata,
      revision: existing.metadata.revision + 1,
    },
  };
}

/**
 * Character Gallery / Profile 的懒初始化：把官方名册与自定义模型补进 CharacterStore。
 *
 * 为什么需要：Phase 4 `switch_character` 只接受已在 CharacterStore 中的 characterId；
 * 全新用户启动时没有旧 Live2D 数据，`ensureCharacterStore` 不会写库，详情页会无法切换。
 * 这里复用同一份迁移逻辑生成真实记录（不编造资料），只在打开角色页时写入一次；
 * 已存在的记录（含 Studio 修改、旧档案迁移结果）保持原样，只补缺失模型。
 */
export function ensureCharacterGalleryStore(
  options: CharacterMigrationOptions = {},
): CharacterCollectionRecord | null {
  try {
    const now = options.now ?? Date.now();
    const snapshot = readLegacySnapshot();
    const seed = migrateLegacyCharacters(snapshot, LIVE2D_CHARACTERS, now);
    const existing = loadCharacterCollection();

    const byId = new Map<string, CharacterRecord>();
    for (const character of existing?.characters ?? []) {
      byId.set(character.identity.characterId, character);
    }

    let changed = existing === null;
    for (const candidate of seed.collection.characters) {
      const current = byId.get(candidate.identity.characterId);
      if (!current) {
        byId.set(candidate.identity.characterId, candidate);
        changed = true;
        continue;
      }
      const merged = mergeCharacterModels(current, candidate);
      if (merged !== current) {
        byId.set(candidate.identity.characterId, merged);
        changed = true;
      }
    }

    if (!changed && existing) return existing;

    const collection: CharacterCollectionRecord = {
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters: [...byId.values()],
      updatedAt: new Date(now).toISOString(),
    };
    return saveCharacterCollection(collection) ? collection : existing;
  } catch {
    return loadCharacterCollection();
  }
}

/**
 * 回滚：删除新 key，旧 key 原样保留，旧版页面立即回到迁移前行为。
 * 返回是否至少删除了一个 key。
 */
export function rollbackCharacterMigration(): boolean {  const existed =
    safeGet(CHARACTERS_KEY) !== null ||
    safeGet(CHARACTER_STATE_KEY) !== null ||
    safeGet(CHARACTER_MIGRATION_KEY) !== null ||
    safeGet(CHARACTER_MIGRATION_BACKUP_KEY) !== null;
  safeRemove(CHARACTERS_KEY);
  safeRemove(CHARACTER_STATE_KEY);
  safeRemove(CHARACTER_MIGRATION_KEY);
  safeRemove(CHARACTER_MIGRATION_BACKUP_KEY);
  return existed;
}
