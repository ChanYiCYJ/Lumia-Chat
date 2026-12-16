/**
 * Character Studio · AI 辅助创建草稿。
 * ------------------------------------------------------------------
 * 只产出草稿，不写 localStorage；用户显式 confirmed=true 后才 createCustomCharacter，
 * 且 identity.source 固定 ai-assisted、metadata.aiAssisted 保留，绝不标 official。
 */

import { normalizeContext } from "./access";
import { createCustomCharacter } from "./service";
import {
  CharacterStudioError,
  type CharacterAiCharacterDraft,
  type CharacterAiConfirmOptions,
  type CharacterAiDraftSuggestion,
  type CharacterStudioContext,
} from "./types";

export interface CharacterAiDraftInput {
  readonly name?: string;
  readonly prompt?: string;
  readonly series?: string;
  readonly tags?: readonly string[];
}

export function createAiCharacterDraft(
  input: CharacterAiDraftInput,
  rawCtx: CharacterStudioContext,
  suggestion: CharacterAiDraftSuggestion = {},
): CharacterAiCharacterDraft {
  const ctx = normalizeContext(rawCtx);
  if (!ctx.userId) {
    throw new CharacterStudioError("UNAUTHORIZED", "缺少 userId，不能创建 AI 草稿。");
  }
  const name = (input.name || "").trim() || "未命名角色";
  const prompt = (input.prompt || "").trim();
  const fields: string[] = ["identity.name"];
  const profile = {
    tagline: `AI 草拟的${name}`,
    description: prompt || `关于${name}的 AI 草稿，等待用户确认。`,
    ...(input.series ? { series: input.series } : {}),
    ...(input.tags ? { tags: input.tags } : {}),
    ...suggestion.profile,
  };
  fields.push("profile");
  const persona = {
    personality: prompt ? `围绕「${prompt}」展开的性格建议` : `${name}的性格建议`,
    tone: "自然、友好",
    background: prompt,
    ...suggestion.persona,
  };
  fields.push("persona");
  return {
    draftId: `ai-${ctx.now}-${Math.random().toString(36).slice(2, 8)}`,
    status: "ai-generated",
    confirmed: false,
    createdAt: new Date(ctx.now).toISOString(),
    name,
    profile,
    persona,
    source: "ai-assisted",
    fields,
    ...(suggestion.model ? { model: suggestion.model } : {}),
  };
}

export async function confirmAiCharacterDraft(
  draft: CharacterAiCharacterDraft,
  rawCtx: CharacterStudioContext,
  options: CharacterAiConfirmOptions,
) {
  if (!options.confirmed) {
    throw new CharacterStudioError(
      "AI_CONFIRMATION_REQUIRED",
      "AI 草稿必须由用户确认后才能落库。",
      { draftId: draft.draftId },
    );
  }
  if (draft.status !== "ai-generated" || draft.source !== "ai-assisted") {
    throw new CharacterStudioError("INVALID_ARGUMENT", "不是有效的 AI 草稿。");
  }
  const name = (options.name || draft.name).trim();
  const profile = { ...draft.profile, ...options.profile };
  const persona = { ...draft.persona, ...options.persona };
  return createCustomCharacter(
    {
      name,
      profile,
      persona,
      source: "ai-assisted",
      scope: options.scope,
      characterId: options.characterId,
      aiAssisted: {
        generatedAt: draft.createdAt,
        fields: draft.fields,
        ...(draft.model ? { model: draft.model } : {}),
      },
    },
    rawCtx,
  );
}
