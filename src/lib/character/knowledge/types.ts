/**
 * Character Knowledge Engine · 类型（schema v1）
 * ------------------------------------------------------------------
 * 数据源约定：一张逻辑表 `character_knowledge`，一行对应一个角色。
 * 纯前端宿主把这张表落在 `kimo_character_knowledge_v1`（见 store.ts），
 * 后续接后端时只需替换 store 的读写实现，检索与来源语义保持不变。
 *
 * 三层：
 * - `profile`（L1）：身份与静态档案（名字、别名、年龄、生日、系列等）
 * - `lore`（L2）：角色个人剧情/性格/语气/背景/喜好/口癖等
 * - `world`（L3）：世界观、跨角色关系、所属作品等
 *
 * 本文件只允许类型与常量，不允许 IO、DOM、React。
 */

export const CHARACTER_KNOWLEDGE_SCHEMA_VERSION = 1;

/** L1 Profile / L2 Lore / L3 World */
export type CharacterKnowledgeLayer = "profile" | "lore" | "world";

/** 知识来源：官方设定 / 用户填写 / AI 生成（必须原样透出，不允许合并成“内部资料”） */
export type CharacterKnowledgeSource = "official" | "user" | "ai-generated";

/** 可见性：restricted 条目需要调用方显式授权才会返回 */
export type CharacterKnowledgeVisibility = "public" | "restricted";

/** 单条角色知识。id 只需在角色内唯一。 */
export interface CharacterKnowledgeItem {
  readonly id: string;
  readonly layer: CharacterKnowledgeLayer;
  readonly title: string;
  readonly content: string;
  /** 检索关键词（可选，会与标题/标签一起参与匹配） */
  readonly keywords?: readonly string[];
  readonly tags?: readonly string[];
  readonly source: CharacterKnowledgeSource;
  readonly visibility?: CharacterKnowledgeVisibility;
  /** 条目版本（可选）；整表版本见 CharacterKnowledgeRecord.knowledgeVersion */
  readonly version?: string;
  readonly updatedAt?: string;
}

/** 一个角色的三个知识层。 */
export interface CharacterKnowledgeRecord {
  readonly schemaVersion: typeof CHARACTER_KNOWLEDGE_SCHEMA_VERSION;
  readonly characterId: string;
  /** 角色展示名，冗余保存用于同名消歧与 UI 展示 */
  readonly characterName?: string;
  /** 该知识对应的角色人格版本（与 CharacterRecord.identity.version 对齐） */
  readonly personaVersion: string;
  /** 知识表版本；每次写入自动递增，用于缓存失效与来源追溯 */
  readonly knowledgeVersion: string;
  readonly updatedAt: string;
  readonly items: readonly CharacterKnowledgeItem[];
}

/** 宿主持久化的逻辑表 `character_knowledge`。 */
export interface CharacterKnowledgeCollectionRecord {
  readonly schemaVersion: typeof CHARACTER_KNOWLEDGE_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly records: readonly CharacterKnowledgeRecord[];
}

export const CHARACTER_KNOWLEDGE_LAYER_LABEL: Record<CharacterKnowledgeLayer, string> = {
  profile: "L1 档案",
  lore: "L2 设定",
  world: "L3 世界观",
};

export const CHARACTER_KNOWLEDGE_SOURCE_LABEL: Record<CharacterKnowledgeSource, string> = {
  official: "官方",
  user: "用户",
  "ai-generated": "AI 生成",
};
