/**
 * 会话思维导图：文档模型 + 合并算法 + 持久化
 * ------------------------------------------------------------------
 * - 每个会话一份导图，localStorage key `kimo_session_mindmap_<pageId>`，
 *   结构 Record<sessionId, MindMapDoc>；新建会话为空白导图，切会话互不串。
 * - 节点合并按「归一化标题」去重：同一结论不会每轮重复创建，被修正时原地更新
 *   摘要并保留原有来源与关联。
 * - 所有函数纯函数优先（build/merge 不读写存储），存储读写集中在 load/save。
 */

import type {
  MindMapDoc,
  MindMapEdge,
  MindMapNode,
  MindMapNodeKind,
  MindMapNodeStatus,
  MindMapSourceRef,
} from "./types";
import { MINDMAP_KIND_LABEL } from "./types";

/** 单会话节点上限（localStorage 容量与渲染性能的双重保护） */
export const MAX_MINDMAP_NODES = 120;
/** 单节点保存的消息引用上限（够回溯即可，避免长会话把节点撑大） */
const MAX_NODE_MESSAGES = 8;
/** 单节点来源上限 */
const MAX_NODE_SOURCES = 6;
/** 标题 / 摘要长度上限 */
const MAX_TITLE = 60;
const MAX_SUMMARY = 220;

export const MINDMAP_ROOT_ID = "mm_root";
export const MINDMAP_CHANGED_EVENT = "kimo:mindmap:changed";

const MINDMAP_KEY = (pageId: number) => `kimo_session_mindmap_${pageId}`;

/* ============================ 纯函数工具 ============================ */

