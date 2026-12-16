/**
 * Character Studio · 编辑草稿与角色记录的互转（纯函数）。
 * ------------------------------------------------------------------
 * 只做表单值 ↔ CharacterRecord 字段的映射与校验，不读写存储、不调服务。
 * 空字符串一律视为「不填写」，不会写入 undefined 以外的脏值；
 * 表情/动作映射落 `voice.emotionMotions`（emotion → expression 或 motion 名）。
 */

import type {
  CharacterGender,
  CharacterKnowledgeEntry,
  CharacterModelRef,
  CharacterModelSource,
  CharacterRecord,
  CharacterTtsSource,
  CharacterVoiceVolume,
} from "./character/types";
import {
  CHARACTER_EMOTIONS,
  type CharacterEmotion,
} from "./character/expression";
import type {
  CharacterStudioCreateInput,
  CharacterStudioUpdateInput,
} from "./character/studio";

export const STUDIO_EMOTION_LABELS: Record<CharacterEmotion, string> = {
  neutral: "平静",
  happy: "开心",
  sad: "难过",
  angry: "生气",
  surprised: "惊讶",
  shy: "害羞",
  thinking: "思考",
};

export const STUDIO_MODEL_SOURCE_TYPES = [
  { value: "bestdori", label: "Bestdori 模型名" },
  { value: "url", label: "model.json 网址" },
  { value: "local", label: "站内本地路径" },
] as const;

export type StudioModelSourceType = (typeof STUDIO_MODEL_SOURCE_TYPES)[number]["value"];

export interface StudioModelDraft {
  modelId: string;
  label: string;
  costume: string;
  sourceType: StudioModelSourceType;
  sourceValue: string;
  isDefault: boolean;
}

export interface StudioKnowledgeDraft {
  id: string;
  title: string;
  content: string;
  tags: string;
}

export interface StudioVoiceDraft {
  enabled: boolean;
  ttsSource: "" | CharacterTtsSource;
  voiceId: string;
  ttsVoice: string;
  ttsTemplate: string;
  volume: "" | CharacterVoiceVolume;
  speed: string;
}

export interface StudioEmotionDraft {
  expression: string;
}

export interface CharacterEditorDraft {
  name: string;
  aliases: string;
  tagline: string;
  description: string;
  series: string;
  gender: "" | CharacterGender;
  age: string;
  birthday: string;
  height: string;
  tags: string;
  avatarUrl: string;
  portraitUrl: string;
  backgroundUrl: string;
  models: StudioModelDraft[];
  systemPrompt: string;
  personality: string;
  tone: string;
  world: string;
  background: string;
  likes: string;
  firstPerson: string;
  catchphrases: string;
  rules: string;
  knowledge: StudioKnowledgeDraft[];
  allowWebLookup: boolean;
  emotions: Record<CharacterEmotion, StudioEmotionDraft>;
  voice: StudioVoiceDraft;
}

function emptyEmotions(): Record<CharacterEmotion, StudioEmotionDraft> {
  const result = {} as Record<CharacterEmotion, StudioEmotionDraft>;
  for (const emotion of CHARACTER_EMOTIONS) result[emotion] = { expression: "" };
  return result;
}

export function emptyStudioDraft(): CharacterEditorDraft {
  return {
    name: "",
    aliases: "",
    tagline: "",
    description: "",
    series: "",
    gender: "",
    age: "",
    birthday: "",
    height: "",
    tags: "",
    avatarUrl: "",
    portraitUrl: "",
    backgroundUrl: "",
    models: [],
    systemPrompt: "",
    personality: "",
    tone: "",
    world: "",
    background: "",
    likes: "",
    firstPerson: "",
    catchphrases: "",
    rules: "",
    knowledge: [],
    allowWebLookup: false,
    emotions: emptyEmotions(),
    voice: {
      enabled: false,
      ttsSource: "",
      voiceId: "",
      ttsVoice: "",
      ttsTemplate: "",
      volume: "",
      speed: "",
    },
  };
}

function joinList(value?: readonly string[]): string {
  return (value ?? []).join("\n");
}

function joinTags(value?: readonly string[]): string {
  return (value ?? []).join("、");
}

function joinAliases(value?: readonly string[]): string {
  return (value ?? []).join("、");
}

function sourceToDraft(model: CharacterModelRef): StudioModelDraft {
  const source = model.source;
  return {
    modelId: model.modelId,
    label: model.label ?? "",
    costume: model.costume ?? "",
    sourceType: source.type,
    sourceValue:
      source.type === "bestdori"
        ? source.modelName
        : source.type === "url"
          ? source.url
          : source.path,
    isDefault: model.default === true,
  };
}

