/**
 * 只读适配器：把四类现有数据映射为统一知识视图
 * ------------------------------------------------------------------
 * - 输入是 unknown[]：旧数据可能缺字段/类型不对，这里只做容错与默认值，不改原对象
 * - 不读写 localStorage；读取入口见 view.ts
 * - 所有条目都带 sourceId + sourceKey，id 由二者拼成，天然去重
 */
import {
  knowledgeBlockId,
  knowledgeEntryId,
  type KnowledgeAdapterResult,
  type KnowledgeBlock,
  type KnowledgeEntry,
  type KnowledgeReference,
  type KnowledgeSchedule,
  type KnowledgeSourceId,
  type KnowledgeWarning,
} from "./contract";

type Warn = (sourceId: KnowledgeSourceId, refId: string, field: string, message: string) => void;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function trimTo(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function makeWarner(warnings: KnowledgeWarning[]): Warn {
  return (sourceId, refId, field, message) => {
    warnings.push({ sourceId, refId, field, message });
  };
}

/** 统一的 Markdown → 块解析（够用即可：标题/段落/列表/引用/代码/表格） */
export function parseKnowledgeBlocks(markdown: string, entryId: string): KnowledgeBlock[] {
  const lines = (markdown || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: KnowledgeBlock[] = [];
  let paragraph: string[] = [];
  let inCode = false;
  let codeLang: string | undefined;
  let codeLines: string[] = [];

  const push = (block: Omit<KnowledgeBlock, "id">) => {
    blocks.push({ id: knowledgeBlockId(entryId, blocks.length), ...block });
  };
  const flushParagraph = () => {
    const text = paragraph.join(" ").trim();
    if (text) push({ type: "paragraph", text });
    paragraph = [];
  };

  for (const line of lines) {
    if (inCode) {
      if (line.startsWith("```")) {
        push({ type: "code", text: codeLines.join("\n"), language: codeLang });
        inCode = false;
        codeLang = undefined;
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }
    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      inCode = true;
      codeLang = fence[1] || undefined;
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      push({ type: "heading", text: heading[2].trim(), level: heading[1].length });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushParagraph();
      push({ type: "quote", text: line.replace(/^>\s?/, "").trim() });
      continue;
    }
    const list = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (list) {
      flushParagraph();
      push({
        type: "list",
        text: list[1].trim(),
        ordered: /^\s*\d/.test(line),
      });
      continue;
    }
    if (/^\|.*\|$/.test(line.trim())) {
      flushParagraph();
      push({ type: "table", text: line.trim() });
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  if (inCode && codeLines.length) {
    push({ type: "code", text: codeLines.join("\n"), language: codeLang });
  }
  return blocks;
}

function blocksText(blocks: KnowledgeBlock[]): string {
  return blocks.map((b) => b.text).join("\n").trim();
}

/** 抽取 `#tag`（要求 # 前是空白/行首，避免把 Markdown 标题当标签） */
export function extractKnowledgeTags(text: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s(])#([\p{L}\p{N}_-]{1,32})/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[1];
    out.add(/^[a-z0-9_-]+$/i.test(raw) ? raw.toLowerCase() : raw);
  }
  return [...out];
}

/** 抽取 `[[目标|别名]]`，未解析状态交给上层/索引处理 */
export function extractWikiLinks(text: string): KnowledgeReference[] {
  const out: KnowledgeReference[] = [];
  const re = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const target = m[1].trim();
    if (!target) continue;
    out.push({
      kind: "wiki",
      sourceId: "kb",
      refId: target,
      label: m[2]?.trim() || target,
      resolved: false,
    });
  }
  return out;
}

function baseEntry(args: {
  sourceId: KnowledgeSourceId;
  sourceKey: string;
  kind: KnowledgeEntry["kind"];
  title: string;
  blocks: KnowledgeBlock[];
  createdAt: number;
  updatedAt: number;
  tags?: string[];
  references?: KnowledgeReference[];
  collectionId?: string;
  status?: KnowledgeEntry["status"];
  card?: KnowledgeEntry["card"];
  schedule?: KnowledgeSchedule;
  meta?: KnowledgeEntry["meta"];
}): KnowledgeEntry {
  const id = knowledgeEntryId(args.sourceId, args.sourceKey);
  const text = blocksText(args.blocks);
  return {
    id,
    sourceId: args.sourceId,
    sourceKey: args.sourceKey,
    kind: args.kind,
    title: args.title,
    blocks: args.blocks,
    text,
    tags: args.tags || [],
    references: args.references || [],
    createdAt: args.createdAt,
    updatedAt: args.updatedAt,
    collectionId: args.collectionId,
    status: args.status,
    card: args.card,
    schedule: args.schedule,
    meta: args.meta,
  };
}

function pickMeta(
  source: Record<string, unknown>,
  keys: string[],
): Record<string, string | number | boolean> | undefined {
  const meta: Record<string, string | number | boolean> = {};
  for (const key of keys) {
    const value = source[key];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      meta[key] = value;
    }
  }
  return Object.keys(meta).length ? meta : undefined;
}

