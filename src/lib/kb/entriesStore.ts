/**
 * 知识库条目存储（P0 地基）
 * ------------------------------------------------------------------
 * - 唯一持久化入口：localStorage `kimo_kb_entries`（格式不变）
 * - 新增 `kimo_kb_entries_rev` 修订号：读-改-写前比对，避免多标签页并发静默覆盖
 *   （与 srs.ts 的 mutateCards 同思路；不引入事务）
 * - 提供 useSyncExternalStore 可用的稳定快照与订阅（UI 迁移在 P1）
 * - 编辑器草稿只存内存，flush 时才落盘（UI 接防抖在 P4；当前调用方行为不变）
 */
import { notifyStorageError } from "../storageGuard";
import type { KbEntryRecord } from "./types";

const ENTRIES_KEY = "kimo_kb_entries";
/** 旧版「自定义笔记」存储（仅一次性迁移用；新版知识库不再读写它） */
const LEGACY_NOTES_KEY = "kimo_kb_notes";
const LEGACY_PROMPTS_KEY = "kimo_agent_prompts";
const REV_KEY = "kimo_kb_entries_rev";
const CHANGED_EVENT = "kimo:kb:entries-changed";

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function readRev(): number {
  try {
    const v = Number(localStorage.getItem(REV_KEY) || 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

interface LegacyNote {
  id?: string;
  title?: string;
  content?: string;
  createdAt?: number;
}

function readLegacyNotes(): LegacyNote[] {
  try {
    const r = JSON.parse(localStorage.getItem(LEGACY_NOTES_KEY) || "[]");
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
}

/** 读取知识条目（本机唯一数据源）。仅当存储键「从未存在」时，才把旧数据迁移过来 */
export function loadKbEntries(): KbEntryRecord[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(ENTRIES_KEY);
    if (raw !== null) {
      const r = JSON.parse(raw || "[]");
      return Array.isArray(r) ? r : [];
    }
  } catch {
    /* 落到迁移分支 */
  }
  return migrateLegacyEntries();
}

/** 一次性迁移：kimo_agent_prompts + kimo_kb_notes → kimo_kb_entries（之后不再读写旧 key） */
function migrateLegacyEntries(): KbEntryRecord[] {
  const out: KbEntryRecord[] = [];
  try {
    const prompts = JSON.parse(
      localStorage.getItem(LEGACY_PROMPTS_KEY) || "[]",
    );
    if (Array.isArray(prompts)) {
      for (const p of prompts as Record<string, unknown>[]) {
        const createdAt = Number(p.createdAt) || Date.now();
        out.push({
          id: "p_" + createdAt,
          name: String(p.name || ""),
          content: String(p.content || ""),
          createdAt,
        });
      }
    }
  } catch {
    /* 忽略 */
  }
  for (const n of readLegacyNotes()) {
    out.push({
      id: (typeof n.id === "string" && n.id) || uid(),
      name: n.title || "",
      content: n.content || "",
      createdAt: Number(n.createdAt) || Date.now(),
    });
  }
  if (!out.length) return [];
  try {
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(out));
    localStorage.removeItem(LEGACY_PROMPTS_KEY);
    // 迁移完成即清掉旧笔记 key，避免以后清空知识库时又被迁移回来
    localStorage.removeItem(LEGACY_NOTES_KEY);
  } catch {
    /* 忽略 */
  }
  return out;
}

/** 条目变更通知（store 订阅 + 旧的自定义事件，后者保留给尚未迁移的 AgentPanel） */
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | undefined;

function notify(): void {
  if (notifyTimer) return;
  // 延后通知：调用点可能在 setState updater 中，同步派发会触发跨组件渲染期更新
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined;
    listeners.forEach((l) => {
      try {
        l();
      } catch {
        /* 订阅方异常不影响写入 */
      }
    });
    try {
      window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
    } catch {
      /* 非浏览器环境忽略 */
    }
  }, 0);
}

