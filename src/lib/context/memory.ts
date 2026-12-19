/**
 * 分层记忆：用户级 / 会话级
 * ------------------------------------------------------------------
 * 只从「用户本人输入」中提取可长期保留的事实、偏好与目标，
 * 不从助手回复中提取——角色扮演、剧情虚构因此不会被写成用户真实资料。
 *
 * 每条记忆都带来源消息指纹、时间与置信度；同一 subject 出现新值时，
 * 旧条目转为 superseded 并从检索中排除，避免新旧事实同时注入。
 */

import { markKnowledgeDataChanged } from "../knowledge/invalidate";

export type MemoryKind = "fact" | "preference" | "goal";
export type MemoryScope = "user" | "conversation";

export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  /** 来源会话 */
  conversationId: number;
  /** 去重/覆盖键：name / city / like:xx / goal / note:xx */
  subject: string;
  text: string;
  kind: MemoryKind;
  /** 0–1，规则明确陈述取 0.9，推断性取 0.6 */
  confidence: number;
  sourceMessageId: string;
  createdAt: number;
  updatedAt: number;
  status: "active" | "superseded";
}

const STORAGE_KEY = "kimo_memory_items_v1";
const MAX_ITEMS = 200;

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function load(): MemoryItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MemoryItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function save(items: MemoryItem[]): void {
  try {
    const trimmed = items
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_ITEMS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    markKnowledgeDataChanged();
  } catch {}
}

/** 同一 subject 只保留最新一条 active，实现「用户纠正后旧记忆失效」 */
function upsert(items: MemoryItem[], next: MemoryItem): MemoryItem[] {
  const existing = items.find(
    (item) =>
      item.status === "active" &&
      item.scope === next.scope &&
      item.subject === next.subject &&
      item.text === next.text,
  );
  // 完全相同的陈述：不重复写入，也不刷新时间
  if (existing) return items;
  const now = next.updatedAt;
  const result = items.map((item) =>
    item.subject === next.subject &&
    item.status === "active" &&
    item.scope === next.scope
      ? { ...item, status: "superseded" as const, updatedAt: now }
      : item,
  );
  return [...result, next];
}

interface Draft {
  subject: string;
  text: string;
  kind: MemoryKind;
  confidence: number;
}

/** 规则抽取：只处理明确的第一人称陈述，避免把问句/虚构当事实 */
export function extractMemoryDrafts(input: string): Draft[] {
  const text = (input || "").trim();
  if (!text || text.length > 200) return [];
  if (/[?？]/.test(text)) return [];
  // 疑问/泛指表达不是事实陈述（「我喜欢什么」不能抽取成「喜欢 什么」）
  if (/(什么|怎么|为什么|哪[个些里]|谁|多少|吗|呢)/.test(text)) return [];
  const drafts: Draft[] = [];
  const push = (subject: string, value: string, kind: MemoryKind) => {
    const clean = value.replace(/^[，,、\s]+|[。.!！?？\s]+$/g, "").trim();
    if (clean.length < 1 || clean.length > 40) return;
    if (drafts.some((draft) => draft.subject === subject)) return;
    drafts.push({ subject, text: clean, kind, confidence: 0.9 });
  };

  const name =
    text.match(/我(?:叫|的名字是|名字叫)([^\s，,。.!！?？]{1,12})/) ||
    text.match(/^我是([^\s，,。.!！?？]{1,12})$/);
  if (name) push("name", name[1], "fact");

  const city = text.match(/我(?:住在|家在|生活在)([^\s，,。.!！?？]{1,12})/);
  if (city) push("city", city[1], "fact");

  const dislike = text.match(/我(?:不喜欢|讨厌|受不了)([^，,。.!！?？]{1,20})/);
  if (dislike) push("dislike", dislike[1], "preference");

  const like = text.match(/我(?:喜欢|热爱|偏爱|爱)([^，,。.!！?？]{1,20})/);
  if (like) push("like", like[1], "preference");

  const goal = text.match(
    /我(?:想|打算|计划|准备|正在)([^，,。.!！?？]{1,30})/,
  );
  if (goal) push("goal", goal[1], "goal");

  const note = text.match(/(?:记住|请记得|以后都)[:：]?\s*([^。!！?？]{2,40})/);
  if (note) push(`note:${note[1].slice(0, 12)}`, note[1], "fact");

  return drafts;
}

/**
 * 写入本轮用户输入中的记忆。
 * 返回新增/更新的条目数，便于测试与调试。
 */
export function ingestUserMemory(
  conversationId: number,
  input: string,
  sourceMessageId: string,
): number {
  const drafts = extractMemoryDrafts(input);
  if (!drafts.length) return 0;
  let items = load();
  const now = Date.now();
  for (const draft of drafts) {
    items = upsert(items, {
      id: uid(),
      scope: "user",
      conversationId,
      subject: draft.subject,
      text: draft.text,
      kind: draft.kind,
      confidence: draft.confidence,
      sourceMessageId,
      createdAt: now,
      updatedAt: now,
      status: "active",
    });
  }
  save(items);
  return drafts.length;
}

function tokens(text: string): string[] {
  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9_]{2,}/g) || [];
  const cjk = lower.match(/[\u4e00-\u9fa5]/g) || [];
  const bigrams: string[] = [];
  for (let i = 0; i < cjk.length - 1; i += 1) {
    bigrams.push(cjk[i] + cjk[i + 1]);
  }
  return [...new Set([...words, ...bigrams])];
}

export interface SelectedMemory {
  item: MemoryItem;
  score: number;
}

/** 按相关度挑选记忆：仅 active、仅用户级/当前会话，超预算截断 */
export function selectRelevantMemory(
  query: string,
  conversationId: number,
  opts: { limit?: number; maxChars?: number } = {},
): SelectedMemory[] {
  const { limit = 6, maxChars = 600 } = opts;
  const queryTokens = new Set(tokens(query));
  const scored: SelectedMemory[] = [];
  for (const item of load()) {
    if (item.status !== "active") continue;
    if (item.scope === "conversation" && item.conversationId !== conversationId) {
      continue;
    }
    const overlap = tokens(item.text).filter((token) =>
      queryTokens.has(token),
    ).length;
    // 姓名/城市等稳定身份信息始终弱相关保留：不依赖关键词命中
    const identityBonus =
      item.subject === "name" || item.subject === "city" ? 1 : 0;
    const score = overlap * 2 + identityBonus;
    if (score <= 0) continue;
    scored.push({ item, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt,
  );
  const picked: SelectedMemory[] = [];
  let chars = 0;
  for (const entry of scored) {
    if (picked.length >= limit) break;
    if (chars + entry.item.text.length > maxChars) continue;
    picked.push(entry);
    chars += entry.item.text.length;
  }
  return picked;
}

/**
 * 记忆段注入文本。
 * 注意：只给模型「可用的用户资料」，不注入 sourceMessageId 等内部标识，
 * 避免模型把内部编号复述到回复里。
 */
export function buildMemorySection(selected: SelectedMemory[]): string {
  if (!selected.length) return "";
  return selected.map(({ item }) => `- [${item.kind}] ${item.text}`).join("\n");
}

export function listMemory(): MemoryItem[] {
  return load();
}

export function clearMemory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}
