/**
 * Character Studio · 角色包导入/导出。
 * ------------------------------------------------------------------
 * - 只解析 JSON，不 eval / 不执行包内代码；
 * - 包格式、schema、资源清单、路径可信性、资源存在性都在导入前校验；
 * - 导入一律落为 imported + 当前 owner，绝不继承 official。
 */

import type { CharacterRecord, CharacterSource } from "../types";
import {
  assertNoUnsafePackageContent,
  isCharacterRecordShape,
  isRecord,
  normalizeContext,
  nowIso,
  stripPrivateMetadata,
  uniqueCharacterId,
} from "./access";
import {
  collectCharacterResources,
  checkResources,
  assertResourcesValid,
  validateResourcePath,
} from "./resources";
import {
  addCharacter,
  appendVersion,
  loadStudioCollection,
  saveStudioCollection,
} from "./store";
import { getStudioCharacter } from "./service";
import {
  CHARACTER_PACKAGE_FORMAT,
  CHARACTER_PACKAGE_VERSION,
  CharacterStudioError,
  type CharacterPackage,
  type CharacterPackageImportOptions,
  type CharacterPackageImportResult,
  type CharacterPackageResource,
  type CharacterResourceItem,
  type CharacterStudioContext,
} from "./types";

const MAX_PACKAGE_BYTES = 1_000_000;
const RESOURCE_KINDS = new Set([
  "avatar",
  "portrait",
  "background",
  "model",
  "other",
]);
const SOURCES = new Set<CharacterSource>([
  "official",
  "custom",
  "imported",
  "ai-assisted",
]);

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  if (raw.length > MAX_PACKAGE_BYTES) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包超过大小限制。");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包不是合法 JSON。");
  }
}

function parseResource(value: unknown, index: number): CharacterPackageResource {
  if (!isRecord(value)) {
    throw new CharacterStudioError("INVALID_PACKAGE", "资源清单项格式错误。", { index });
  }
  const id = typeof value["id"] === "string" ? value["id"].trim() : "";
  const path = typeof value["path"] === "string" ? value["path"].trim() : "";
  const kind = value["kind"];
  const source = value["source"];
  if (!id || !path || !RESOURCE_KINDS.has(String(kind))) {
    throw new CharacterStudioError("INVALID_PACKAGE", "资源清单项缺少 id/path/kind。", {
      index,
    });
  }
  if (!SOURCES.has(source as CharacterSource)) {
    throw new CharacterStudioError("INVALID_PACKAGE", "资源来源标注不合法。", { index });
  }
  const pathResult = validateResourcePath(path);
  if (!pathResult.valid) {
    throw new CharacterStudioError("UNTRUSTED_PATH", "资源路径不可信。", {
      index,
      path,
      reason: pathResult.reason,
    });
  }
  return {
    id,
    kind: kind as CharacterPackageResource["kind"],
    path,
    required: value["required"] === true,
    source: source as CharacterSource,
    ...(typeof value["modelId"] === "string"
      ? { modelId: value["modelId"] }
      : {}),
  };
}

/** 解析并校验包结构；不含资源存在性（由 import 注入 resolver 检查）。 */
export function parseCharacterPackage(raw: unknown): CharacterPackage {
  const parsed = parseJson(raw);
  assertNoUnsafePackageContent(parsed);
  if (!isRecord(parsed)) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包必须是对象。");
  }
  if (parsed["format"] !== CHARACTER_PACKAGE_FORMAT) {
    throw new CharacterStudioError("INVALID_PACKAGE", "不是 Lumia 角色包。");
  }
  if (parsed["packageVersion"] !== CHARACTER_PACKAGE_VERSION) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包版本不受支持。", {
      packageVersion: parsed["packageVersion"],
    });
  }
  const source = parsed["source"];
  if (!SOURCES.has(source as CharacterSource)) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包来源标注不合法。");
  }
  const character = parsed["character"];
  if (!isCharacterRecordShape(character)) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色数据 schema 校验失败。");
  }
  if (!Array.isArray(parsed["resources"])) {
    throw new CharacterStudioError("INVALID_PACKAGE", "角色包缺少资源清单。");
  }
  const resources = parsed["resources"].map(parseResource);
  return {
    format: CHARACTER_PACKAGE_FORMAT,
    packageVersion: CHARACTER_PACKAGE_VERSION,
    exportedAt:
      typeof parsed["exportedAt"] === "string" ? parsed["exportedAt"] : "",
    source: source as CharacterSource,
    character,
    resources,
  };
}

