/**
 * Character Agent · 领域服务
 * ------------------------------------------------------------------
 * 工具层只做参数校验/文案/日志；所有角色解析、切换、读取、关系记忆写入都在这里。
 * 服务函数抛 CharacterToolError（带错误码），便于工具层统一转成 isError 结果。
 */

import { loadCharacterCollection, loadCharacterState } from "../store";
import { deriveCharacterKnowledge } from "../knowledge/derive";
import { loadCharacterKnowledge } from "../knowledge/store";
import { queryCharacterRelationships } from "../knowledge/query";
import type { CharacterKnowledgeItem, CharacterKnowledgeRecord } from "../knowledge/types";
import {
  loadCharacterSessionState,
  type CharacterSessionState,
} from "../session";
import {
  getCharacterMemory,
  saveCharacterMemory,
  type CharacterMemoryEntry,
} from "../memory";
import { createDefaultCharacterRuntimePorts } from "../runtime/defaultPorts";
import {
  loadCharacterRuntimeState,
  syncRuntimeRelationshipMemory,
} from "../runtime/state";
import { runCharacterSwitchTransaction } from "../runtime/transaction";
import type {
  CharacterModelLoadingStatus,
  CharacterRuntimeStatus,
} from "../runtime/types";
import type { CharacterRecord } from "../types";
import {
  CharacterToolError,
  type CharacterCandidate,
} from "./types";

export interface CharacterTargetInput {
  readonly characterId?: string;
  readonly characterName?: string;
}

export interface ResolveCharacterOptions {
  /** 未提供 id/name 时是否回退到当前会话角色 */
  readonly fallbackToCurrent?: boolean;
}

export interface CurrentCharacter {
  readonly character: CharacterRecord;
  readonly personaVersion: string;
  readonly session: CharacterSessionState | null;
  readonly previousCharacterId: string;
  readonly source: "session" | "global";
  readonly runtimeStatus: CharacterRuntimeStatus | null;
  readonly modelLoadingStatus: CharacterModelLoadingStatus | null;
}

export interface CharacterSearchItem {
  readonly characterId: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly source: string;
  readonly series?: string;
  readonly tagline?: string;
  readonly score: number;
  readonly matchedBy: readonly string[];
}

export interface CharacterLoreResult {
  readonly character: CharacterRecord;
  readonly record: CharacterKnowledgeRecord;
  readonly items: readonly CharacterKnowledgeItem[];
  readonly dataSource: "knowledge" | "derived";
}

export interface CharacterSwitchResult {
  readonly state: CharacterSessionState;
  readonly character: CharacterRecord;
  readonly changed: boolean;
  readonly runtimeStatus: CharacterRuntimeStatus;
  readonly modelLoadingStatus: CharacterModelLoadingStatus;
}

export interface RelationshipMemoryResult {
  readonly character: CharacterRecord;
  readonly memory: CharacterMemoryEntry;
}

const MAX_MEMORY_CHARS = 2000;

function clean(value: string | undefined): string {
  return (value || "").trim();
}

function normalizeName(value: string | undefined): string {
  return clean(value).toLowerCase().replace(/\s+/g, "");
}

function charactersOrNoData(): readonly CharacterRecord[] {
  const characters = loadCharacterCollection()?.characters ?? [];
  if (characters.length === 0) {
    throw new CharacterToolError("NO_DATA", "本地没有任何角色数据，请先在角色库中创建或导入角色。");
  }
  return characters;
}

export function toCandidates(characters: readonly CharacterRecord[]): CharacterCandidate[] {
  return characters.map((character) => ({
    characterId: character.identity.characterId,
    name: character.identity.name,
    ...(character.identity.source ? { source: character.identity.source } : {}),
    ...(character.profile.series ? { series: character.profile.series } : {}),
    ...(character.identity.aliases && character.identity.aliases.length > 0
      ? { aliases: character.identity.aliases }
      : {}),
  }));
}

function nameMatches(character: CharacterRecord, normalized: string): boolean {
  const names = [character.identity.name, ...(character.identity.aliases || [])];
  return names.some((name) => normalizeName(name) === normalized);
}

