/**
 * Character Session Runtime · 状态存储与恢复
 * ------------------------------------------------------------------
 * 每个会话一条记录，key 为 sessionId：
 * - activeCharacterId / previousCharacterId / personaVersion / activeModelId
 * - relationshipMemory（本会话快照，不写官方知识）
 * - runtimeStatus / modelLoadingStatus / lastError / revision
 *
 * 兼容 Phase 3 的 `kimo_character_session_v1`：没有 runtime 记录时从旧状态迁移；
 * 写入 runtime 时同步镜像旧 key，保证既有 `get_current_character` / 测试不受影响。
 */

import { loadCharacterCollection } from "../store";
import {
  clearCharacterSessionState,
  loadCharacterSessionState,
  saveCharacterSessionState,
} from "../session";
import { listCharacterMemories } from "../memory";
import type { CharacterModelRef, CharacterRecord } from "../types";
import {
  CHARACTER_RUNTIME_SCHEMA_VERSION,
  type CharacterModelLoadingStatus,
  type CharacterRuntimeMemoryEntry,
  type CharacterRuntimeState,
  type CharacterRuntimeStatus,
  type CharacterSessionRecovery,
} from "./types";

export const CHARACTER_RUNTIME_KEY = "kimo_character_runtime_v1";

interface RuntimeCollection {
  readonly schemaVersion: typeof CHARACTER_RUNTIME_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly sessions: Record<string, CharacterRuntimeState>;
}

const RUNTIME_STATUSES: readonly CharacterRuntimeStatus[] = [
  "idle",
  "switching",
  "ready",
  "degraded",
  "failed",
];
const MODEL_STATUSES: readonly CharacterModelLoadingStatus[] = [
  "unloaded",
  "loading",
  "ready",
  "missing",
  "failed",
  "skipped",
];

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

function normalizeMemory(value: unknown): CharacterRuntimeMemoryEntry | null {
  if (!isRecord(value)) return null;
  const id = asString(value["id"]).trim();
  const content = asString(value["content"]).trim();
  if (!id || !content) return null;
  return {
    id,
    content,
    source: value["source"] === "agent" ? "agent" : "user",
    updatedAt: asString(value["updatedAt"]),
  };
}

function normalizeState(value: unknown): CharacterRuntimeState | null {
  if (!isRecord(value)) return null;
  if (value["schemaVersion"] !== CHARACTER_RUNTIME_SCHEMA_VERSION) return null;
  const sessionId = asString(value["sessionId"]).trim();
  if (!sessionId) return null;
  const runtimeStatus = value["runtimeStatus"];
  const modelLoadingStatus = value["modelLoadingStatus"];
  const revision = value["revision"];
  const memory = Array.isArray(value["relationshipMemory"])
    ? value["relationshipMemory"].map(normalizeMemory).filter((item): item is CharacterRuntimeMemoryEntry => Boolean(item))
    : [];
  return {
    schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
    sessionId,
    activeCharacterId: asString(value["activeCharacterId"]).trim(),
    previousCharacterId: asString(value["previousCharacterId"]).trim(),
    personaVersion: asString(value["personaVersion"]).trim(),
    activeModelId: asString(value["activeModelId"]).trim(),
    relationshipMemory: memory,
    runtimeStatus: RUNTIME_STATUSES.includes(runtimeStatus as CharacterRuntimeStatus)
      ? (runtimeStatus as CharacterRuntimeStatus)
      : "idle",
    modelLoadingStatus: MODEL_STATUSES.includes(modelLoadingStatus as CharacterModelLoadingStatus)
      ? (modelLoadingStatus as CharacterModelLoadingStatus)
      : "unloaded",
    lastError: typeof value["lastError"] === "string" ? value["lastError"] : null,
    revision: typeof revision === "number" && Number.isFinite(revision) && revision >= 0
      ? Math.floor(revision)
      : 1,
    updatedAt: asString(value["updatedAt"]),
    updatedBy:
      value["updatedBy"] === "user" || value["updatedBy"] === "system"
        ? value["updatedBy"]
        : "agent",
  };
}

function loadCollection(): RuntimeCollection | null {
  const raw = safeGet(CHARACTER_RUNTIME_KEY);
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["schemaVersion"] !== CHARACTER_RUNTIME_SCHEMA_VERSION) {
    return null;
  }
  if (!isRecord(parsed["sessions"])) return null;
  const sessions: Record<string, CharacterRuntimeState> = {};
  for (const [key, value] of Object.entries(parsed["sessions"])) {
    const state = normalizeState(value);
    if (state && state.sessionId === key) sessions[key] = state;
  }
  return {
    schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
    updatedAt: asString(parsed["updatedAt"]),
    sessions,
  };
}

