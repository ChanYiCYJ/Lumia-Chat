/**
 * Persona Engine · 类型（Phase 2）
 * ------------------------------------------------------------------
 * 目标：在不新建第二套 Agent 的前提下，把现有 prompt 装配拆成四层：
 *   SYSTEM（Lumia 全局规则/工具/安全）
 *   CHARACTER（身份/性格/语言风格/行为规范/知识边界）
 *   SESSION（会话状态/关系状态/会话记忆）
 *   USER（当前输入 + 本轮显式指令）
 *
 * 切换角色只替换 CHARACTER 段；SYSTEM 段在各角色之间保持稳定，工具说明不会丢失。
 */

import type { SkillContext } from "../../skills/util";
import type { CharacterRecord } from "../types";
import type { CharacterKnowledgeRecord } from "../knowledge/types";

export type PersonaPromptLayer = "system" | "character" | "session" | "user";

/** 字段最终来自哪里：用户覆盖 > 角色设定 > 默认 */
export type PersonaFieldSource = "override" | "character" | "default";

export type PersonaFieldName =
  | "personality"
  | "tone"
  | "languageStyle"
  | "behaviorRules"
  | "knowledgeBoundary"
  | "firstPerson";

/** 用户可覆盖的角色人格字段（只覆盖字段，不改角色身份/版本）。 */
export interface CharacterPersonaOverrideFields {
  readonly personality?: string;
  readonly tone?: string;
  readonly languageStyle?: string;
  readonly behaviorRules?: readonly string[];
  readonly knowledgeBoundary?: string;
  readonly firstPerson?: string;
}

/**
 * 用户覆盖。`personaVersion` 必须与角色当前人格版本一致才会生效，
 * 避免角色升级后旧覆盖继续污染新人格（旧覆盖保留，不自动删除）。
 */
export interface CharacterPersonaOverride {
  readonly characterId: string;
  readonly personaVersion: string;
  readonly updatedAt?: string;
  readonly fields: CharacterPersonaOverrideFields;
}

export type PersonaWarningCode =
  | "override-character-mismatch"
  | "override-version-mismatch"
  | "override-empty";

export interface PersonaWarning {
  readonly code: PersonaWarningCode;
  readonly message: string;
}

export interface ResolvedPersona {
  readonly characterId: string | null;
  readonly name: string;
  /** 角色人格版本（当前取 CharacterRecord.identity.version） */
  readonly personaVersion: string;
  readonly personality: string;
  readonly tone: string;
  readonly languageStyle: string;
  readonly behaviorRules: readonly string[];
  readonly knowledgeBoundary: string;
  readonly firstPerson: string;
  /** 每个字段的最终来源，便于测试优先级与排查 */
  readonly fieldSources: Readonly<Record<PersonaFieldName, PersonaFieldSource>>;
  readonly appliedOverride: boolean;
  readonly warnings: readonly PersonaWarning[];
}

/** 会话层输入；与现有 SkillContext 的 memory/summary 可同时使用（自动去重）。 */
export interface PersonaSessionInput {
  readonly sessionId?: string;
  readonly state?: string;
  readonly relationship?: string;
  readonly memory?: string;
}

export interface ComposePersonaInput {
  readonly character?: CharacterRecord | null;
  /** 角色知识行：只用于生成“知识边界”，不把全文塞进人格段 */
  readonly knowledge?: CharacterKnowledgeRecord | null;
  readonly override?: CharacterPersonaOverride | null;
  /** 复用现有 skills 装配所需的上下文（knowledge/memory/tools/...） */
  readonly skillContext?: SkillContext;
  readonly session?: PersonaSessionInput;
  readonly userInput: string;
  /** 用户本轮显式指令：优先级高于角色设定，低于安全规则 */
  readonly userInstructions?: string;
  /** 是否注入安全/优先级段；默认 true */
  readonly includeSafety?: boolean;
}

export type PersonaSectionSource = "global" | "character" | "override" | "session" | "input";

export interface PersonaPromptSection {
  readonly id: string;
  readonly layer: PersonaPromptLayer;
  readonly text: string;
  readonly source: PersonaSectionSource;
}

export interface ComposePersonaResult {
  readonly layers: Readonly<Record<PersonaPromptLayer, string>>;
  readonly sections: readonly PersonaPromptSection[];
  /** 送模型的 system：SYSTEM + CHARACTER + SESSION（顺序稳定，便于 prompt cache） */
  readonly systemPrompt: string;
  /** 用户消息：本轮显式指令 + 当前输入 */
  readonly userMessage: string;
  readonly characterId: string | null;
  readonly personaVersion: string;
  readonly resolved: ResolvedPersona;
  /** 因文本重复被丢弃的段 id */
  readonly dedupedSectionIds: readonly string[];
  readonly warnings: readonly string[];
}