function nameContains(character: CharacterRecord, normalized: string): boolean {
  const names = [character.identity.name, ...(character.identity.aliases || [])];
  return names.some((name) => normalizeName(name).includes(normalized));
}

function ambiguous(
  message: string,
  candidates: readonly CharacterRecord[],
  extra: Record<string, unknown> = {},
): never {
  throw new CharacterToolError("AMBIGUOUS", message, {
    candidates: toCandidates(candidates),
    ...extra,
  });
}

export function currentCharacterOrNull(
  sessionId: string,
  characters?: readonly CharacterRecord[],
): CurrentCharacter | null {
  const list = characters ?? loadCharacterCollection()?.characters ?? [];
  if (list.length === 0) {
    throw new CharacterToolError("NO_DATA", "本地没有任何角色数据。");
  }
  const runtime = loadCharacterRuntimeState(sessionId);
  const session = loadCharacterSessionState(sessionId);
  const global = loadCharacterState();
  const activeId = runtime
    ? clean(runtime.activeCharacterId)
    : clean(session?.activeCharacterId) || clean(global?.activeCharacterId);
  if (!activeId) return null;
  const character = list.find((item) => item.identity.characterId === activeId);
  if (!character) {
    throw new CharacterToolError("NOT_FOUND", `会话记录的角色不存在：${activeId}`, {
      characterId: activeId,
    });
  }
  return {
    character,
    personaVersion:
      clean(runtime?.personaVersion) || clean(character.identity.version) || "1.0.0",
    session,
    previousCharacterId:
      clean(runtime?.previousCharacterId) || clean(session?.previousCharacterId),
    source: runtime?.activeCharacterId || session?.activeCharacterId ? "session" : "global",
    runtimeStatus: runtime?.runtimeStatus ?? null,
    modelLoadingStatus: runtime?.modelLoadingStatus ?? null,
  };
}

/**
 * 解析角色目标：
 * - characterId 精确优先；
 * - characterName 先精确匹配名字/别名；多个 → AMBIGUOUS；
 * - 无精确但模糊命中 → 仍视为不确定，返回候选让用户确认；
 * - 都没有 → NOT_FOUND；未提供目标时可按选项回退当前角色。
 */
export function resolveCharacter(
  input: CharacterTargetInput,
  sessionId: string,
  options: ResolveCharacterOptions = {},
): CharacterRecord {
  const characters = charactersOrNoData();
  const id = clean(input.characterId);
  if (id) {
    const found = characters.find((character) => character.identity.characterId === id);
    if (!found) {
      throw new CharacterToolError("NOT_FOUND", `未找到角色：${id}`, { characterId: id });
    }
    return found;
  }

  const name = clean(input.characterName);
  if (!name) {
    if (options.fallbackToCurrent !== false) {
      const current = currentCharacterOrNull(sessionId, characters);
      if (current) return current.character;
    }
    throw new CharacterToolError(
      "INVALID_ARGUMENT",
      "需要提供 characterId 或 characterName；若想查询当前角色可直接省略。",
    );
  }

  const normalized = normalizeName(name);
  const exact = characters.filter((character) => nameMatches(character, normalized));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    ambiguous(`名字「${name}」命中 ${exact.length} 个角色，请让用户确认后再用 characterId 调用。`, exact, {
      query: name,
    });
  }

  const fuzzy = characters.filter((character) => nameContains(character, normalized));
  if (fuzzy.length === 1) {
    ambiguous(`没有精确匹配「${name}」，最接近的是候选角色，请让用户确认后再用 characterId 调用。`, fuzzy, {
      query: name,
    });
  }
  if (fuzzy.length > 1) {
    ambiguous(`「${name}」匹配不唯一（${fuzzy.length} 个候选），请让用户确认。`, fuzzy, {
      query: name,
    });
  }
  throw new CharacterToolError("NOT_FOUND", `未找到角色：${name}`, { query: name });
}

