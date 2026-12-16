/**
 * Character Session State（Phase 3 最小实现）
 * ------------------------------------------------------------------
 * 按会话保存当前角色，供 `switch_character` / `get_current_character` 使用：
 * - activeCharacterId：当前角色
 * - previousCharacterId：切换前角色（失败不写，保留原值）
 * - personaVersion：切换目标的人格版本（来自 CharacterRecord.identity.version）
 *
 * 与 Phase 1 的全局 `CharacterStateRecord` 分开：本阶段只做会话级切换，
 * 不改全局选择、不改 UI；Phase 4 再引入模型准备事务与全局同步。
 */

export const CHARACTER_SESSION_SCHEMA_VERSION = 1;
export const CHARACTER_SESSION_KEY = "kimo_character_session_v1";

export interface CharacterSessionState {
  readonly schemaVersion: typeof CHARACTER_SESSION_SCHEMA_VERSION;
  readonly sessionId: string;
  readonly activeCharacterId: string;
  readonly previousCharacterId: string;
  readonly personaVersion: string;
  readonly updatedAt: string;
  readonly updatedBy: "agent" | "user" | "system";
}

interface SessionCollection {
  readonly schemaVersion: typeof CHARACTER_SESSION_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly sessions: Record<string, CharacterSessionState>;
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

function normalizeState(value: unknown): CharacterSessionState | null {
  if (!isRecord(value)) return null;
  const sessionId = asString(value["sessionId"]).trim();
  const activeCharacterId = asString(value["activeCharacterId"]).trim();
  if (!sessionId || !activeCharacterId) return null;
  const updatedBy = value["updatedBy"];
  return {
    schemaVersion: CHARACTER_SESSION_SCHEMA_VERSION,
    sessionId,
    activeCharacterId,
    previousCharacterId: asString(value["previousCharacterId"]).trim(),
    personaVersion: asString(value["personaVersion"]).trim(),
    updatedAt: asString(value["updatedAt"]),
    updatedBy: updatedBy === "user" || updatedBy === "system" ? updatedBy : "agent",
  };
}

function loadCollection(): SessionCollection | null {
  const raw = safeGet(CHARACTER_SESSION_KEY);
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["schemaVersion"] !== CHARACTER_SESSION_SCHEMA_VERSION) {
    return null;
  }
  if (!isRecord(parsed["sessions"])) return null;
  const sessions: Record<string, CharacterSessionState> = {};
  for (const [key, value] of Object.entries(parsed["sessions"])) {
    const state = normalizeState(value);
    if (state && state.sessionId === key) sessions[key] = state;
  }
  return {
    schemaVersion: CHARACTER_SESSION_SCHEMA_VERSION,
    updatedAt: asString(parsed["updatedAt"]),
    sessions,
  };
}

export function loadCharacterSessionState(sessionId: string): CharacterSessionState | null {
  const id = (sessionId || "").trim();
  if (!id) return null;
  return loadCollection()?.sessions[id] ?? null;
}

/** 写入会话状态；返回是否成功。失败时原状态不变。 */
export function saveCharacterSessionState(state: CharacterSessionState): boolean {
  const normalized = normalizeState(state);
  if (!normalized) return false;
  const collection = loadCollection() ?? {
    schemaVersion: CHARACTER_SESSION_SCHEMA_VERSION,
    updatedAt: "",
    sessions: {},
  };
  const sessions = { ...collection.sessions, [normalized.sessionId]: normalized };
  return safeSet(
    CHARACTER_SESSION_KEY,
    JSON.stringify({
      schemaVersion: CHARACTER_SESSION_SCHEMA_VERSION,
      updatedAt: normalized.updatedAt,
      sessions,
    }),
  );
}

export function clearCharacterSessionState(sessionId: string): boolean {
  const id = (sessionId || "").trim();
  if (!id) return false;
  const collection = loadCollection();
  if (!collection || !collection.sessions[id]) return false;
  const sessions = { ...collection.sessions };
  delete sessions[id];
  return safeSet(
    CHARACTER_SESSION_KEY,
    JSON.stringify({
      schemaVersion: CHARACTER_SESSION_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      sessions,
    }),
  );
}
