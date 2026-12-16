/**
 * 统一知识视图装配（只读）
 * ------------------------------------------------------------------
 * - buildKnowledgeView：纯函数，输入四类原始数组，输出统一视图与告警
 * - loadKnowledgeView：从现有 localStorage 读取，不写入、不迁移
 *   知识库旧 key（kimo_kb_notes）仅做只读兼容，避免触发 kb.ts 的一次性迁移写入
 */
import { listMemory } from "../context/memory";
import { loadCards } from "../srs";
import { loadSubjects } from "../study";
import {
  adaptKbEntries,
  adaptMemoryItems,
  adaptStudyCards,
  adaptStudySubjects,
} from "./adapters";
import {
  KNOWLEDGE_SOURCES,
  type KnowledgeSourceId,
  type KnowledgeView,
  type KnowledgeWarning,
} from "./contract";

export interface KnowledgeViewInput {
  kbEntries?: readonly unknown[];
  studySubjects?: readonly unknown[];
  cards?: readonly unknown[];
  memoryItems?: readonly unknown[];
  now?: number;
}

export function buildKnowledgeView(input: KnowledgeViewInput = {}): KnowledgeView {
  const kb = adaptKbEntries(input.kbEntries || []);
  const study = adaptStudySubjects(input.studySubjects || []);
  const cards = adaptStudyCards(input.cards || []);
  const memory = adaptMemoryItems(input.memoryItems || []);
  const entries = [...kb.entries, ...study.entries, ...cards.entries, ...memory.entries];
  const warnings: KnowledgeWarning[] = [
    ...kb.warnings,
    ...study.warnings,
    ...cards.warnings,
    ...memory.warnings,
  ];
  const counts: Record<KnowledgeSourceId, number> = {
    kb: kb.entries.length,
    study: study.entries.length,
    srs: cards.entries.length,
    memory: memory.entries.length,
  };
  return {
    schemaVersion: 1,
    generatedAt: input.now ?? Date.now(),
    entries,
    sources: Object.values(KNOWLEDGE_SOURCES),
    counts,
    warnings,
  };
}

function readJsonArray(key: string): unknown[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 只读兼容：kimo_kb_entries 存在就以它为准；否则读取旧 key，但不写回、不删除。
 * 与 kb.ts 的迁移语义一致：只在「新版 key 从未存在」时看旧数据。
 */
function readKbEntriesReadOnly(): unknown[] {
  const current = readJsonArray("kimo_kb_entries");
  if (current !== null) return current;
  const legacyNotes = readJsonArray("kimo_kb_notes") || [];
  return legacyNotes.map((item, index) => {
    const obj =
      item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const createdAt =
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
        ? obj.createdAt
        : 0;
    return {
      id:
        typeof obj.id === "string" && obj.id
          ? obj.id
          : `legacy-note-${index}`,
      name: typeof obj.title === "string" ? obj.title : "",
      content: typeof obj.content === "string" ? obj.content : "",
      createdAt,
    };
  });
}

/** 读取当前本机数据并装配只读视图；全程不写任何 key */
export function loadKnowledgeView(now = Date.now()): KnowledgeView {
  return buildKnowledgeView({
    kbEntries: readKbEntriesReadOnly(),
    studySubjects: loadSubjects(),
    cards: loadCards(),
    memoryItems: listMemory(),
    now,
  });
}