export function searchCharacters(input: {
  readonly query?: string;
  readonly limit?: number;
}): { query: string; items: readonly CharacterSearchItem[]; total: number } {
  const characters = charactersOrNoData();
  const query = clean(input.query);
  const normalized = normalizeName(query);
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)));

  const items: CharacterSearchItem[] = [];
  for (const character of characters) {
    const matchedBy: string[] = [];
    let score = 0;
    const name = normalizeName(character.identity.name);
    const aliases = (character.identity.aliases || []).map(normalizeName);
    const haystacks: [string, string][] = [
      ["name", name],
      ["alias", aliases.join(" ")],
      ["series", normalizeName(character.profile.series)],
      ["tagline", normalizeName(character.profile.tagline)],
      ["description", normalizeName(character.profile.description)],
      ["tags", normalizeName((character.profile.tags || []).join(" "))],
    ];

    if (!normalized) {
      score = 1;
    } else {
      for (const [field, haystack] of haystacks) {
        if (!haystack) continue;
        if (haystack === normalized) {
          score += field === "name" ? 100 : 50;
          matchedBy.push(field);
        } else if (haystack.includes(normalized)) {
          score += field === "name" ? 60 : field === "alias" ? 50 : 20;
          matchedBy.push(field);
        }
      }
    }
    if (score <= 0) continue;
    items.push({
      characterId: character.identity.characterId,
      name: character.identity.name,
      aliases: [...(character.identity.aliases || [])],
      source: character.identity.source,
      ...(character.profile.series ? { series: character.profile.series } : {}),
      ...(character.profile.tagline ? { tagline: character.profile.tagline } : {}),
      score,
      matchedBy,
    });
  }

  items.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "zh"));
  if (items.length === 0) {
    throw new CharacterToolError("NO_DATA", `没有找到与「${query}」匹配的角色。`, { query });
  }
  return { query, items: items.slice(0, limit), total: items.length };
}

export function getCharacterProfile(
  input: CharacterTargetInput,
  sessionId: string,
): { character: CharacterRecord; knowledgeVersion: string | null } {
  const character = resolveCharacter(input, sessionId);
  const knowledge = loadCharacterKnowledge(character.identity.characterId);
  return { character, knowledgeVersion: knowledge?.knowledgeVersion ?? null };
}

export function getCharacterLore(
  input: CharacterTargetInput,
  sessionId: string,
): CharacterLoreResult {
  const character = resolveCharacter(input, sessionId);
  const stored = loadCharacterKnowledge(character.identity.characterId);
  const record = stored ?? deriveCharacterKnowledge(character);
  const items = record.items.filter((item) => item.layer === "lore");
  if (items.length === 0) {
    throw new CharacterToolError(
      "NO_DATA",
      `角色「${character.identity.name}」暂无 L2 设定资料。`,
      { characterId: character.identity.characterId },
    );
  }
  return {
    character,
    record,
    items,
    dataSource: stored ? "knowledge" : "derived",
  };
}

export function getCharacterRelationships(
  input: CharacterTargetInput,
  sessionId: string,
): ReturnType<typeof queryCharacterRelationships> {
  const character = resolveCharacter(input, sessionId);
  const result = queryCharacterRelationships(character.identity.characterId);
  if (result.relations.length === 0) {
    throw new CharacterToolError(
      "NO_DATA",
      `角色「${character.identity.name}」暂无跨角色关系资料。`,
      { characterId: character.identity.characterId },
    );
  }
  return result;
}

function toToolErrorCode(
  code: import("../runtime/types").CharacterSwitchFailureCode,
): "NOT_FOUND" | "AMBIGUOUS" | "INVALID_ARGUMENT" | "NO_DATA" {
  if (code === "NOT_FOUND" || code === "CHARACTER_DELETED") return "NOT_FOUND";
  if (code === "AMBIGUOUS") return "AMBIGUOUS";
  if (code === "INVALID_ARGUMENT") return "INVALID_ARGUMENT";
  return "NO_DATA";
}

/**
 * Phase 4：切换走 Session Runtime 事务。模型加载/人格构建/Live2D/回复任一阶段失败
 * 都回滚到原角色；模型缺失时事务成功但 runtimeStatus=degraded（纯对话）。
 */