export function exportCharacterPackage(
  characterId: string,
  rawCtx: CharacterStudioContext,
): CharacterPackage {
  const character = getStudioCharacter(characterId, rawCtx);
  return {
    format: CHARACTER_PACKAGE_FORMAT,
    packageVersion: CHARACTER_PACKAGE_VERSION,
    exportedAt: new Date().toISOString(),
    source: character.identity.source,
    character: stripPrivateMetadata(character),
    resources: collectCharacterResources(character).map((resource) => ({
      ...resource,
    })),
  };
}

function mergeResources(
  manifest: readonly CharacterPackageResource[],
  derived: readonly CharacterResourceItem[],
): CharacterResourceItem[] {
  const map = new Map<string, CharacterResourceItem>();
  for (const resource of derived) map.set(`${resource.kind}:${resource.path}`, resource);
  for (const resource of manifest) {
    map.set(`${resource.kind}:${resource.path}`, resource);
  }
  return [...map.values()];
}

export async function importCharacterPackage(
  raw: unknown,
  rawCtx: CharacterStudioContext,
  options: CharacterPackageImportOptions = {},
): Promise<CharacterPackageImportResult> {
  const ctx = normalizeContext(rawCtx);
  if (!ctx.userId) {
    throw new CharacterStudioError("UNAUTHORIZED", "缺少 userId，不能导入角色包。");
  }
  if (ctx.permission === "read") {
    throw new CharacterStudioError("UNAUTHORIZED", "当前为只读权限。");
  }
  if (options.scope === "session" && !ctx.sessionId) {
    throw new CharacterStudioError("INVALID_ARGUMENT", "会话级导入需要 sessionId。");
  }
  const pkg = parseCharacterPackage(raw);
  const collection = loadStudioCollection();
  const ids = new Set(collection.characters.map((item) => item.identity.characterId));
  const desired =
    (options.characterId || pkg.character.identity.characterId || "imported").trim();
  const characterId = uniqueCharacterId(desired, ids);
  const now = nowIso(ctx.now);

  const imported: CharacterRecord = {
    ...pkg.character,
    identity: {
      ...pkg.character.identity,
      characterId,
      source: "imported",
      version: pkg.character.identity.version || "1.0.0",
      createdAt: now,
      updatedAt: now,
    },
    metadata: {
      ...pkg.character.metadata,
      revision: 1,
      origin: { provider: "user" },
      ownerId: ctx.userId,
      ...(options.scope === "session" ? { ownerSessionId: ctx.sessionId } : {}),
      personaVersion:
        pkg.character.metadata.personaVersion ||
        pkg.character.identity.version ||
        "1.0.0",
      importedFrom: pkg.source,
      importedAt: now,
    },
  };
  assertNoUnsafePackageContent(imported);

  const resources = mergeResources(
    pkg.resources,
    collectCharacterResources(imported),
  );
  const checks = await checkResources(resources, {
    ...(options.resourceExists ? { resourceExists: options.resourceExists } : {}),
    ...(options.trustedHosts ? { trustedHosts: options.trustedHosts } : {}),
  });
  assertResourcesValid(checks);

  saveStudioCollection(addCharacter(collection, imported, now));
  appendVersion(imported, {
    action: "import",
    changedBy: ctx.userId,
    changedAt: now,
    changedFields: ["identity", "profile", "persona", "appearance"],
    note: `导入来源 ${pkg.source}`,
  });

  const warnings: string[] = [];
  if (characterId !== desired) warnings.push("character-id-remapped");
  if (pkg.source === "official") warnings.push("official-source-downgraded-to-imported");
  for (const check of checks) {
    if (!check.valid && !check.resource.required) {
      warnings.push(`optional-resource-missing:${check.resource.id}`);
    }
  }
  return { character: imported, resources: checks, warnings };
}
