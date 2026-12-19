/**
 * 统一工作区 + 会话思维导图：共享类型
 * ------------------------------------------------------------------
 * 本模块只含类型与常量，被知识库/学习/产物三类数据源与 UI 层共用。
 * 数据仍然落在各自的既有 localStorage 存储里（资料 kimo_kb_entries、
 * 学习 kimo_study_v1、产物 kimo_ai_artifacts_<pageId>），工作区只是索引，
 * 不复制、不改写原数据。
 */

/** 工作区条目大类：资料（知识库）/ 学习内容 / AI 产物 */
export type WorkspaceItemKind = "material" | "study" | "artifact";

export const WORKSPACE_KIND_ORDER: WorkspaceItemKind[] = [
  "material",
  "study",
  "artifact",
];

export const WORKSPACE_KIND_LABEL: Record<WorkspaceItemKind, string> = {
  material: "资料",
  study: "学习",
  artifact: "产物",
};

/** 条目指回原始数据的位置（列表点击、导图来源引用共用） */
export interface WorkspaceItemRef {
  type: "kb" | "study" | "artifact" | "url";
  /** kb=条目 id；study=科目 id；artifact=产物 id；url=链接地址 */
  id: string;
  /** 产物按会话隔离，跳转时需要 */
  sessionId?: string;
  url?: string;
}

export interface WorkspaceItem {
  /** 全局唯一键：`<kind>:<id>`（产物额外带 sessionId） */
  key: string;
  kind: WorkspaceItemKind;
  /** 细分类型：产物用 ArtifactKind；资料用 local/notion；学习用 subject */
  subtype: string;
  title: string;
  summary: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  /** 来源会话（产物/导图用；资料与学习为全局，缺省） */
  sessionId?: string;
  sessionTitle?: string;
  ref: WorkspaceItemRef;
  /** 学习进度（仅学习条目） */
  progress?: { done: number; total: number; pct: number };
}

/** 工作区搜索条件 */
export interface WorkspaceFilter {
  query: string;
  kind: WorkspaceItemKind | "all";
  tag?: string;
}

/** 会话导图节点类型（只展示面向用户的思路摘要，不是模型隐藏逐字思考） */
export type MindMapNodeKind =
  | "topic"
  | "question"
  | "conclusion"
  | "concept"
  | "todo"
  | "source";

export const MINDMAP_KIND_LABEL: Record<MindMapNodeKind, string> = {
  topic: "主题",
  question: "问题",
  conclusion: "结论",
  concept: "概念",
  todo: "待办",
  source: "来源",
};

/**
 * 依据状态：confirmed=对话/资料中明确出现；speculative=推测或待确认。
 * 没有可追溯来源的内容一律不得标为 confirmed。
 */
export type MindMapNodeStatus = "confirmed" | "speculative";

/** 节点来源引用：消息（可跳回聊天）、产物、知识库条目、学习科目、外链 */
export interface MindMapSourceRef {
  type: "message" | "artifact" | "kb" | "study" | "url";
  id: string;
  title: string;
  url?: string;
  sessionId?: string;
}

export interface MindMapNode {
  id: string;
  /** null = 根节点 */
  parentId: string | null;
  kind: MindMapNodeKind;
  title: string;
  summary?: string;
  status: MindMapNodeStatus;
  sources: MindMapSourceRef[];
  /** 对应的聊天消息 id（可回到原文） */
  messageIds: string[];
  /** 用户手动改过标题/摘要：重新生成时保留 */
  edited?: boolean;
  collapsed?: boolean;
  /** 结论被修正的次数（保留节点与关联，只更新内容） */
  revision?: number;
  updatedAt: number;
  /** 最近一次产生/更新该节点的轮次 */
  turnId?: string;
}

/** 节点之间的横向关联（父子关系由 parentId 表达，这里只放跨分支关系） */
export interface MindMapEdge {
  id: string;
  from: string;
  to: string;
  label: "supports" | "relates";
}

export type MindMapStatus = "idle" | "ready" | "error";

export interface MindMapDoc {
  version: 1;
  sessionId: string;
  nodes: MindMapNode[];
  edges: MindMapEdge[];
  updatedAt: number;
  /** 每次合并 +1，用于 UI 判断是否需要重排 */
  revision: number;
  /** 最近一次参与生成的助手消息 id（重复触发/重试去重） */
  lastAssistantMessageId?: string;
  status: MindMapStatus;
  /** 最近一次自动生成失败的原因（不影响聊天） */
  error?: string;
}