/** 知识条目唯一写入入口（调用方负责自身 state 更新；Notion 同步见 kbStore） */
export function writeKbEntries(entries: KbEntryRecord[]): void {
  try {
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(entries));
  } catch {
    notifyStorageError(ENTRIES_KEY);
  }
  try {
    localStorage.setItem(REV_KEY, String(readRev() + 1));
  } catch {
    /* 修订号写失败不影响主数据；下面 invalidate 仍让内存快照刷新 */
  }
  invalidateSnapshot();
  notify();
}

// ================= 订阅与稳定快照 =================

export interface KbEntriesSnapshot {
  entries: KbEntryRecord[];
  rev: number;
}

let cached: KbEntriesSnapshot | null = null;
let storageBound = false;

function invalidateSnapshot(): void {
  cached = null;
}

function bindStorageListener(): void {
  if (storageBound || typeof window === "undefined") return;
  storageBound = true;
  window.addEventListener("storage", (e) => {
    if (e.key !== ENTRIES_KEY && e.key !== REV_KEY) return;
    invalidateSnapshot();
    if (notifyTimer) return;
    notify();
  });
}

/** useSyncExternalStore 用：同一版本返回同一引用，写入后失效 */
export function getKbSnapshot(): KbEntriesSnapshot {
  if (!cached) cached = { entries: loadKbEntries(), rev: readRev() };
  return cached;
}

export function subscribeKb(fn: () => void): () => void {
  bindStorageListener();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 读-改-写：写前发现别的标签页改过（修订号变化）就重读重算，最多 3 次。
 * 返回 null 表示 mutator 主动放弃（与 srs.mutateCards 语义一致）。
 */
export function mutateKbEntries(
  mutator: (entries: KbEntryRecord[]) => KbEntryRecord[] | null,
): KbEntryRecord[] | null {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const rev = readRev();
    const entries = loadKbEntries();
    const out = mutator(entries);
    if (!out) return null;
    if (readRev() !== rev) continue;
    writeKbEntries(out);
    return out;
  }
  return null;
}

// ================= 编辑器草稿（内存，flush 落盘） =================

interface KbDraftValue {
  content: string;
  /** 调用方已完成标题推导时一并带上（保持 titleLocked 语义） */
  name?: string;
}

const drafts = new Map<string, KbDraftValue>();

export function setKbDraft(
  entryId: string,
  content: string,
  name?: string,
): void {
  drafts.set(entryId, name === undefined ? { content } : { content, name });
}

export function getKbDraft(entryId: string): KbDraftValue | undefined {
  return drafts.get(entryId);
}

export function hasKbDraft(entryId: string): boolean {
  return drafts.has(entryId);
}

/** 丢失前的兜底：把内存草稿写入条目（可选单个 id；不传 = 全部） */
export function flushKbDraft(entryId?: string): KbEntryRecord[] | null {
  if (entryId) {
    const d = drafts.get(entryId);
    if (!d) return null;
    const out = mutateKbEntries((entries) =>
      entries.map((e) =>
        e.id === entryId
          ? { ...e, content: d.content, ...(d.name !== undefined ? { name: d.name } : {}) }
          : e,
      ),
    );
    // 写成功才丢弃草稿，避免修订号冲突重试失败时丢内容
    if (out) drafts.delete(entryId);
    return out;
  }
  if (!drafts.size) return null;
  const batch = new Map(drafts);
  const out = mutateKbEntries((entries) =>
    entries.map((e) => {
      const d = batch.get(e.id);
      if (!d) return e;
      return { ...e, content: d.content, ...(d.name !== undefined ? { name: d.name } : {}) };
    }),
  );
  if (out) {
    for (const id of batch.keys()) drafts.delete(id);
  }
  return out;
}

/** 离开/隐藏前的统一落盘入口（当前写已是同步，保留给 P4 防抖接线） */
export function flushKbEntries(): void {
  flushKbDraft();
}

/** 测试用：清空快照缓存与内存草稿（不触碰 localStorage） */
export function resetKbEntriesCache(): void {
  cached = null;
  drafts.clear();
}