export function draftFromCharacter(
  character: CharacterRecord | null,
): CharacterEditorDraft {
  if (!character) return emptyStudioDraft();
  const draft = emptyStudioDraft();
  const profile = character.profile;
  const persona = character.persona;
  const knowledge = character.knowledge;
  const voice = character.voice;
  const emotionMotions = voice.emotionMotions ?? {};

  return {
    ...draft,
    name: character.identity.name,
    aliases: joinAliases(character.identity.aliases),
    tagline: profile.tagline ?? "",
    description: profile.description ?? "",
    series: profile.series ?? "",
    gender: profile.gender ?? "",
    age: profile.age ?? "",
    birthday: profile.birthday ?? "",
    height: profile.height ?? "",
    tags: joinTags(profile.tags),
    avatarUrl: profile.avatarUrl ?? "",
    portraitUrl: profile.portraitUrl ?? "",
    backgroundUrl: character.appearance.backgroundUrl ?? "",
    models: character.appearance.models.map((model) => ({
      ...sourceToDraft(model),
      isDefault:
        model.modelId === character.appearance.defaultModelId ||
        model.default === true,
    })),
    systemPrompt: persona.systemPrompt ?? "",
    personality: persona.personality ?? "",
    tone: persona.tone ?? "",
    world: persona.world ?? "",
    background: persona.background ?? "",
    likes: persona.likes ?? "",
    firstPerson: persona.firstPerson ?? "",
    catchphrases: joinList(persona.catchphrases),
    rules: joinList(persona.rules),
    knowledge: (knowledge.entries ?? []).map((entry) => ({
      id: entry.id,
      title: entry.title,
      content: entry.content,
      tags: joinTags(entry.tags),
    })),
    allowWebLookup: knowledge.allowWebLookup === true,
    emotions: CHARACTER_EMOTIONS.reduce(
      (result, emotion) => {
        result[emotion] = { expression: emotionMotions[emotion] ?? "" };
        return result;
      },
      {} as Record<CharacterEmotion, StudioEmotionDraft>,
    ),
    voice: {
      enabled: voice.enabled === true,
      ttsSource: voice.ttsSource ?? "",
      voiceId: voice.voiceId ?? "",
      ttsVoice: voice.ttsVoice ?? "",
      ttsTemplate: voice.ttsTemplate ?? "",
      volume: voice.volume ?? "",
      speed: typeof voice.speed === "number" ? String(voice.speed) : "",
    },
  };
}