// ================= 知识库条目 =================

export function adaptKbEntry(raw: unknown, index = 0): {
  entry: KnowledgeEntry;
  warnings: KnowledgeWarning[];
} {
  const warnings: KnowledgeWarning[] = [];
  const warn = makeWarner(warnings);
  const obj = asRecord(raw) || {};
  const sourceKey = str(obj.id) || `unknown#${index}`;
  if (!str(obj.id)) warn("kb", sourceKey, "id", "缺少条目 id，已使用占位 id");
  const content = str(obj.content);
  const createdAt = num(obj.createdAt);
  if (!obj.createdAt) warn("kb", sourceKey, "createdAt", "缺少创建时间，按 0 处理");
  const notionSyncedAt = num(obj.notionSyncedAt);
  const updatedAt = notionSyncedAt || createdAt;
  const id = knowledgeEntryId("kb", sourceKey);
  const blocks = parseKnowledgeBlocks(content, id);
  const heading = blocks.find((b) => b.type === "heading")?.text || "";
  const title = str(obj.name).trim() || heading || "未命名条目";
  if (!str(obj.name).trim()) warn("kb", sourceKey, "name", "缺少标题，已从正文推导");
  if (!content.trim()) warn("kb", sourceKey, "content", "正文为空");
  const parentId = str(obj.parentId);
  const tags = [...extractKnowledgeTags(content)];
  const references = extractWikiLinks(content).map((ref) => ({ ...ref, sourceId: "kb" as const }));
  return {
    entry: baseEntry({
      sourceId: "kb",
      sourceKey,
      kind: "note",
      title,
      blocks,
      createdAt,
      updatedAt,
      collectionId: parentId ? knowledgeEntryId("kb", parentId) : undefined,
      tags,
      references,
      status: "active",
      meta: pickMeta(obj, [
        "notionId",
        "notionParentId",
        "notionParentName",
        "notionSyncedAt",
        "order",
        "titleLocked",
      ]),
    }),
    warnings,
  };
}

export function adaptKbEntries(items: readonly unknown[]): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  items.forEach((item, index) => {
    const mapped = adaptKbEntry(item, index);
    entries.push(mapped.entry);
    warnings.push(...mapped.warnings);
  });
  return { entries, warnings };
}

// ================= 学习科目 / 知识点 =================

export function adaptStudySubject(raw: unknown, index = 0): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  const warn = makeWarner(warnings);
  const obj = asRecord(raw) || {};
  const subjectId = str(obj.id) || `unknown-subject#${index}`;
  if (!str(obj.id)) warn("study", subjectId, "id", "科目缺少 id，已使用占位 id");
  const createdAt = num(obj.createdAt);
  if (!obj.createdAt) warn("study", subjectId, "createdAt", "科目缺少创建时间，按 0 处理");
  const title = str(obj.name).trim() || "未命名科目";
  if (!str(obj.name).trim()) warn("study", subjectId, "name", "科目缺少名称");
  const goal = str(obj.goal);
  const subjectEntryId = knowledgeEntryId("study", subjectId);
  const goalBlocks = goal
    ? parseKnowledgeBlocks(goal, subjectEntryId)
    : [];
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  if (!Array.isArray(obj.nodes)) {
    warn("study", subjectId, "nodes", "知识点列表缺失或格式错误，按空处理");
  }
  entries.push(
    baseEntry({
      sourceId: "study",
      sourceKey: subjectId,
      kind: "collection",
      title,
      blocks: goalBlocks,
      createdAt,
      updatedAt: createdAt,
      tags: [],
      references: [],
      status: "active",
      meta: pickMeta(obj, ["goal"]),
    }),
  );
  rawNodes.forEach((node, nodeIndex) => {
    const mapped = adaptStudyNode(node, subjectId, nodeIndex);
    entries.push(...mapped.entries);
    warnings.push(...mapped.warnings);
  });
  return { entries, warnings };
}

