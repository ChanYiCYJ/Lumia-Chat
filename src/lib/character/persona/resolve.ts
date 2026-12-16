/**
 * Persona Engine · 字段解析与优先级
 * ------------------------------------------------------------------
 * 优先级（从高到低）：
 *   安全规则（SYSTEM 段，永远不可被覆盖）
 *   > 用户显式指令（USER 段；与角色设定冲突时以用户为准）
 *   > 用户字段覆盖（CharacterPersonaOverride，版本匹配才生效）
 *   > 角色设定（CharacterRecord.persona）
 *   > 默认值
 *
 * 本文件只做纯函数解析，不写存储；覆盖的持久化见 store.ts。
 */

import type { CharacterRecord } from "../types";
import { buildCharacterKnowledgeBoundary } from "../knowledge/boundary";
import type { CharacterKnowledgeRecord } from "../knowledge/types";
import type {
  CharacterPersonaOverride,
  PersonaFieldName,
  PersonaFieldSource,
  PersonaWarning,
  ResolvedPersona,
} from "./types";

export const PERSONA_DEFAULTS = {
  personality: "友好、自然、可靠，尊重用户",
  tone: "温和、简洁，不过度表演",
  languageStyle: "使用与用户相同的语言；口语自然，避免机械的书面报告腔。",
  behaviorRules: ["不清楚或没有资料时直接说明不知道，不编造角色设定。"],
  knowledgeBoundary:
    "仅依据角色设定与已提供的角色知识回答；没有命中或未覆盖的内容，明确说明不了解，不要编造。",
  firstPerson: "我",
} as const;

function clean(value: string | undefined): string {
  return (value || "").trim();
}

function normalizeRules(value: readonly string[] | undefined): string[] {
  return (value || []).map((item) => item.trim()).filter(Boolean);
}

function pick(
  value: string,
  fallback: string,
  source: PersonaFieldSource,
): { value: string; source: PersonaFieldSource } {
  return value ? { value, source } : { value: fallback, source: "default" };
}

function pickRules(
  value: readonly string[],
  fallback: readonly string[],
  source: PersonaFieldSource,
): { value: readonly string[]; source: PersonaFieldSource } {
  return value.length > 0 ? { value, source } : { value: fallback, source: "default" };
}

function hasOverrideFields(override: CharacterPersonaOverride): boolean {
  const fields = override.fields;
  return (
    clean(fields.personality) !== "" ||
    clean(fields.tone) !== "" ||
    clean(fields.languageStyle) !== "" ||
    normalizeRules(fields.behaviorRules).length > 0 ||
    clean(fields.knowledgeBoundary) !== "" ||
    clean(fields.firstPerson) !== ""
  );
}

/**
 * 解析角色人格：应用默认值、角色设定与（版本匹配的）用户覆盖。
 * 无角色时返回默认人格，`characterId` 为 null。
 */
export function resolvePersona(
  character: CharacterRecord | null | undefined,
  override?: CharacterPersonaOverride | null,
  knowledge?: CharacterKnowledgeRecord | null,
): ResolvedPersona {
  const warnings: PersonaWarning[] = [];
  const fieldSources: Record<PersonaFieldName, PersonaFieldSource> = {
    personality: "default",
    tone: "default",
    languageStyle: "default",
    behaviorRules: "default",
    knowledgeBoundary: "default",
    firstPerson: "default",
  };

  if (!character) {
    return {
      characterId: null,
      name: "",
      personaVersion: "",
      personality: PERSONA_DEFAULTS.personality,
      tone: PERSONA_DEFAULTS.tone,
      languageStyle: PERSONA_DEFAULTS.languageStyle,
      behaviorRules: [...PERSONA_DEFAULTS.behaviorRules],
      knowledgeBoundary: PERSONA_DEFAULTS.knowledgeBoundary,
      firstPerson: PERSONA_DEFAULTS.firstPerson,
      fieldSources,
      appliedOverride: false,
      warnings,
    };
  }

  const personaVersion = clean(character.identity.version) || "1.0.0";
  const persona = character.persona;

  let personality = pick(clean(persona.personality), PERSONA_DEFAULTS.personality, "character");
  let tone = pick(clean(persona.tone), PERSONA_DEFAULTS.tone, "character");
  let languageStyle = pick("", PERSONA_DEFAULTS.languageStyle, "default");
  let behaviorRules = pickRules(
    normalizeRules(persona.rules),
    PERSONA_DEFAULTS.behaviorRules,
    "character",
  );
  const hasKnowledge = Boolean(knowledge && knowledge.items.length > 0);
  let knowledgeBoundary = pick(
    hasKnowledge && knowledge ? buildCharacterKnowledgeBoundary(knowledge) : "",
    PERSONA_DEFAULTS.knowledgeBoundary,
    hasKnowledge ? "character" : "default",
  );
  let firstPerson = pick(clean(persona.firstPerson), PERSONA_DEFAULTS.firstPerson, "character");

  let appliedOverride = false;
  if (override) {
    if (clean(override.characterId) !== character.identity.characterId) {
      warnings.push({
        code: "override-character-mismatch",
        message: "用户覆盖属于其他角色，已忽略",
      });
    } else if (clean(override.personaVersion) !== personaVersion) {
      warnings.push({
        code: "override-version-mismatch",
        message: `用户覆盖基于 ${override.personaVersion || "(空)"}，当前人格版本 ${personaVersion}，已忽略`,
      });
    } else if (!hasOverrideFields(override)) {
      warnings.push({ code: "override-empty", message: "用户覆盖没有可应用字段" });
    } else {
      const fields = override.fields;
      if (clean(fields.personality)) {
        personality = { value: clean(fields.personality), source: "override" };
        appliedOverride = true;
      }
      if (clean(fields.tone)) {
        tone = { value: clean(fields.tone), source: "override" };
        appliedOverride = true;
      }
      if (clean(fields.languageStyle)) {
        languageStyle = { value: clean(fields.languageStyle), source: "override" };
        appliedOverride = true;
      }
      const rules = normalizeRules(fields.behaviorRules);
      if (rules.length > 0) {
        behaviorRules = { value: rules, source: "override" };
        appliedOverride = true;
      }
      if (clean(fields.knowledgeBoundary)) {
        knowledgeBoundary = { value: clean(fields.knowledgeBoundary), source: "override" };
        appliedOverride = true;
      }
      if (clean(fields.firstPerson)) {
        firstPerson = { value: clean(fields.firstPerson), source: "override" };
        appliedOverride = true;
      }
    }
  }

  fieldSources.personality = personality.source;
  fieldSources.tone = tone.source;
  fieldSources.languageStyle = languageStyle.source;
  fieldSources.behaviorRules = behaviorRules.source;
  fieldSources.knowledgeBoundary = knowledgeBoundary.source;
  fieldSources.firstPerson = firstPerson.source;

  return {
    characterId: character.identity.characterId,
    name: clean(character.identity.name),
    personaVersion,
    personality: personality.value,
    tone: tone.value,
    languageStyle: languageStyle.value,
    behaviorRules: [...behaviorRules.value],
    knowledgeBoundary: knowledgeBoundary.value,
    firstPerson: firstPerson.value,
    fieldSources,
    appliedOverride,
    warnings,
  };
}