function saveCollection(sessions: Record<string, CharacterRuntimeState>): boolean {
  return safeSet(
    CHARACTER_RUNTIME_KEY,
    JSON.stringify({
      schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      sessions,
    }),
  );
}

export function selectDefaultCharacterModel(
  character: CharacterRecord | null | undefined,
): CharacterModelRef | null {
  const models = character?.appearance?.models ?? [];
  if (models.length === 0) return null;
  const defaultId = (character?.appearance?.defaultModelId || "").trim();
  if (defaultId) {
    const matched = models.find((model) => model.modelId === defaultId);
    if (matched) return matched;
  }
  return models.find((model) => model.default) ?? models[0];
}

export function collectRelationshipMemory(
  sessionId: string,
  characterId: string,
): CharacterRuntimeMemoryEntry[] {
  if (!sessionId || !characterId) return [];
  return listCharacterMemories(characterId)
    .filter((entry) => entry.sessionId === sessionId)
    .map((entry) => ({
      id: entry.id,
      content: entry.content,
      source: entry.source,
      updatedAt: entry.updatedAt,
    }));
}

function migrateLegacy(sessionId: string): CharacterRuntimeState | null {
  const legacy = loadCharacterSessionState(sessionId);
  if (!legacy) return null;
  const characters = loadCharacterCollection()?.characters ?? [];
  const character = characters.find(
    (item) => item.identity.characterId === legacy.activeCharacterId,
  );
  const model = selectDefaultCharacterModel(character);
  return {
    schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
    sessionId,
    activeCharacterId: legacy.activeCharacterId,
    previousCharacterId: legacy.previousCharacterId,
    personaVersion: legacy.personaVersion || character?.identity.version || "1.0.0",
    activeModelId: model?.modelId || "",
    relationshipMemory: collectRelationshipMemory(sessionId, legacy.activeCharacterId),
    runtimeStatus: legacy.activeCharacterId ? "ready" : "idle",
    modelLoadingStatus: character?.appearance.models.length ? "unloaded" : "missing",
    lastError: null,
    revision: 1,
    updatedAt: legacy.updatedAt,
    updatedBy: legacy.updatedBy,
  };
}

/** 读取会话 runtime；无 runtime 时从 Phase 3 legacy state 迁移（只读）。 */
export function loadCharacterRuntimeState(sessionId: string): CharacterRuntimeState | null {
  const id = (sessionId || "").trim();
  if (!id) return null;
  const runtime = loadCollection()?.sessions[id];
  if (runtime) return runtime;
  return migrateLegacy(id);
}

/** 所有已持久化的会话 runtime（不含仅 legacy 迁移的临时状态）。 */
export function listCharacterRuntimeStates(): readonly CharacterRuntimeState[] {
  return Object.values(loadCollection()?.sessions ?? {});
}

/** 写入 runtime，并镜像 core 字段到 Phase 3 legacy key。 */
export function saveCharacterRuntimeState(state: CharacterRuntimeState): boolean {
  const normalized = normalizeState(state);
  if (!normalized) return false;
  const collection = loadCollection() ?? {
    schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
    updatedAt: "",
    sessions: {},
  };
  const sessions = { ...collection.sessions, [normalized.sessionId]: normalized };
  const saved = saveCollection(sessions);
  if (saved) {
    saveCharacterSessionState({
      schemaVersion: 1,
      sessionId: normalized.sessionId,
      activeCharacterId: normalized.activeCharacterId,
      previousCharacterId: normalized.previousCharacterId,
      personaVersion: normalized.personaVersion,
      updatedAt: normalized.updatedAt,
      updatedBy: normalized.updatedBy,
    });
  }
  return saved;
}

/** 回滚到 previous；previous 为 null 表示回到“没有 runtime”的初始状态。 */
export function restoreCharacterRuntimeState(
  sessionId: string,
  previous: CharacterRuntimeState | null,
): boolean {
  if (previous) return saveCharacterRuntimeState({ ...previous, sessionId });
  const collection = loadCollection();
  if (collection) {
    const sessions = { ...collection.sessions };
    delete sessions[sessionId];
    const saved = saveCollection(sessions);
    clearCharacterSessionState(sessionId);
    return saved;
  }
  clearCharacterSessionState(sessionId);
  return true;
}

