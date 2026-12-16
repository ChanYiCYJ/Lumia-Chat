/**
 * Character Session Runtime · 默认端口
 * ------------------------------------------------------------------
 * 默认实现不直接依赖 Live2D UI：
 * - 有 modelLoader 注入时才真正准备模型；否则有模型资源也按 missing 降级为纯对话；
 * - live2dUpdater / rollbackModel 均为可选注入，默认 no-op；
 * - persona 构建复用 Phase 2 composePersonaPrompt；
 * - 角色解析使用 CharacterStore，保持重名/模糊匹配不擅自选择。
 */

import { loadCharacterKnowledge } from "../knowledge/store";
import { deriveCharacterKnowledge } from "../knowledge/derive";
import { composePersonaPrompt } from "../persona/compose";
import { loadCharacterCollection } from "../store";
import type { CharacterModelRef, CharacterRecord } from "../types";
import {
  CharacterRuntimePortError,
  type CharacterModelPrepareResult,
  type CharacterPersonaBuildResult,
  type CharacterRuntimePorts,
  type CharacterSwitchRequest,
  type RuntimeCharacterCandidate,
} from "./types";

export interface CharacterModelLoaderInput {
  readonly character: CharacterRecord;
  readonly model: CharacterModelRef;
  readonly sessionId: string;
}

export interface CharacterLive2DUpdateInput {
  readonly character: CharacterRecord;
  readonly model: CharacterModelPrepareResult;
  readonly sessionId: string;
}

export interface CharacterModelRollbackInput {
  readonly previous: CharacterRecord | null;
  readonly attempted: CharacterRecord | null;
  readonly sessionId: string;
  readonly reason: string;
}

export interface CharacterRuntimePortDeps {
  readonly modelLoader?: (input: CharacterModelLoaderInput) => Promise<void> | void;
  readonly live2dUpdater?: (input: CharacterLive2DUpdateInput) => Promise<void> | void;
  readonly rollbackModel?: (input: CharacterModelRollbackInput) => Promise<void> | void;
  readonly resolver?: (
    request: CharacterSwitchRequest,
  ) => Promise<CharacterRecord> | CharacterRecord;
  readonly profileValidator?: (character: CharacterRecord) => Promise<void> | void;
  readonly personaBuilder?: (
    character: CharacterRecord,
    context: { readonly sessionId: string },
  ) => Promise<CharacterPersonaBuildResult> | CharacterPersonaBuildResult;
}

function normalizeName(value: string | undefined): string {
  return (value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function toCandidates(characters: readonly CharacterRecord[]): RuntimeCharacterCandidate[] {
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

function defaultResolveCharacter(request: CharacterSwitchRequest): CharacterRecord {
  const characters = loadCharacterCollection()?.characters ?? [];
  if (characters.length === 0) {
    throw new CharacterRuntimePortError("NOT_FOUND", "本地没有任何角色数据。");
  }
  const id = (request.characterId || "").trim();
  if (id) {
    const found = characters.find((character) => character.identity.characterId === id);
    if (!found) throw new CharacterRuntimePortError("NOT_FOUND", `未找到角色：${id}`, { characterId: id });
    return found;
  }
  const name = normalizeName(request.characterName);
  if (!name) {
    throw new CharacterRuntimePortError(
      "INVALID_ARGUMENT",
      "需要提供 characterId 或 characterName。",
    );
  }
  const exact = characters.filter((character) => {
    const names = [character.identity.name, ...(character.identity.aliases || [])];
    return names.some((item) => normalizeName(item) === name);
  });
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new CharacterRuntimePortError("AMBIGUOUS", `名字「${request.characterName}」命中多个角色。`, {
      candidates: toCandidates(exact),
    });
  }
  const fuzzy = characters.filter((character) => {
    const names = [character.identity.name, ...(character.identity.aliases || [])];
    return names.some((item) => normalizeName(item).includes(name));
  });
  if (fuzzy.length > 0) {
    throw new CharacterRuntimePortError(
      "AMBIGUOUS",
      `「${request.characterName}」匹配不确定，请确认候选角色。`,
      { candidates: toCandidates(fuzzy) },
    );
  }
  throw new CharacterRuntimePortError("NOT_FOUND", `未找到角色：${request.characterName}`, {
    query: request.characterName,
  });
}

function defaultValidateProfile(character: CharacterRecord): void {
  if (!character.identity.characterId || !(character.identity.name || "").trim()) {
    throw new CharacterRuntimePortError("PROFILE_INVALID", "角色缺少 id 或名字。", {
      characterId: character.identity.characterId,
    });
  }
  if (!character.persona || typeof character.persona !== "object") {
    throw new CharacterRuntimePortError("PROFILE_INVALID", "角色人格数据缺失。", {
      characterId: character.identity.characterId,
    });
  }
  if (!Array.isArray(character.appearance?.models)) {
    throw new CharacterRuntimePortError("PROFILE_INVALID", "角色外观模型列表缺失。", {
      characterId: character.identity.characterId,
    });
  }
}

function defaultBuildPersona(
  character: CharacterRecord,
  context: { readonly sessionId: string },
): CharacterPersonaBuildResult {
  const knowledge =
    loadCharacterKnowledge(character.identity.characterId) ??
    deriveCharacterKnowledge(character);
  const composed = composePersonaPrompt({
    character,
    knowledge,
    userInput: "",
    includeSafety: false,
  });
  if (!composed.personaVersion) {
    throw new CharacterRuntimePortError("PERSONA_BUILD_FAILED", "人格版本为空。", {
      sessionId: context.sessionId,
      characterId: character.identity.characterId,
    });
  }
  return {
    personaVersion: composed.personaVersion,
    prompt: composed.layers.character,
  };
}

async function defaultPrepareModel(
  character: CharacterRecord,
  deps: CharacterRuntimePortDeps,
  context: { readonly sessionId: string; readonly personaVersion: string },
): Promise<CharacterModelPrepareResult> {
  const models = character.appearance?.models ?? [];
  const model =
    models.find((item) => item.modelId === character.appearance?.defaultModelId) ??
    models.find((item) => item.default) ??
    models[0] ??
    null;
  if (!model) {
    return { status: "missing", reason: "no-model" };
  }
  if (!deps.modelLoader) {
    return { status: "missing", reason: "model-runtime-unavailable" };
  }
  // loader 抛错由事务统一分类（网络错误会识别为 NETWORK_ERROR）。
  await deps.modelLoader({ character, model, sessionId: context.sessionId });
  return { status: "ready", modelId: model.modelId };
}

export function createDefaultCharacterRuntimePorts(
  deps: CharacterRuntimePortDeps = {},
): CharacterRuntimePorts {
  return {
    resolveCharacter: deps.resolver ?? defaultResolveCharacter,
    validateProfile: deps.profileValidator ?? defaultValidateProfile,
    buildPersona: deps.personaBuilder ?? defaultBuildPersona,
    prepareModel: (character, context) => defaultPrepareModel(character, deps, context),
    updateLive2D: async (character, model, context) => {
      if (deps.live2dUpdater) {
        await deps.live2dUpdater({
          character,
          model,
          sessionId: context.sessionId,
        });
      }
    },
    ...(deps.rollbackModel
      ? {
          rollbackModel: async (
            previous: CharacterRecord | null,
            attempted: CharacterRecord | null,
            context: { readonly sessionId: string; readonly reason: string },
          ) => {
            await deps.rollbackModel?.({
              previous,
              attempted,
              sessionId: context.sessionId,
              reason: context.reason,
            });
          },
        }
      : {}),
  };
}
