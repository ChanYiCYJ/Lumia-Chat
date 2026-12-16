/**
 * Character Studio · CRUD、版本与资源绑定服务。
 * 不依赖 UI；官方角色只读，私有角色按 owner/session 隔离。
 */

import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterCollectionRecord,
  type CharacterRecord,
} from "../types";
import {
  assertReadable,
  assertWrite,
  assertWritable,
  bumpVersion,
  canReadCharacter,
  changedCharacterFields,
  isModelSourceSafe,
  normalizeContext,
  nowIso,
  slugifyCharacterId,
  uniqueCharacterId,
} from "./access";
import {
  checkCharacterResources,
  modelSourcePath,
  validateResourcePath,
  assertResourcesValid,
} from "./resources";
import {
  addCharacter,
  appendVersion,
  findCharacterById,
  loadStudioCollection,
  removeCharacter,
  removeVersionRecords,
  replaceCharacter,
  saveStudioCollection,
  listVersionRecords,
  listVersionSummaries,
} from "./store";
import {
  CharacterStudioError,
  type CharacterAssetKind,
  type CharacterModelBindingInput,
  type CharacterRollbackTarget,
  type CharacterStudioContext,
  type CharacterStudioCopyOptions,
  type CharacterStudioCreateInput,
  type CharacterStudioUpdateInput,
  type CharacterVersionSummary,
} from "./types";

export interface CharacterStudioListOptions {
  readonly includeOfficial?: boolean;
}

export interface CharacterStudioUpdateResult {
  readonly character: CharacterRecord;
  readonly changedFields: readonly string[];
}

function defaultAppearance(): CharacterRecord["appearance"] {
  return { models: [] };
}

function defaultKnowledge(): CharacterRecord["knowledge"] {
  return { entries: [] };
}

function buildCreatedCharacter(
  input: CharacterStudioCreateInput,
  ctx: ReturnType<typeof normalizeContext>,
  characterId: string,
): CharacterRecord {
  const createdAt = nowIso(ctx.now);
  const version = (input.version || "1.0.0").trim() || "1.0.0";
  const personaVersion = (input.personaVersion || version).trim() || version;
  const source = input.source === "ai-assisted" ? "ai-assisted" : "custom";
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId,
      name: input.name.trim(),
      ...(input.aliases ? { aliases: input.aliases.map((item) => item.trim()).filter(Boolean) } : {}),
      source,
      version,
      createdAt,
      updatedAt: createdAt,
    },
    profile: input.profile ?? {},
    persona: input.persona ?? {},
    knowledge: input.knowledge ?? defaultKnowledge(),
    appearance: input.appearance ?? defaultAppearance(),
    voice: input.voice ?? {},
    relationships: input.relationships ?? {},
    metadata: {
      revision: 1,
      origin: { provider: "user" },
      ownerId: ctx.userId,
      ...(input.scope === "session" ? { ownerSessionId: ctx.sessionId } : {}),
      personaVersion,
      ...(input.aiAssisted ? { aiAssisted: input.aiAssisted } : {}),
      ...(input.derivedFrom ? { derivedFrom: input.derivedFrom } : {}),
    },
  };
}

function assertContextUser(ctx: ReturnType<typeof normalizeContext>): void {
  if (!ctx.userId) {
    throw new CharacterStudioError("UNAUTHORIZED", "缺少 userId。");
  }
}

async function assertResourceSafety(character: CharacterRecord): Promise<void> {
  const checks = await checkCharacterResources(character);
  assertResourcesValid(checks);
}

export function listStudioCharacters(
  rawCtx: CharacterStudioContext,
  options: CharacterStudioListOptions = {},
): readonly CharacterRecord[] {
  const ctx = normalizeContext(rawCtx);
  const includeOfficial = options.includeOfficial !== false;
  const collection = loadStudioCollection();
  return collection.characters.filter((character) => {
    if (character.identity.source === "official") return includeOfficial;
    return canReadCharacter(character, ctx);
  });
}