export function clearCharacterRuntimeState(sessionId: string): boolean {
  const id = (sessionId || "").trim();
  if (!id) return false;
  return restoreCharacterRuntimeState(id, null);
}

/**
 * 关系记忆写入后同步 runtime 快照：
 * 只有当前会话 activeCharacterId 匹配时才更新；不改官方知识。
 */
export function syncRuntimeRelationshipMemory(
  sessionId: string,
  characterId: string,
  now: number = Date.now(),
): CharacterRuntimeState | null {
  const state = loadCharacterRuntimeState(sessionId);
  if (!state || state.activeCharacterId !== characterId) return state;
  const memory = collectRelationshipMemory(sessionId, characterId);
  if (JSON.stringify(memory) === JSON.stringify(state.relationshipMemory)) return state;
  const updated: CharacterRuntimeState = {
    ...state,
    relationshipMemory: memory,
    revision: state.revision + 1,
    updatedAt: new Date(now).toISOString(),
  };
  return saveCharacterRuntimeState(updated) ? updated : state;
}

/**
 * 会话恢复：
 * - active 存在 → 修复中间态（switching/loading）并返回 restored；
 * - active 被删除、previous 仍存在 → 回到 previous（degraded）；
 * - 都不存在 → failed，但保留会话本身，不删历史/知识/学习数据。
 */
export function recoverCharacterSession(
  sessionId: string,
  now: number = Date.now(),
): CharacterSessionRecovery {
  const state = loadCharacterRuntimeState(sessionId);
  if (!state) {
    return { status: "empty", state: null, character: null, repaired: false, reason: "no-state" };
  }
  const characters = loadCharacterCollection()?.characters ?? [];
  const active = characters.find(
    (character) => character.identity.characterId === state.activeCharacterId,
  );
  if (active) {
    const needsRepair =
      state.runtimeStatus === "switching" ||
      state.runtimeStatus === "failed" ||
      state.modelLoadingStatus === "loading";
    if (!needsRepair) {
      return {
        status: "restored",
        state,
        character: active,
        repaired: false,
        reason: "ok",
      };
    }
    const model = selectDefaultCharacterModel(active);
    const repaired: CharacterRuntimeState = {
      ...state,
      activeModelId: state.activeModelId || model?.modelId || "",
      runtimeStatus: state.modelLoadingStatus === "ready" ? "ready" : "degraded",
      modelLoadingStatus:
        state.modelLoadingStatus === "loading" ? "unloaded" : state.modelLoadingStatus,
      lastError: state.lastError ?? "recovered-after-interrupted-switch",
      revision: state.revision + 1,
      updatedAt: new Date(now).toISOString(),
    };
    saveCharacterRuntimeState(repaired);
    return {
      status: "restored",
      state: repaired,
      character: active,
      repaired: true,
      reason: "ok",
    };
  }

  const previous = characters.find(
    (character) => character.identity.characterId === state.previousCharacterId,
  );
  if (previous) {
    const model = selectDefaultCharacterModel(previous);
    const repaired: CharacterRuntimeState = {
      ...state,
      activeCharacterId: previous.identity.characterId,
      previousCharacterId: "",
      personaVersion: previous.identity.version || "1.0.0",
      activeModelId: model?.modelId || "",
      relationshipMemory: collectRelationshipMemory(sessionId, previous.identity.characterId),
      runtimeStatus: "degraded",
      modelLoadingStatus: "unloaded",
      lastError: "active-character-missing",
      revision: state.revision + 1,
      updatedAt: new Date(now).toISOString(),
    };
    saveCharacterRuntimeState(repaired);
    return {
      status: "degraded",
      state: repaired,
      character: previous,
      repaired: true,
      reason: "active-character-missing",
    };
  }

  const failed: CharacterRuntimeState = {
    ...state,
    activeCharacterId: "",
    previousCharacterId: state.previousCharacterId,
    personaVersion: "",
    activeModelId: "",
    relationshipMemory: [],
    runtimeStatus: "failed",
    modelLoadingStatus: "missing",
    lastError: "active-character-missing",
    revision: state.revision + 1,
    updatedAt: new Date(now).toISOString(),
  };
  saveCharacterRuntimeState(failed);
  return {
    status: "failed",
    state: failed,
    character: null,
    repaired: true,
    reason: characters.length === 0 ? "previous-character-missing" : "active-character-missing",
  };
}