export async function switchCharacter(
  input: CharacterTargetInput,
  sessionId: string,
  now: number = Date.now(),
): Promise<CharacterSwitchResult> {
  const id = clean(sessionId);
  if (!id) {
    throw new CharacterToolError("INVALID_ARGUMENT", "缺少 sessionId，无法更新会话角色。");
  }
  const result = await runCharacterSwitchTransaction(
    {
      sessionId: id,
      characterId: clean(input.characterId),
      characterName: clean(input.characterName),
    },
    { ports: createDefaultCharacterRuntimePorts(), now },
  );
  if (!result.ok) {
    throw new CharacterToolError(toToolErrorCode(result.code), result.message, {
      runtimeCode: result.code,
      stage: result.stage,
      ...(result.candidates ? { candidates: result.candidates } : {}),
      rollback: result.rollback,
    });
  }
  const state: CharacterSessionState = {
    schemaVersion: 1,
    sessionId: result.state.sessionId,
    activeCharacterId: result.state.activeCharacterId,
    previousCharacterId: result.state.previousCharacterId,
    personaVersion: result.state.personaVersion,
    updatedAt: result.state.updatedAt,
    updatedBy: "agent",
  };
  return {
    state,
    character: result.character,
    changed: result.changed,
    runtimeStatus: result.state.runtimeStatus,
    modelLoadingStatus: result.state.modelLoadingStatus,
  };
}

export function getCurrentCharacter(sessionId: string): CurrentCharacter {
  const current = currentCharacterOrNull(sessionId);
  if (!current) {
    throw new CharacterToolError("NO_DATA", "当前会话还没有激活角色。");
  }
  return current;
}

export function listAvailableCharacters(input: {
  readonly limit?: number;
} = {}): readonly CharacterRecord[] {
  const characters = charactersOrNoData();
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 100)));
  return characters.slice(0, limit);
}

export interface RelationshipMemoryInput extends CharacterTargetInput {
  readonly content?: string;
  readonly memoryId?: string;
  readonly permission?: "read" | "write" | "auto";
  readonly sessionId?: string;
}

/**
 * 只写关系记忆：权限不足 → UNAUTHORIZED；目标不存在 → NOT_FOUND/AMBIGUOUS；
 * 内容非法 → INVALID_ARGUMENT。绝不调用 CharacterKnowledge store。
 */
export function updateRelationshipMemory(
  input: RelationshipMemoryInput,
  sessionId: string,
  now: number = Date.now(),
): RelationshipMemoryResult {
  if (input.permission === "read") {
    throw new CharacterToolError("UNAUTHORIZED", "当前为只读权限，不能写入角色关系记忆。");
  }
  const content = clean(input.content);
  if (!content) {
    throw new CharacterToolError("INVALID_ARGUMENT", "关系记忆内容不能为空。");
  }
  if (content.length > MAX_MEMORY_CHARS) {
    throw new CharacterToolError(
      "INVALID_ARGUMENT",
      `关系记忆过长（${content.length} 字），上限 ${MAX_MEMORY_CHARS} 字。`,
    );
  }
  const character = resolveCharacter(input, sessionId);
  const memoryId = clean(input.memoryId);
  if (memoryId) {
    const existing = getCharacterMemory(character.identity.characterId, memoryId);
    if (!existing) {
      throw new CharacterToolError("NOT_FOUND", `未找到关系记忆：${memoryId}`, { memoryId });
    }
  }
  const memorySessionId = clean(input.sessionId) || sessionId;
  const memory = saveCharacterMemory({
    characterId: character.identity.characterId,
    content,
    sessionId: memorySessionId,
    source: "user",
    ...(memoryId ? { memoryId } : {}),
    now,
  });
  if (!memory) {
    throw new CharacterToolError(
      memoryId ? "NOT_FOUND" : "NO_DATA",
      "关系记忆写入失败（存储不可用或目标不存在）。",
    );
  }
  // 会话级 runtime 快照同步；只影响 relationshipMemory，不碰官方知识。
  syncRuntimeRelationshipMemory(memorySessionId, character.identity.characterId, now);
  return { character, memory };
}