export function adaptStudyNode(
  raw: unknown,
  subjectId: string,
  index = 0,
): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  const warn = makeWarner(warnings);
  const obj = asRecord(raw) || {};
  const nodeId = str(obj.id) || `unknown-node#${index}`;
  if (!str(obj.id)) warn("study", `${subjectId}:${nodeId}`, "id", "知识点缺少 id，已使用占位 id");
  const sourceKey = `${subjectId}:${nodeId}`;
  const id = knowledgeEntryId("study", sourceKey);
  const createdAt = num(obj.updatedAt);
  const title = str(obj.title).trim() || "未命名知识点";
  if (!str(obj.title).trim()) warn("study", sourceKey, "title", "知识点缺少标题");
  const content = str(obj.content);
  if (!content.trim()) warn("study", sourceKey, "content", "课件正文为空");
  const blocks = parseKnowledgeBlocks(content, id);
  const deps = Array.isArray(obj.deps) ? obj.deps : [];
  if (obj.deps !== undefined && !Array.isArray(obj.deps)) {
    warn("study", sourceKey, "deps", "依赖字段格式错误，已忽略");
  }
  const references: KnowledgeReference[] = deps
    .filter((dep): dep is string => typeof dep === "string" && !!dep.trim())
    .map((dep) => ({
      kind: "dependency",
      sourceId: "study",
      refId: knowledgeEntryId("study", `${subjectId}:${dep.trim()}`),
      resolved: false,
    }));
  entries.push(
    baseEntry({
      sourceId: "study",
      sourceKey,
      kind: "concept",
      title,
      blocks,
      createdAt,
      updatedAt: createdAt,
      collectionId: knowledgeEntryId("study", subjectId),
      tags: extractKnowledgeTags(content),
      references,
      status: "active",
      meta: pickMeta(obj, ["type", "status"]),
    }),
  );
  return { entries, warnings };
}

export function adaptStudySubjects(items: readonly unknown[]): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  items.forEach((item, index) => {
    const mapped = adaptStudySubject(item, index);
    entries.push(...mapped.entries);
    warnings.push(...mapped.warnings);
  });
  return { entries, warnings };
}

// ================= 复习卡 =================

const CARD_STATES = new Set(["new", "learning", "review", "relearning"]);