export function getStudioCharacter(
  characterId: string,
  rawCtx: CharacterStudioContext,
): CharacterRecord {
  const ctx = normalizeContext(rawCtx);
  const collection = loadStudioCollection();
  const character = findCharacterById(collection, (characterId || "").trim());
  if (!character) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在。", { characterId });
  }
  assertReadable(character, ctx);
  return character;
}

export async function createCustomCharacter(
  input: CharacterStudioCreateInput,
  rawCtx: CharacterStudioContext,
): Promise<CharacterRecord> {
  const ctx = normalizeContext(rawCtx);
  assertWrite(ctx);
  const name = (input.name || "").trim();
  if (!name) {
    throw new CharacterStudioError("INVALID_ARGUMENT", "角色名字不能为空。");
  }
  if (input.scope === "session" && !ctx.sessionId) {
    throw new CharacterStudioError("INVALID_ARGUMENT", "会话级角色需要 sessionId。");
  }
  if (input.source && input.source !== "custom" && input.source !== "ai-assisted") {
    throw new CharacterStudioError("INVALID_ARGUMENT", "只能创建 custom / ai-assisted 角色。");
  }
  const collection = loadStudioCollection();
  const ids = new Set(collection.characters.map((item) => item.identity.characterId));
  const desired = (input.characterId || slugifyCharacterId(name)).trim();
  const characterId = uniqueCharacterId(desired, ids);
  const character = buildCreatedCharacter(input, ctx, characterId);
  await assertResourceSafety(character);
  saveStudioCollection(addCharacter(collection, character, nowIso(ctx.now)));
  appendVersion(character, {
    action: "create",
    changedBy: ctx.userId,
    changedAt: nowIso(ctx.now),
    changedFields: ["identity", "profile", "persona", "appearance"],
  });
  return character;
}

export async function updateCustomCharacter(
  characterId: string,
  input: CharacterStudioUpdateInput,
  rawCtx: CharacterStudioContext,
): Promise<CharacterStudioUpdateResult> {
  const ctx = normalizeContext(rawCtx);
  assertContextUser(ctx);
  const collection = loadStudioCollection();
  const current = findCharacterById(collection, (characterId || "").trim());
  if (!current) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在。", { characterId });
  }
  assertWritable(current, ctx);
  if (
    input.expectedRevision !== undefined &&
    input.expectedRevision !== current.metadata.revision
  ) {
    throw new CharacterStudioError("VERSION_CONFLICT", "角色版本已变化，请刷新后重试。", {
      expected: input.expectedRevision,
      actual: current.metadata.revision,
    });
  }
  const now = nowIso(ctx.now);
  const identity = {
    ...current.identity,
    ...(input.identity?.name !== undefined
      ? { name: (input.identity.name || "").trim() }
      : {}),
    ...(input.identity?.aliases !== undefined
      ? { aliases: input.identity.aliases.map((item) => item.trim()).filter(Boolean) }
      : {}),
    version:
      (input.identity?.version || "").trim() || bumpVersion(current.identity.version),
    updatedAt: now,
  };
  if (!identity.name) {
    throw new CharacterStudioError("INVALID_ARGUMENT", "角色名字不能为空。");
  }
  const metadata = {
    ...current.metadata,
    revision: current.metadata.revision + 1,
    origin: { ...current.metadata.origin, provider: "user" as const },
    personaVersion:
      (input.personaVersion || "").trim() ||
      (input.persona
        ? bumpVersion(current.metadata.personaVersion || current.identity.version)
        : current.metadata.personaVersion || current.identity.version),
  };
  const next: CharacterRecord = {
    ...current,
    identity,
    profile: input.profile ?? current.profile,
    persona: input.persona ?? current.persona,
    knowledge: input.knowledge ?? current.knowledge,
    appearance: input.appearance ?? current.appearance,
    voice: input.voice ?? current.voice,
    relationships: input.relationships ?? current.relationships,
    metadata,
  };
  await assertResourceSafety(next);
  const changedFields = changedCharacterFields(current, next);
  saveStudioCollection(replaceCharacter(collection, next, now));
  appendVersion(next, {
    action: "update",
    changedBy: ctx.userId,
    changedAt: now,
    changedFields,
    ...(input.changeNote ? { note: input.changeNote } : {}),
  });
  return { character: next, changedFields };
}

