/**
 * 从 Phase 1 的 CharacterRecord 派生 `character_knowledge` 行。
 * ------------------------------------------------------------------
 * 这是「角色数据层 → 角色知识引擎」的桥：
 * - L1 profile：identity + profile（名字、别名、系列、年龄、生日、标签…）
 * - L2 lore：persona 的性格/语气/背景/喜好/口癖/行为规范 + knowledge.entries
 * - L3 world：persona.world + relationships（自由文本关系与结构化关系标签）
 *
 * 只做纯映射，不读写 localStorage。来源按角色来源推断，并允许调用方覆盖
 * knowledge.entries 的来源（旧版 lore notes 默认按 AI 生成处理）。
 */

import type { CharacterRecord } from "../types";
import {
  CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
  type CharacterKnowledgeItem,
  type CharacterKnowledgeLayer,
  type CharacterKnowledgeRecord,
  type CharacterKnowledgeSource,
} from "./types";

export interface DeriveCharacterKnowledgeOptions {
  /** 知识表版本；默认 1.0.0 */
  readonly knowledgeVersion?: string;
  /** knowledge.entries 的来源；默认 ai-generated（旧版资料笔记由 AI 生成） */
  readonly knowledgeEntrySource?: CharacterKnowledgeSource;
  /** 注入时钟（毫秒） */
  readonly now?: number;
}

interface ItemDraft {
  readonly id: string;
  readonly layer: CharacterKnowledgeLayer;
  readonly title: string;
  readonly content: string;
  readonly source: CharacterKnowledgeSource;
  readonly keywords?: readonly string[];
  readonly tags?: readonly string[];
}

function trimmed(value: string | undefined): string {
  return (value || "").trim();
}

function lines(rows: readonly (readonly [string, string | undefined])[]): string {
  return rows
    .filter(([, value]) => trimmed(value) !== "")
    .map(([label, value]) => `${label}：${trimmed(value)}`)
    .join("\n");
}

function sourceOf(character: CharacterRecord): CharacterKnowledgeSource {
  if (character.identity.source === "official") return "official";
  if (character.identity.source === "ai-assisted") return "ai-generated";
  return "user";
}

/** 纯映射：CharacterRecord → CharacterKnowledgeRecord。 */
export function deriveCharacterKnowledge(
  character: CharacterRecord,
  options: DeriveCharacterKnowledgeOptions = {},
): CharacterKnowledgeRecord {
  const now = options.now ?? Date.now();
  const baseSource = sourceOf(character);
  const updatedAt = character.identity.updatedAt || new Date(now).toISOString();
  const drafts: ItemDraft[] = [];

  const identity = character.identity;
  const profile = character.profile;
  const persona = character.persona;
  const relationships = character.relationships;

  const aliasText = (identity.aliases || []).map(trimmed).filter(Boolean).join("、");
  drafts.push({
    id: "profile-identity",
    layer: "profile",
    title: "基本身份",
    content: lines([
      ["名字", identity.name],
      ["别名", aliasText],
      ["来源", identity.source],
      ["角色版本", identity.version],
    ]),
    source: baseSource,
    keywords: [identity.name, ...(identity.aliases || [])].filter(Boolean),
  });

  const profileFacts = lines([
    ["一句话简介", profile.tagline],
    ["简介", profile.description],
    ["所属系列", profile.series],
    ["性别", profile.gender],
    ["年龄", profile.age],
    ["生日", profile.birthday],
    ["身高", profile.height],
    ["标签", (profile.tags || []).join("、")],
  ]);
  if (profileFacts) {
    drafts.push({
      id: "profile-facts",
      layer: "profile",
      title: "角色档案",
      content: profileFacts,
      source: baseSource,
      tags: profile.tags,
    });
  }

  const loreFacts: readonly (readonly [string, string, string | undefined])[] = [
    ["lore-personality", "性格", persona.personality],
    ["lore-tone", "语气与语言风格", persona.tone],
    ["lore-background", "背景故事", persona.background],
    ["lore-likes", "喜好与擅长", persona.likes],
    ["lore-first-person", "第一人称", persona.firstPerson],
    ["lore-catchphrases", "口癖", (persona.catchphrases || []).join("、")],
    ["lore-rules", "行为规范", (persona.rules || []).join("；")],
    ["lore-system-prompt", "角色提示词", persona.systemPrompt],
  ];
  for (const [id, title, value] of loreFacts) {
    const content = trimmed(value);
    if (!content) continue;
    drafts.push({ id, layer: "lore", title, content, source: baseSource });
  }

  const entrySource = options.knowledgeEntrySource ?? "ai-generated";
  for (const entry of character.knowledge.entries || []) {
    const content = trimmed(entry.content);
    if (!content) continue;
    drafts.push({
      id: `lore-entry-${entry.id}`,
      layer: "lore",
      title: entry.title,
      content,
      source: entrySource,
      tags: entry.tags,
    });
  }

  if (trimmed(persona.world)) {
    drafts.push({
      id: "world-setting",
      layer: "world",
      title: "世界观",
      content: trimmed(persona.world),
      source: baseSource,
    });
  }

  const relationLines = (relationships.items || [])
    .map((item) => {
      const target = trimmed(item.label) || item.targetCharacterId;
      return `${target}（${item.type}）${item.description ? `：${trimmed(item.description)}` : ""}`;
    })
    .filter(Boolean)
    .join("\n");
  const relationText = [trimmed(relationships.note), relationLines].filter(Boolean).join("\n");
  if (relationText) {
    drafts.push({
      id: "world-relationships",
      layer: "world",
      title: "重要关系",
      content: relationText,
      source: baseSource,
    });
  }

  const items: CharacterKnowledgeItem[] = drafts.map((draft) => ({
    id: draft.id,
    layer: draft.layer,
    title: draft.title,
    content: draft.content,
    source: draft.source,
    visibility: "public",
    updatedAt,
    ...(draft.keywords && draft.keywords.length > 0 ? { keywords: draft.keywords } : {}),
    ...(draft.tags && draft.tags.length > 0 ? { tags: draft.tags } : {}),
  }));

  return {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    characterId: identity.characterId,
    characterName: identity.name,
    personaVersion: trimmed(identity.version) || "1.0.0",
    knowledgeVersion: trimmed(options.knowledgeVersion) || "1.0.0",
    updatedAt,
    items,
  };
}