export function adaptStudyCard(raw: unknown, index = 0): {
  entry: KnowledgeEntry;
  warnings: KnowledgeWarning[];
} {
  const warnings: KnowledgeWarning[] = [];
  const warn = makeWarner(warnings);
  const obj = asRecord(raw) || {};
  const sourceKey = str(obj.id) || `unknown-card#${index}`;
  if (!str(obj.id)) warn("srs", sourceKey, "id", "卡片缺少 id，已使用占位 id");
  const id = knowledgeEntryId("srs", sourceKey);
  const front = str(obj.front);
  const back = str(obj.back);
  if (!front.trim()) warn("srs", sourceKey, "front", "卡片正面为空");
  if (!back.trim()) warn("srs", sourceKey, "back", "卡片背面为空");
  const createdAt = num(obj.createdAt);
  const updatedAt = num(obj.updatedAt) || createdAt;
  const stateRaw = str(obj.state);
  const state = CARD_STATES.has(stateRaw)
    ? (stateRaw as KnowledgeSchedule["state"])
    : "new";
  if (!CARD_STATES.has(stateRaw)) {
    warn("srs", sourceKey, "state", "缺少或非法调度状态，按 new 处理");
  }
  const schedule: KnowledgeSchedule = {
    due: num(obj.due),
    interval: num(obj.interval),
    // 旧卡 ease 可能为 0/缺失；与 srs.normalizeCard 一致回退 2.3
    ease: num(obj.ease) > 0 ? num(obj.ease) : 2.3,
    reps: num(obj.reps),
    lapses: num(obj.lapses),
    state,
    stability: typeof obj.stability === "number" ? obj.stability : undefined,
    difficulty: typeof obj.difficulty === "number" ? obj.difficulty : undefined,
    lastReview: typeof obj.lastReview === "number" ? obj.lastReview : undefined,
    deckId: str(obj.deckId) || undefined,
  };
  const subjectId = str(obj.subjectId);
  const nodeId = str(obj.nodeId);
  const references: KnowledgeReference[] = [];
  if (subjectId && nodeId) {
    references.push({
      kind: "card-of",
      sourceId: "study",
      refId: knowledgeEntryId("study", `${subjectId}:${nodeId}`),
      resolved: false,
    });
  } else {
    warn("srs", sourceKey, "subjectId/nodeId", "缺少所属科目或知识点，卡片将失去来源关联");
  }
  const text = `${front}\n${back}`.trim();
  const blocks = parseKnowledgeBlocks(back, id);
  return {
    entry: baseEntry({
      sourceId: "srs",
      sourceKey,
      kind: "card",
      title: trimTo(front.trim(), 60) || "未命名卡片",
      blocks,
      createdAt,
      updatedAt,
      collectionId: subjectId ? knowledgeEntryId("study", subjectId) : undefined,
      tags: extractKnowledgeTags(text),
      references,
      card: { front, back },
      schedule,
      status: "active",
      meta: pickMeta(obj, ["subjectId", "nodeId", "deckId"]),
    }),
    warnings,
  };
}

export function adaptStudyCards(items: readonly unknown[]): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  items.forEach((item, index) => {
    const mapped = adaptStudyCard(item, index);
    entries.push(mapped.entry);
    warnings.push(...mapped.warnings);
  });
  return { entries, warnings };
}

// ================= 长期记忆 =================

export function adaptMemoryItem(raw: unknown, index = 0): {
  entry: KnowledgeEntry;
  warnings: KnowledgeWarning[];
} {
  const warnings: KnowledgeWarning[] = [];
  const warn = makeWarner(warnings);
  const obj = asRecord(raw) || {};
  const sourceKey = str(obj.id) || `unknown-memory#${index}`;
  if (!str(obj.id)) warn("memory", sourceKey, "id", "记忆缺少 id，已使用占位 id");
  const text = str(obj.text);
  if (!text.trim()) warn("memory", sourceKey, "text", "记忆正文为空");
  const createdAt = num(obj.createdAt);
  const updatedAt = num(obj.updatedAt) || createdAt;
  const kind = str(obj.kind, "fact");
  const id = knowledgeEntryId("memory", sourceKey);
  const blocks = parseKnowledgeBlocks(text, id);
  const messageId = str(obj.sourceMessageId);
  const references: KnowledgeReference[] = messageId
    ? [
        {
          kind: "provenance",
          sourceId: "memory",
          refId: messageId,
          label:
            typeof obj.conversationId === "number"
              ? `会话 ${obj.conversationId}`
              : undefined,
          resolved: true,
        },
      ]
    : [];
  if (!messageId) warn("memory", sourceKey, "sourceMessageId", "缺少来源消息指纹");
  const status = str(obj.status) === "superseded" ? "superseded" : "active";
  return {
    entry: baseEntry({
      sourceId: "memory",
      sourceKey,
      kind: "memory",
      title: str(obj.subject) || "记忆",
      blocks,
      createdAt,
      updatedAt,
      tags: kind ? [kind] : [],
      references,
      status,
      meta: pickMeta(obj, ["scope", "kind", "confidence", "conversationId"]),
    }),
    warnings,
  };
}

export function adaptMemoryItems(items: readonly unknown[]): KnowledgeAdapterResult {
  const entries: KnowledgeEntry[] = [];
  const warnings: KnowledgeWarning[] = [];
  items.forEach((item, index) => {
    const mapped = adaptMemoryItem(item, index);
    entries.push(mapped.entry);
    warnings.push(...mapped.warnings);
  });
  return { entries, warnings };
}