/** 归一化标题：去掉 Markdown 强调/标点/空白，用于节点去重（保留可读性由 title 承担） */
export function nodeKey(raw: string): string {
  return (raw || "")
    .replace(/[`*_~#>]/g, "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[\p{P}\p{S}]/gu, "")
    .toLowerCase()
    .slice(0, 80);
}

/** 稳定的节点 id（FNV-1a）：同一标题在同一会话里始终映射到同一个 id */
function hashKey(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export function nodeIdForKey(key: string): string {
  return `mm_${hashKey(key)}`;
}

function clampTitle(raw: string): string {
  const text = (raw || "").replace(/\s+/g, " ").trim();
  return text.length > MAX_TITLE ? text.slice(0, MAX_TITLE - 1) + "…" : text;
}

function clampSummary(raw: string): string {
  const text = (raw || "").replace(/\s+/g, " ").trim();
  return text.length > MAX_SUMMARY ? text.slice(0, MAX_SUMMARY - 1) + "…" : text;
}

function sourceKey(ref: MindMapSourceRef): string {
  return `${ref.type}:${ref.id}`;
}

function unionSources(
  base: MindMapSourceRef[],
  incoming: MindMapSourceRef[],
): MindMapSourceRef[] {
  const map = new Map<string, MindMapSourceRef>();
  for (const ref of [...base, ...incoming]) {
    if (!ref?.id) continue;
    const key = sourceKey(ref);
    if (!map.has(key)) map.set(key, ref);
  }
  return [...map.values()].slice(-MAX_NODE_SOURCES);
}

function unionIds(base: string[], incoming: string[]): string[] {
  const out: string[] = [];
  for (const id of [...base, ...incoming]) {
    if (id && !out.includes(id)) out.push(id);
  }
  return out.slice(-MAX_NODE_MESSAGES);
}

/* ============================ 文档基础 ============================ */

export function emptyMindMap(sessionId: string): MindMapDoc {
  return {
    version: 1,
    sessionId,
    nodes: [],
    edges: [],
    updatedAt: 0,
    revision: 0,
    status: "idle",
  };
}

/** 根节点（会话主题）：固定 id，避免每次合并重复创建 */
export function createRootNode(
  title: string,
  turnId?: string,
  now = Date.now(),
): MindMapNode {
  return {
    id: MINDMAP_ROOT_ID,
    parentId: null,
    kind: "topic",
    title: clampTitle(title) || "当前会话",
    status: "confirmed",
    sources: [],
    messageIds: [],
    updatedAt: now,
    turnId,
  };
}

export function findRoot(doc: MindMapDoc): MindMapNode | undefined {
  return doc.nodes.find((n) => n.parentId === null) || doc.nodes[0];
}

/* ============================ 合并 ============================ */

export interface MindMapNodeInput {
  title: string;
  kind: MindMapNodeKind;
  /** 父节点：节点 id 或标题（都会归一化后解析；缺省挂到根） */
  parentKey?: string;
  summary?: string;
  status?: MindMapNodeStatus;
  sources?: MindMapSourceRef[];
  messageIds?: string[];
  turnId?: string;
}

function resolveParentId(
  doc: MindMapDoc,
  parentKey?: string,
): string | undefined {
  if (!parentKey) return findRoot(doc)?.id;
  const byId = doc.nodes.find((n) => n.id === parentKey);
  if (byId) return byId.id;
  const key = nodeKey(parentKey);
  if (!key) return findRoot(doc)?.id;
  return doc.nodes.find((n) => nodeKey(n.title) === key)?.id;
}

function replaceNode(doc: MindMapDoc, node: MindMapNode): MindMapDoc {
  return {
    ...doc,
    nodes: doc.nodes.map((n) => (n.id === node.id ? node : n)),
    updatedAt: node.updatedAt,
    revision: doc.revision + 1,
  };
}

/**
 * 新增或合并一个节点。
 * - 已存在（归一化标题相同）：合并来源/消息引用；摘要按「更完整或已确认」覆盖，
 *   内容真的变化时 revision +1，但节点 id、父子位置保持不变（保留关联）。
 * - 不存在：按 parentKey 挂到父节点；超过节点上限时直接放弃（不报错）。
 */
export function upsertNode(
  doc: MindMapDoc,
  input: MindMapNodeInput,
  now = Date.now(),
): { doc: MindMapDoc; nodeId: string; created: boolean } {
  const title = clampTitle(input.title);
  const key = nodeKey(title);
  if (!title || !key) return { doc, nodeId: "", created: false };

  const existing = doc.nodes.find((n) => nodeKey(n.title) === key);
  if (existing) {
    const incomingSummary = input.summary ? clampSummary(input.summary) : "";
    const summaryChanged =
      !!incomingSummary && incomingSummary !== (existing.summary || "");
    const status: MindMapNodeStatus =
      input.status === "confirmed" ? "confirmed" : existing.status;
    const statusChanged = status !== existing.status;
    const merged: MindMapNode = {
      ...existing,
      // kind 只升级不降级：概念后续成为主题时保留更强的语义
      kind: existing.kind === "concept" && input.kind === "topic" ? "topic" : existing.kind,
      summary: summaryChanged ? incomingSummary : existing.summary,
      status,
      sources: unionSources(existing.sources, input.sources || []),
      messageIds: unionIds(existing.messageIds, input.messageIds || []),
      revision:
        summaryChanged || statusChanged
          ? (existing.revision || 0) + 1
          : existing.revision,
      updatedAt: now,
      turnId: input.turnId ?? existing.turnId,
    };
    if (
      merged.summary === existing.summary &&
      merged.status === existing.status &&
      merged.sources.length === existing.sources.length &&
      merged.messageIds.length === existing.messageIds.length
    ) {
      // 无实际变化：不写存储、不增加 revision，避免每轮重复触发重渲染
      return { doc, nodeId: existing.id, created: false };
    }
    return { doc: replaceNode(doc, merged), nodeId: existing.id, created: false };
  }

  if (doc.nodes.length >= MAX_MINDMAP_NODES) {
    return { doc, nodeId: "", created: false };
  }

  const node: MindMapNode = {
    id: nodeIdForKey(key),
    parentId: resolveParentId(doc, input.parentKey) ?? null,
    kind: input.kind,
    title,
    summary: input.summary ? clampSummary(input.summary) : undefined,
    status: input.status === "confirmed" ? "confirmed" : "speculative",
    sources: (input.sources || []).slice(-MAX_NODE_SOURCES),
    messageIds: unionIds([], input.messageIds || []),
    updatedAt: now,
    turnId: input.turnId,
  };
  return {
    doc: {
      ...doc,
      nodes: [...doc.nodes, node],
      updatedAt: now,
      revision: doc.revision + 1,
    },
    nodeId: node.id,
    created: true,
  };
}

/** 加一条横向关联（父子关系之外的概念关系），重复自动忽略 */
export function relateNodes(
  doc: MindMapDoc,
  from: string,
  to: string,
  label: MindMapEdge["label"] = "relates",
): MindMapDoc {
  const fromId = doc.nodes.find((n) => n.id === from)?.id;
  const toId = doc.nodes.find((n) => n.id === to)?.id;
  if (!fromId || !toId || fromId === toId) return doc;
  const id = `${fromId}->${toId}:${label}`;
  if (doc.edges.some((e) => e.id === id)) return doc;
  return { ...doc, edges: [...doc.edges, { id, from: fromId, to: toId, label }] };
}

export interface MindMapDelta {
  /** 根主题（首次创建导图时使用） */
  rootTitle?: string;
  nodes: MindMapNodeInput[];
  edges?: { from: string; to: string; label?: MindMapEdge["label"] }[];
  turnId?: string;
}

/** 把一轮对话抽取出的增量合并进导图（纯函数） */
export function applyDelta(
  doc: MindMapDoc,
  delta: MindMapDelta,
  now = Date.now(),
): MindMapDoc {
  let next = doc;
  if (!next.nodes.length) {
    const root = createRootNode(
      delta.rootTitle || "当前会话",
      delta.turnId,
      now,
    );
    next = { ...next, nodes: [root], updatedAt: now, revision: next.revision + 1 };
  }
  for (const input of delta.nodes) {
    next = upsertNode(next, { ...input, turnId: input.turnId ?? delta.turnId }, now).doc;
  }
  for (const edge of delta.edges || []) {
    const from = next.nodes.find(
      (n) => n.id === edge.from || nodeKey(n.title) === nodeKey(edge.from),
    );
    const to = next.nodes.find(
      (n) => n.id === edge.to || nodeKey(n.title) === nodeKey(edge.to),
    );
    if (from && to) next = relateNodes(next, from.id, to.id, edge.label);
  }
  return next;
}

/* ============================ 节点编辑 ============================ */

/** 手动改标题/摘要：标记 edited，重新生成导图时保留用户写法 */
export function updateNodeContent(
  doc: MindMapDoc,
  id: string,
  patch: { title?: string; summary?: string; status?: MindMapNodeStatus },
  now = Date.now(),
): MindMapDoc {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) return doc;
  const title = patch.title !== undefined ? clampTitle(patch.title) : node.title;
  if (!title) return doc;
  const key = nodeKey(title);
  if (key && doc.nodes.some((n) => n.id !== id && nodeKey(n.title) === key)) {
    // 与既有节点重名：放弃改名，避免出现两个无法区分的节点
    if (patch.title !== undefined && nodeKey(patch.title) !== nodeKey(node.title)) {
      return doc;
    }
  }
  return replaceNode(doc, {
    ...node,
    title,
    summary:
      patch.summary !== undefined ? clampSummary(patch.summary) : node.summary,
    status: patch.status ?? node.status,
    edited: true,
    updatedAt: now,
  });
}

/** 删除节点：子节点上提到被删节点的父级，避免整支内容一起消失 */
export function removeNode(doc: MindMapDoc, id: string, now = Date.now()): MindMapDoc {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) return doc;
  const parentId = node.parentId;
  const nodes = doc.nodes
    .filter((n) => n.id !== id)
    .map((n) => (n.parentId === id ? { ...n, parentId } : n));
  return {
    ...doc,
    nodes,
    edges: doc.edges.filter((e) => e.from !== id && e.to !== id),
    updatedAt: now,
    revision: doc.revision + 1,
  };
}

export function toggleNodeCollapsed(
  doc: MindMapDoc,
  id: string,
  collapsed?: boolean,
): MindMapDoc {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) return doc;
  const next = collapsed ?? !node.collapsed;
  return {
    ...doc,
    nodes: doc.nodes.map((n) => (n.id === id ? { ...n, collapsed: next } : n)),
  };
}

/** 手动加一个子节点（用户自己补一条思路） */
export function addChildNode(
  doc: MindMapDoc,
  parentId: string,
  title: string,
  now = Date.now(),
): { doc: MindMapDoc; nodeId: string } {
  const parent = doc.nodes.find((n) => n.id === parentId);
  const t = clampTitle(title);
  if (!parent || !t) return { doc, nodeId: "" };
  const result = upsertNode(
    doc,
    { title: t, kind: "concept", parentKey: parentId, status: "confirmed" },
    now,
  );
  if (!result.created) return { doc: result.doc, nodeId: result.nodeId };
  return {
    doc: {
      ...result.doc,
      nodes: result.doc.nodes.map((n) =>
        n.id === result.nodeId ? { ...n, edited: true } : n,
      ),
    },
    nodeId: result.nodeId,
  };
}

/* ============================ 渲染辅助 ============================ */

export interface MindMapRow {
  node: MindMapNode;
  depth: number;
  hasChildren: boolean;
}

/** 扁平化成可渲染的行（折叠的子树不展开；顺序按最近更新，最多 limit 行） */
export function flattenMindMap(
  doc: MindMapDoc,
  limit = MAX_MINDMAP_NODES,
): MindMapRow[] {
  const children = new Map<string, MindMapNode[]>();
  const roots: MindMapNode[] = [];
  for (const node of doc.nodes) {
    if (!node.parentId || !doc.nodes.some((n) => n.id === node.parentId)) {
      roots.push(node);
      continue;
    }
    const arr = children.get(node.parentId) || [];
    arr.push(node);
    children.set(node.parentId, arr);
  }
  const byRecent = (a: MindMapNode, b: MindMapNode) =>
    a.updatedAt - b.updatedAt || a.title.localeCompare(b.title, "zh-CN");
  roots.sort(byRecent);
  for (const arr of children.values()) arr.sort(byRecent);
  const out: MindMapRow[] = [];
  const walk = (nodes: MindMapNode[], depth: number) => {
    for (const node of nodes) {
      if (out.length >= limit) return;
      const kids = children.get(node.id) || [];
      out.push({ node, depth, hasChildren: kids.length > 0 });
      if (kids.length && !node.collapsed) walk(kids, depth + 1);
    }
  };
  walk(roots, 0);
  return out;
}

export function mindmapCounts(doc: MindMapDoc): {
  total: number;
  conclusions: number;
  todos: number;
  speculative: number;
  sources: number;
} {
  let conclusions = 0;
  let todos = 0;
  let speculative = 0;
  let sources = 0;
  for (const node of doc.nodes) {
    if (node.kind === "conclusion") conclusions += 1;
    if (node.kind === "todo") todos += 1;
    if (node.kind === "source") sources += 1;
    if (node.status === "speculative") speculative += 1;
  }
  return { total: doc.nodes.length, conclusions, todos, speculative, sources };
}

/** 节点类型标签（UI / 测试共用） */
export function mindmapKindLabel(kind: MindMapNodeKind): string {
  return MINDMAP_KIND_LABEL[kind] || "节点";
}

/* ============================ 持久化 ============================ */

function readMap(pageId: number): Record<string, MindMapDoc> {
  try {
    const raw = localStorage.getItem(MINDMAP_KEY(pageId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, MindMapDoc>;
  } catch {
    return {};
  }
}

function writeMap(pageId: number, map: Record<string, MindMapDoc>): void {
  try {
    localStorage.setItem(MINDMAP_KEY(pageId), JSON.stringify(map));
  } catch {
    /* 存储不可用：导图降级为会话内只读，不影响聊天 */
  }
}

/** 规整读到的导图（旧数据/半截数据兜底） */
function normalizeDoc(raw: MindMapDoc, sessionId: string): MindMapDoc {
  const nodes = Array.isArray(raw?.nodes)
    ? raw.nodes
        .filter((n) => n && typeof n.id === "string" && typeof n.title === "string")
        .map((n) => ({
          ...n,
          sources: Array.isArray(n.sources) ? n.sources : [],
          messageIds: Array.isArray(n.messageIds) ? n.messageIds : [],
          status: n.status === "confirmed" ? ("confirmed" as const) : ("speculative" as const),
        }))
    : [];
  return {
    version: 1,
    sessionId,
    nodes,
    edges: Array.isArray(raw?.edges) ? raw.edges : [],
    updatedAt: Number(raw?.updatedAt) || 0,
    revision: Number(raw?.revision) || 0,
    lastAssistantMessageId: raw?.lastAssistantMessageId,
    status: raw?.status === "error" ? "error" : nodes.length ? "ready" : "idle",
    error: raw?.error,
  };
}

export function loadMindMap(pageId: number, sessionId: string): MindMapDoc {
  if (!sessionId) return emptyMindMap("");
  const map = readMap(pageId);
  const doc = map[sessionId];
  return doc ? normalizeDoc(doc, sessionId) : emptyMindMap(sessionId);
}

export function saveMindMap(pageId: number, doc: MindMapDoc): void {
  if (!doc.sessionId) return;
  const map = readMap(pageId);
  map[doc.sessionId] = doc;
  writeMap(pageId, map);
}

export function removeMindMap(pageId: number, sessionId: string): void {
  const map = readMap(pageId);
  if (!map[sessionId]) return;
  delete map[sessionId];
  writeMap(pageId, map);
}

/** 全部会话的导图（工作区概览用；只读） */
export function listMindMaps(pageId: number): Record<string, MindMapDoc> {
  const map = readMap(pageId);
  const out: Record<string, MindMapDoc> = {};
  for (const [sessionId, doc] of Object.entries(map)) {
    out[sessionId] = normalizeDoc(doc, sessionId);
  }
  return out;
}

/** 通知其它视图（工作区 / 聊天侧栏）刷新；同一会话的多个实例保持一致 */
export function notifyMindMapChanged(sessionId: string): void {
  try {
    window.dispatchEvent(
      new CustomEvent(MINDMAP_CHANGED_EVENT, { detail: { sessionId } }),
    );
  } catch {
    /* 非浏览器环境忽略 */
  }
}

export function subscribeMindMap(
  listener: (sessionId: string) => void,
): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<{ sessionId?: string }>).detail;
    listener(detail?.sessionId || "");
  };
  window.addEventListener(MINDMAP_CHANGED_EVENT, handler);
  return () => window.removeEventListener(MINDMAP_CHANGED_EVENT, handler);
}
