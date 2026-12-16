/**
 * 宿主侧角色记录类型（Character Engine · schema v1）。
 * ------------------------------------------------------------------
 * 与 `@lumia/core` 的 `src/character/types.ts` 逐字段对齐。
 *
 * 为什么这里还有一份类型：Lumia-core 目前是私有包，而 lumia-chat 的 CI 是公开仓库
 * （`npm ci` 装不到私有依赖）。因此 Phase 1 只在宿主侧保留「存储需要的最小镜像」，
 * 完整 schema/路径校验仍以 core 为准；core 可被公开消费后，本文件的类型应改为
 * `import type { ... } from "@lumia/core/character"` 并删除镜像（见架构文档「接入 core 的路径」）。
 *
 * 约束：本文件只允许出现类型与常量，不允许出现 IO、DOM、React。
 */

/** 角色数据 schema 版本；与 core 保持一致。 */
export const CHARACTER_SCHEMA_VERSION = 1;

export type CharacterSource = "official" | "custom" | "imported" | "ai-assisted";

export type CharacterGender = "female" | "male" | "nonbinary" | "unknown";

export type CharacterModelFormat = "cubism2" | "cubism3" | "cubism4";

export type CharacterModelSource =
  | { readonly type: "bestdori"; readonly modelName: string }
  | { readonly type: "url"; readonly url: string }
  | { readonly type: "local"; readonly path: string };

export interface CharacterIdentity {
  readonly characterId: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly source: CharacterSource;
  readonly version: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CharacterProfile {
  readonly tagline?: string;
  readonly description?: string;
  readonly series?: string;
  readonly gender?: CharacterGender;
  readonly age?: string;
  readonly birthday?: string;
  readonly height?: string;
  readonly tags?: readonly string[];
  readonly avatarUrl?: string;
  /** 立绘（角色详情 / Studio），与 avatarUrl 分开 */
  readonly portraitUrl?: string;
}

export interface CharacterPersona {
  readonly systemPrompt?: string;
  readonly world?: string;
  readonly personality?: string;
  readonly tone?: string;
  readonly background?: string;
  readonly likes?: string;
  readonly firstPerson?: string;
  readonly catchphrases?: readonly string[];
  readonly rules?: readonly string[];
}

export interface CharacterKnowledgeEntry {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly updatedAt?: string;
}

export interface CharacterKnowledge {
  readonly entries?: readonly CharacterKnowledgeEntry[];
  readonly linkedEntryIds?: readonly string[];
  readonly allowWebLookup?: boolean;
  readonly verified?: boolean;
}

export interface CharacterModelRef {
  readonly modelId: string;
  readonly label?: string;
  readonly costume?: string;
  readonly format?: CharacterModelFormat;
  readonly source: CharacterModelSource;
  readonly thumbnailUrl?: string;
  readonly default?: boolean;
}

export interface CharacterAppearance {
  readonly models: readonly CharacterModelRef[];
  readonly defaultModelId?: string;
  readonly themeColor?: string;
  readonly backgroundUrl?: string;
  readonly scale?: number;
  readonly anchor?: { readonly x: number; readonly y: number };
}

export type CharacterTtsSource = "backend" | "thirdparty";

export type CharacterVoiceVolume = "low" | "medium" | "high";

export interface CharacterVoice {
  readonly enabled?: boolean;
  readonly ttsSource?: CharacterTtsSource;
  /** 供应商 voice id；与 ttsVoice 二选一，voiceId 优先。 */
  readonly voiceId?: string;
  readonly ttsVoice?: string;
  readonly ttsTemplate?: string;
  readonly volume?: CharacterVoiceVolume;
  /** 0..1 数值音量；优先于 volume 枚举。 */
  readonly volumeLevel?: number;
  readonly speed?: number;
  /** 语速倍率，默认 1。 */
  readonly rate?: number;
  /** 语调（半音），默认 0。 */
  readonly pitch?: number;
  /** 可选音色映射：emotion/style → voiceId 或供应商音色名。 */
  readonly timbreMap?: Readonly<Record<string, string>>;
  readonly emotionMotions?: Readonly<Record<string, string>>;
}

export type CharacterRelationType =
  | "friend"
  | "family"
  | "partner"
  | "rival"
  | "colleague"
  | "mentor"
  | "other";

export interface CharacterRelationship {
  readonly targetCharacterId: string;
  readonly type: CharacterRelationType;
  readonly label?: string;
  readonly description?: string;
  readonly mutual?: boolean;
}

export interface CharacterRelationships {
  readonly items?: readonly CharacterRelationship[];
  readonly note?: string;
}

export type CharacterOriginProvider = "lumia" | "bestdori" | "third-party" | "local" | "user";

export interface CharacterOrigin {
  readonly provider: CharacterOriginProvider;
  readonly url?: string;
  readonly license?: string;
}

export interface CharacterAiAssist {
  readonly model?: string;
  readonly generatedAt?: string;
  readonly fields?: readonly string[];
}

export interface CharacterMetadata {
  readonly revision: number;
  readonly origin: CharacterOrigin;
  readonly aiAssisted?: CharacterAiAssist;
  readonly migratedFrom?: readonly string[];
  readonly legacyModelNames?: readonly string[];
  /** Studio 私有角色归属；官方角色没有 ownerId。 */
  readonly ownerId?: string;
  /** 可选的会话级隔离；设置后仅该 sessionId 可见。 */
  readonly ownerSessionId?: string;
  /** 人格版本（与 identity.version 角色版本分开）。 */
  readonly personaVersion?: string;
  /** 复制/导入来源，便于审计。 */
  readonly derivedFrom?: string;
  readonly importedFrom?: string;
  readonly importedAt?: string;
}

export interface CharacterRecord {
  readonly schemaVersion: typeof CHARACTER_SCHEMA_VERSION;
  readonly identity: CharacterIdentity;
  readonly profile: CharacterProfile;
  readonly persona: CharacterPersona;
  readonly knowledge: CharacterKnowledge;
  readonly appearance: CharacterAppearance;
  readonly voice: CharacterVoice;
  readonly relationships: CharacterRelationships;
  readonly metadata: CharacterMetadata;
}

/** 宿主持久化的角色集合。 */
export interface CharacterCollectionRecord {
  readonly schemaVersion: typeof CHARACTER_SCHEMA_VERSION;
  readonly characters: readonly CharacterRecord[];
  readonly updatedAt: string;
}

/** 角色引擎当前选择状态（全局，不绑定会话）。 */
export interface CharacterStateRecord {
  readonly schemaVersion: typeof CHARACTER_SCHEMA_VERSION;
  readonly activeCharacterId: string;
  readonly activeModelId: string;
  /** manual=用户指定；auto=每次由 AI/随机选角。 */
  readonly mode: "manual" | "auto";
  /** 人格来源：prompt=系统提示词；role=角色设定档案。 */
  readonly personaMode: "prompt" | "role";
  /** 角色设定档案是否同步写入用户知识库。 */
  readonly loreToKb: boolean;
  readonly updatedAt: string;
}

/** 迁移记录：用于幂等与回滚定位。 */
export interface CharacterMigrationRecord {
  readonly schemaVersion: typeof CHARACTER_SCHEMA_VERSION;
  readonly migratedAt: string;
  readonly source: "legacy-live2d";
  readonly characterCount: number;
  readonly modelCount: number;
  /** 本次迁移读取的旧 key（不删除、不修改）。 */
  readonly legacyKeys: readonly string[];
}