/** 逗号/顿号/换行分隔的标签统一拆成数组。 */
export function splitTokens(value: string): string[] {
  return value
    .split(/[,，、\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 换行分隔的多行文本（示例句、规则）。 */
export function splitLines(value: string): string[] {
  return value
    .split(/\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function text(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function buildModelSource(
  model: StudioModelDraft,
): CharacterModelSource | null {
  const value = model.sourceValue.trim();
  if (!value) return null;
  if (model.sourceType === "bestdori") {
    return { type: "bestdori", modelName: value };
  }
  if (model.sourceType === "url") return { type: "url", url: value };
  return { type: "local", path: value };
}

function buildModels(draft: CharacterEditorDraft): CharacterModelRef[] {
  const models: CharacterModelRef[] = [];
  for (const item of draft.models) {
    const source = buildModelSource(item);
    if (!source) continue;
    const modelId = text(item.modelId) || item.sourceValue.trim();
    models.push({
      modelId,
      ...(text(item.label) ? { label: item.label.trim() } : {}),
      ...(text(item.costume) ? { costume: item.costume.trim() } : {}),
      source,
      ...(item.isDefault ? { default: true } : {}),
    });
  }
  return models;
}

export function validateStudioDraft(
  draft: CharacterEditorDraft,
): string | null {
  if (!draft.name.trim()) return "角色名称不能为空。";
  for (const [index, model] of draft.models.entries()) {
    if (!model.sourceValue.trim()) {
      return `第 ${index + 1} 个模型还没填模型来源。`;
    }
    if (model.sourceType === "bestdori" && !/^[A-Za-z0-9_-]+$/.test(model.sourceValue.trim())) {
      return `第 ${index + 1} 个模型的 Bestdori 模型名只能包含字母、数字、下划线和短横线。`;
    }
  }
  const seen = new Set<string>();
  for (const model of draft.models) {
    const id = (model.modelId.trim() || model.sourceValue.trim()).toLowerCase();
    if (seen.has(id)) return `模型 id「${id}」重复，请改成唯一值。`;
    seen.add(id);
  }
  for (const item of draft.knowledge) {
    const filled = item.title.trim() || item.content.trim();
    if (!filled) continue;
    if (!item.title.trim()) return "知识条目需要标题。";
    if (!item.content.trim()) return "知识条目需要内容。";
  }
  if (draft.voice.speed.trim() && optionalNumber(draft.voice.speed) === undefined) {
    return "语速需要填数字（默认 1）。";
  }
  return null;
}

function buildProfile(draft: CharacterEditorDraft) {
  const tags = splitTokens(draft.tags);
  return {
    ...(text(draft.tagline) ? { tagline: draft.tagline.trim() } : {}),
    ...(text(draft.description) ? { description: draft.description.trim() } : {}),
    ...(text(draft.series) ? { series: draft.series.trim() } : {}),
    ...(draft.gender ? { gender: draft.gender } : {}),
    ...(text(draft.age) ? { age: draft.age.trim() } : {}),
    ...(text(draft.birthday) ? { birthday: draft.birthday.trim() } : {}),
    ...(text(draft.height) ? { height: draft.height.trim() } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(text(draft.avatarUrl) ? { avatarUrl: draft.avatarUrl.trim() } : {}),
    ...(text(draft.portraitUrl) ? { portraitUrl: draft.portraitUrl.trim() } : {}),
  };
}

function buildPersona(draft: CharacterEditorDraft) {
  const catchphrases = splitLines(draft.catchphrases);
  const rules = splitLines(draft.rules);
  return {
    ...(text(draft.systemPrompt) ? { systemPrompt: draft.systemPrompt.trim() } : {}),
    ...(text(draft.world) ? { world: draft.world.trim() } : {}),
    ...(text(draft.personality) ? { personality: draft.personality.trim() } : {}),
    ...(text(draft.tone) ? { tone: draft.tone.trim() } : {}),
    ...(text(draft.background) ? { background: draft.background.trim() } : {}),
    ...(text(draft.likes) ? { likes: draft.likes.trim() } : {}),
    ...(text(draft.firstPerson) ? { firstPerson: draft.firstPerson.trim() } : {}),
    ...(catchphrases.length > 0 ? { catchphrases } : {}),
    ...(rules.length > 0 ? { rules } : {}),
  };
}

function buildKnowledge(draft: CharacterEditorDraft) {
  const entries: CharacterKnowledgeEntry[] = [];
  for (const [index, item] of draft.knowledge.entries()) {
    const title = item.title.trim();
    const content = item.content.trim();
    if (!title && !content) continue;
    const tags = splitTokens(item.tags);
    entries.push({
      id: item.id.trim() || `kb-${index + 1}`,
      title,
      content,
      ...(tags.length > 0 ? { tags } : {}),
    });
  }
  return {
    ...(entries.length > 0 ? { entries } : {}),
    allowWebLookup: draft.allowWebLookup,
  };
}

function buildEmotionMotions(draft: CharacterEditorDraft): Record<string, string> {
  const map: Record<string, string> = {};
  for (const emotion of CHARACTER_EMOTIONS) {
    const value = draft.emotions[emotion]?.expression.trim();
    if (value) map[emotion] = value;
  }
  return map;
}

function buildVoice(draft: CharacterEditorDraft) {
  const speed = optionalNumber(draft.voice.speed);
  const emotionMotions = buildEmotionMotions(draft);
  return {
    enabled: draft.voice.enabled,
    ...(draft.voice.ttsSource ? { ttsSource: draft.voice.ttsSource } : {}),
    ...(text(draft.voice.voiceId) ? { voiceId: draft.voice.voiceId.trim() } : {}),
    ...(text(draft.voice.ttsVoice) ? { ttsVoice: draft.voice.ttsVoice.trim() } : {}),
    ...(text(draft.voice.ttsTemplate)
      ? { ttsTemplate: draft.voice.ttsTemplate.trim() }
      : {}),
    ...(draft.voice.volume ? { volume: draft.voice.volume } : {}),
    ...(speed !== undefined ? { speed } : {}),
    ...(Object.keys(emotionMotions).length > 0 ? { emotionMotions } : {}),
  };
}

function buildAppearance(draft: CharacterEditorDraft) {
  const models = buildModels(draft);
  const explicit = models.find((model) => model.default);
  const defaultModelId =
    explicit?.modelId ?? (models.length > 0 ? models[0].modelId : undefined);
  return {
    models,
    defaultModelId,
    backgroundUrl: text(draft.backgroundUrl),
  };
}

export function draftToCreateInput(
  draft: CharacterEditorDraft,
): CharacterStudioCreateInput {
  const aliases = splitTokens(draft.aliases);
  return {
    name: draft.name.trim(),
    ...(aliases.length > 0 ? { aliases } : {}),
    profile: buildProfile(draft),
    persona: buildPersona(draft),
    knowledge: buildKnowledge(draft),
    appearance: buildAppearance(draft),
    voice: buildVoice(draft),
  };
}

/**
 * 草稿转更新输入。
 * 以原记录为底做浅合并：Studio 表单没有覆盖的字段（themeColor/scale/anchor、
 * timbreMap、pitch、knowledge.verified 等）原样保留，清空字段则显式写 undefined。
 */
export function draftToUpdateInput(
  draft: CharacterEditorDraft,
  character: CharacterRecord,
  changeNote?: string,
): CharacterStudioUpdateInput {
  const aliases = splitTokens(draft.aliases);
  return {
    identity: {
      name: draft.name.trim(),
      aliases,
    },
    profile: { ...character.profile, ...buildProfile(draft) },
    persona: { ...character.persona, ...buildPersona(draft) },
    knowledge: { ...character.knowledge, ...buildKnowledge(draft) },
    appearance: { ...character.appearance, ...buildAppearance(draft) },
    voice: { ...character.voice, ...buildVoice(draft) },
    expectedRevision: character.metadata.revision,
    ...(changeNote?.trim() ? { changeNote: changeNote.trim() } : {}),
  };
}