export async function copyCharacter(
  characterId: string,
  rawCtx: CharacterStudioContext,
  options: CharacterStudioCopyOptions = {},
): Promise<CharacterRecord> {
  const ctx = normalizeContext(rawCtx);
  assertWrite(ctx);
  const collection = loadStudioCollection();
  const source = findCharacterById(collection, (characterId || "").trim());
  if (!source) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在。", { characterId });
  }
  assertReadable(source, ctx);
  const ids = new Set(collection.characters.map((item) => item.identity.characterId));
  const desired = (options.characterId || `${source.identity.characterId}-copy`).trim();
  const nextId = uniqueCharacterId(desired, ids);
  const now = nowIso(ctx.now);
  const copy: CharacterRecord = {
    ...source,
    identity: {
      ...source.identity,
      characterId: nextId,
      name: (options.name || `${source.identity.name}（副本）`).trim(),
      source: "custom",
      version: "1.0.0",
      createdAt: now,
      updatedAt: now,
    },
    metadata: {
      revision: 1,
      origin: { provider: "user" },
      ownerId: ctx.userId,
      personaVersion: "1.0.0",
      derivedFrom: source.identity.characterId,
    },
  };
  await assertResourceSafety(copy);
  saveStudioCollection(addCharacter(collection, copy, now));
  appendVersion(copy, {
    action: "copy",
    changedBy: ctx.userId,
    changedAt: now,
    changedFields: ["identity", "profile", "persona", "appearance"],
  });
  return copy;
}

export function deleteCustomCharacter(
  characterId: string,
  rawCtx: CharacterStudioContext,
): boolean {
  const ctx = normalizeContext(rawCtx);
  assertContextUser(ctx);
  const collection = loadStudioCollection();
  const character = findCharacterById(collection, (characterId || "").trim());
  if (!character) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在。", { characterId });
  }
  assertWritable(character, ctx);
  saveStudioCollection(removeCharacter(collection, character.identity.characterId, nowIso(ctx.now)));
  removeVersionRecords(character.identity.characterId);
  return true;
}

export function listCharacterVersions(
  characterId: string,
  rawCtx: CharacterStudioContext,
): readonly CharacterVersionSummary[] {
  const ctx = normalizeContext(rawCtx);
  const character = getStudioCharacter(characterId, ctx);
  return listVersionSummaries(character.identity.characterId);
}

export interface CharacterRollbackResult {
  readonly character: CharacterRecord;
  readonly restoredFrom: number;
  readonly changedFields: readonly string[];
}

