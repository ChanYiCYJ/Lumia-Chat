/**
 * 统一知识契约（第一阶段：只定义类型与只读映射，不迁移数据）
 * ------------------------------------------------------------------
 * - 知识库条目 / 学习节点 / 复习卡 / 长期记忆都映射为 KnowledgeEntry
 * - sourceId 标识来源，sourceKey 保留原存储中的 id，便于回写与排查
 * - 引用（双链、依赖、卡片来源、记忆来源）统一为 KnowledgeReference
 * - 复习调度是卡片的可选字段，字段与 srs.ts 的 StudyCard 对齐
 */

export type KnowledgeSourceId = "kb" | "study" | "srs" | "memory";

export interface KnowledgeSource {
  id: KnowledgeSourceId;
  label: string;
  /** 现有 localStorage key（只读展示，不在契约层读写） */
  storageKey: string;
  adapterVersion: 1;
}

export const KNOWLEDGE_SOURCES: Record<KnowledgeSourceId, KnowledgeSource> = {
  kb: {
    id: "kb",
    label: "知识库",
    storageKey: "kimo_kb_entries",
    adapterVersion: 1,
  },
  study: {
    id: "study",
    label: "学习节点",
    storageKey: "kimo_study_v1",
    adapterVersion: 1,
  },
  srs: {
    id: "srs",
    label: "复习卡",
    storageKey: "kimo_study_cards_v1",
    adapterVersion: 1,
  },
  memory: {
    id: "memory",
    label: "长期记忆",
    storageKey: "kimo_memory_items_v1",
    adapterVersion: 1,
  },
};

export type KnowledgeEntryKind =
  | "note"
  | "concept"
  | "collection"
  | "card"
  | "memory";

export type KnowledgeBlockType =
  | "heading"
  | "paragraph"
  | "list"
  | "quote"
  | "code"
  | "table";

export interface KnowledgeBlock {
  id: string;
  type: KnowledgeBlockType;
  text: string;
  /** heading：1-6 */
  level?: number;
  /** code：语言标记 */
  language?: string;
  /** list：有序/无序 */
  ordered?: boolean;
}

/** 统一引用：双链 / 学习依赖 / 卡片来源 / 记忆来源 */
export interface KnowledgeReference {
  kind: "wiki" | "dependency" | "card-of" | "provenance";
  /** 引用目标所属来源；未解析的双链指向当前来源 */
  sourceId: KnowledgeSourceId;
  /** 目标 id；未解析的 wiki 用标题占位，resolved=false */
  refId: string;
  label?: string;
  resolved: boolean;
}

/** 复习调度状态（字段与 srs.ts StudyCard 对齐，缺省值由适配器补齐） */
export interface KnowledgeSchedule {
  due: number;
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  state: "new" | "learning" | "review" | "relearning";
  stability?: number;
  difficulty?: number;
  lastReview?: number;
  deckId?: string;
}

export interface KnowledgeCardFields {
  front: string;
  back: string;
  /** Anki 笔记类型/模板名（导入时保留） */
  noteType?: string;
}

export interface KnowledgeEntry {
  /** 全局 id：`${sourceId}:${sourceKey}` */
  id: string;
  sourceId: KnowledgeSourceId;
  /** 原存储中的 id（知识条目 id / 科目 id / 节点 id / 卡片 id / 记忆 id） */
  sourceKey: string;
  kind: KnowledgeEntryKind;
  title: string;
  blocks: KnowledgeBlock[];
  /** 由 blocks 归一化出的纯文本，用于检索与预览 */
  text: string;
  tags: string[];
  references: KnowledgeReference[];
  createdAt: number;
  updatedAt: number;
  /** 所属集合：KB 父页 / 学习科目 */
  collectionId?: string;
  status?: "active" | "archived" | "superseded";
  /** 仅卡片 */
  card?: KnowledgeCardFields;
  schedule?: KnowledgeSchedule;
  meta?: Record<string, string | number | boolean>;
}

/** 卡片视图：kind/card/schedule 必填，便于消费方直接读调度 */
export interface KnowledgeReviewCard extends KnowledgeEntry {
  kind: "card";
  card: KnowledgeCardFields;
  schedule: KnowledgeSchedule;
}

export interface KnowledgeWarning {
  sourceId: KnowledgeSourceId;
  /** 原始 id（缺失时用 "(unknown)"） */
  refId: string;
  field: string;
  message: string;
}

/** 适配器统一返回：映射结果 + 缺失字段告警 */
export interface KnowledgeAdapterResult {
  entries: KnowledgeEntry[];
  warnings: KnowledgeWarning[];
}

export interface KnowledgeView {
  schemaVersion: 1;
  generatedAt: number;
  entries: KnowledgeEntry[];
  sources: KnowledgeSource[];
  counts: Record<KnowledgeSourceId, number>;
  warnings: KnowledgeWarning[];
}

export function knowledgeEntryId(
  sourceId: KnowledgeSourceId,
  sourceKey: string,
): string {
  return `${sourceId}:${sourceKey}`;
}

/** 稳定的块 id：`${entryId}:b${index}` */
export function knowledgeBlockId(entryId: string, index: number): string {
  return `${entryId}:b${index}`;
}
