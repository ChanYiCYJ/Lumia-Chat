/**
 * Character Studio · 权限、隔离与记录校验。
 */

import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterMetadata,
  type CharacterModelRef,
  type CharacterRecord,
  type CharacterSource,
} from "../types";
import {
  CharacterStudioError,
  type CharacterStudioContext,
} from "./types";

const SOURCES: readonly CharacterSource[] = [
  "official",
  "custom",
  "imported",
  "ai-assisted",
];

export interface NormalizedStudioContext {
  readonly userId: string;
  readonly sessionId: string;
  readonly permission: "read" | "write";
  readonly now: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeContext(
  ctx: CharacterStudioContext,
): NormalizedStudioContext {
  return {
    userId: (ctx.userId || "").trim(),
    sessionId: (ctx.sessionId || "").trim(),
    permission: ctx.permission === "read" ? "read" : "write",
    now: typeof ctx.now === "number" && Number.isFinite(ctx.now) ? ctx.now : Date.now(),
  };
}

export function assertWrite(ctx: NormalizedStudioContext): void {
  if (!ctx.userId) {
    throw new CharacterStudioError("UNAUTHORIZED", "缺少 userId，不能写入角色数据。");
  }
  if (ctx.permission === "read") {
    throw new CharacterStudioError("UNAUTHORIZED", "当前为只读权限。");
  }
}

export function canReadCharacter(
  character: CharacterRecord,
  ctx: NormalizedStudioContext,
): boolean {
  if (character.identity.source === "official") return true;
  const ownerId = character.metadata.ownerId || "";
  if (!ownerId || ownerId !== ctx.userId) return false;
  const ownerSessionId = character.metadata.ownerSessionId || "";
  if (ownerSessionId && ownerSessionId !== ctx.sessionId) return false;
  return true;
}

export function assertReadable(
  character: CharacterRecord,
  ctx: NormalizedStudioContext,
): void {
  if (!canReadCharacter(character, ctx)) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在或无权访问。", {
      characterId: character.identity.characterId,
    });
  }
}

/** 官方角色永远只读；私有角色必须 owner + 可选 session 匹配。 */
export function assertWritable(
  character: CharacterRecord,
  ctx: NormalizedStudioContext,
): void {
  assertWrite(ctx);
  if (character.identity.source === "official") {
    throw new CharacterStudioError(
      "IMMUTABLE_OFFICIAL",
      "官方角色只读，不能修改或删除。",
      { characterId: character.identity.characterId },
    );
  }
  if (!canReadCharacter(character, ctx)) {
    throw new CharacterStudioError("UNAUTHORIZED", "无权修改该角色。", {
      characterId: character.identity.characterId,
    });
  }
}

export function nowIso(now: number): string {
  return new Date(now).toISOString();
}

export function bumpVersion(version: string, fallback = "1.0.0"): string {
  const match = (version || fallback).trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return "1.0.1";
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export function slugifyCharacterId(name: string): string {
  const base = (name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "character";
}

export function uniqueCharacterId(
  desired: string,
  existing: ReadonlySet<string>,
): string {
  const base = (desired || "character").trim() || "character";
  if (!existing.has(base)) return base;
  let index = 2;
  while (existing.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export function isModelSourceSafe(model: CharacterModelRef): boolean {
  const source = model.source;
  if (!source || typeof source !== "object") return false;
  if (source.type === "bestdori") {
    return typeof source.modelName === "string" && /^[A-Za-z0-9_-]+$/.test(source.modelName);
  }
  if (source.type === "url") {
    return typeof source.url === "string" && /^https:\/\//i.test(source.url.trim());
  }
  if (source.type === "local") {
    return typeof source.path === "string" && source.path.trim().startsWith("/");
  }
  return false;
}

export function isCharacterRecordShape(value: unknown): value is CharacterRecord {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== CHARACTER_SCHEMA_VERSION) return false;
  const identity = value["identity"];
  if (!isRecord(identity)) return false;
  if (
    typeof identity["characterId"] !== "string" ||
    !identity["characterId"].trim() ||
    typeof identity["name"] !== "string" ||
    !identity["name"].trim() ||
    typeof identity["version"] !== "string" ||
    !SOURCES.includes(identity["source"] as CharacterSource)
  ) {
    return false;
  }
  for (const key of [
    "profile",
    "persona",
    "knowledge",
    "appearance",
    "voice",
    "relationships",
    "metadata",
  ]) {
    if (!isRecord(value[key])) return false;
  }
  const appearance = value["appearance"] as Record<string, unknown>;
  if (!Array.isArray(appearance["models"])) return false;
  for (const model of appearance["models"]) {
    if (!isRecord(model)) return false;
    if (typeof model["modelId"] !== "string" || !model["modelId"].trim()) return false;
    if (!isModelSourceSafe(model as unknown as CharacterModelRef)) return false;
  }
  const metadata = value["metadata"] as Record<string, unknown>;
  if (typeof metadata["revision"] !== "number" || !isRecord(metadata["origin"])) {
    return false;
  }
  return true;
}

export function changedCharacterFields(
  before: CharacterRecord,
  after: CharacterRecord,
): string[] {
  const keys: (keyof CharacterRecord)[] = [
    "identity",
    "profile",
    "persona",
    "knowledge",
    "appearance",
    "voice",
    "relationships",
  ];
  return keys.filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
}

/**
 * 导出包不携带 owner 信息，避免把私有归属/会话 id 带给导入方。
 */
export function stripPrivateMetadata(character: CharacterRecord): CharacterRecord {
  const metadata: Record<string, unknown> = { ...character.metadata };
  delete metadata["ownerId"];
  delete metadata["ownerSessionId"];
  delete metadata["importedFrom"];
  delete metadata["importedAt"];
  return { ...character, metadata: metadata as unknown as CharacterMetadata };
}

/** 递归拒绝原型污染键与可疑可执行路径。 */
export function assertNoUnsafePackageContent(value: unknown, path = "$"): void {
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (
      text.startsWith("javascript:") ||
      text.startsWith("vbscript:") ||
      text.startsWith("data:text/html") ||
      text.startsWith("data:application/javascript")
    ) {
      throw new CharacterStudioError("UNTRUSTED_PATH", "包内存在不可信资源路径。", {
        path,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoUnsafePackageContent(item, `${path}[${index}]`),
    );
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (
      key === "__proto__" ||
      key === "prototype" ||
      key === "constructor" ||
      key === "script" ||
      key === "eval" ||
      key === "code" ||
      key === "exec" ||
      key === "onload"
    ) {
      throw new CharacterStudioError("INVALID_PACKAGE", "包内存在危险字段。", {
        path: `${path}.${key}`,
      });
    }
    assertNoUnsafePackageContent(child, `${path}.${key}`);
  }
}