export function rollbackCharacter(
  characterId: string,
  rawCtx: CharacterStudioContext,
  target: CharacterRollbackTarget | "previous" = "previous",
): CharacterRollbackResult {
  const ctx = normalizeContext(rawCtx);
  assertContextUser(ctx);
  const collection = loadStudioCollection();
  const current = findCharacterById(collection, (characterId || "").trim());
  if (!current) {
    throw new CharacterStudioError("NOT_FOUND", "角色不存在。", { characterId });
  }
  assertWritable(current, ctx);
  const history = listVersionRecords(current.identity.characterId);
  let targetRecord = null;
  if (target === "previous") {
    targetRecord = history.length >= 2 ? history[history.length - 2] : null;
  } else {
    targetRecord =
      history.find(
        (record) =>
          (target.version !== undefined && record.version === target.version) ||
          (target.revision !== undefined && record.revision === target.revision),
      ) ?? null;
  }
  if (!targetRecord) {
    throw new CharacterStudioError("NO_DATA", "没有可回滚的历史版本。", { characterId });
  }
  const now = nowIso(ctx.now);
  const restored: CharacterRecord = {
    ...targetRecord.snapshot,
    identity: {
      ...targetRecord.snapshot.identity,
      characterId: current.identity.characterId,
      source: current.identity.source,
      createdAt: current.identity.createdAt,
      updatedAt: now,
    },
    metadata: {
      ...targetRecord.snapshot.metadata,
      revision: current.metadata.revision + 1,
      ownerId: current.metadata.ownerId,
      ...(current.metadata.ownerSessionId
        ? { ownerSessionId: current.metadata.ownerSessionId }
        : {}),
      origin: current.metadata.origin,
      personaVersion: targetRecord.personaVersion,
      ...(current.metadata.importedFrom
        ? { importedFrom: current.metadata.importedFrom }
        : {}),
      ...(current.metadata.importedAt ? { importedAt: current.metadata.importedAt } : {}),
    },
  };
  const changedFields = changedCharacterFields(current, restored);
  saveStudioCollection(replaceCharacter(collection, restored, now));
  appendVersion(restored, {
    action: "rollback",
    changedBy: ctx.userId,
    changedAt: now,
    changedFields,
    note: `回滚到版本 ${targetRecord.version}`,
  });
  return { character: restored, restoredFrom: targetRecord.version, changedFields };
}

export async function bindCharacterModel(
  characterId: string,
  input: CharacterModelBindingInput,
  rawCtx: CharacterStudioContext,
): Promise<CharacterStudioUpdateResult> {
  const model = input.model;
  if (!model || !model.modelId || !isModelSourceSafe(model)) {
    throw new CharacterStudioError("INVALID_ARGUMENT", "模型引用不合法。");
  }
  const pathResult = validateResourcePath(modelSourcePath(model));
  if (!pathResult.valid) {
    throw new CharacterStudioError("UNTRUSTED_PATH", "模型资源路径不可信。", {
      reason: pathResult.reason,
    });
  }
  const current = getStudioCharacter(characterId, rawCtx);
  const models = current.appearance.models.filter(
    (item) => item.modelId !== model.modelId,
  );
  return updateCustomCharacter(
    characterId,
    { appearance: { ...current.appearance, models: [...models, model] } },
    rawCtx,
  );
}

export async function unbindCharacterModel(
  characterId: string,
  modelId: string,
  rawCtx: CharacterStudioContext,
): Promise<CharacterStudioUpdateResult> {
  const current = getStudioCharacter(characterId, rawCtx);
  const models = current.appearance.models.filter(
    (item) => item.modelId !== (modelId || "").trim(),
  );
  if (models.length === current.appearance.models.length) {
    throw new CharacterStudioError("NOT_FOUND", "角色未绑定该模型。", { modelId });
  }
  return updateCustomCharacter(
    characterId,
    { appearance: { ...current.appearance, models } },
    rawCtx,
  );
}

export async function bindCharacterAsset(
  characterId: string,
  kind: CharacterAssetKind["kind"],
  path: string,
  rawCtx: CharacterStudioContext,
): Promise<CharacterStudioUpdateResult> {
  const pathResult = validateResourcePath(path);
  if (!pathResult.valid) {
    throw new CharacterStudioError("UNTRUSTED_PATH", "资源路径不可信。", {
      reason: pathResult.reason,
    });
  }
  const current = getStudioCharacter(characterId, rawCtx);
  if (kind === "avatar") {
    return updateCustomCharacter(
      characterId,
      { profile: { ...current.profile, avatarUrl: path } },
      rawCtx,
    );
  }
  if (kind === "portrait") {
    return updateCustomCharacter(
      characterId,
      { profile: { ...current.profile, portraitUrl: path } },
      rawCtx,
    );
  }
  return updateCustomCharacter(
    characterId,
    { appearance: { ...current.appearance, backgroundUrl: path } },
    rawCtx,
  );
}

export function studioCollectionForTests(): CharacterCollectionRecord {
  return loadStudioCollection();
}
