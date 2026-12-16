/**
 * 知识库派生索引（P0 地基）
 * ------------------------------------------------------------------
 * 树行 / 标签 / 正反向链接 / 全文搜索一次构建，供左栏、洞察栏、命令面板与 KbPicker 共用。
 * - 纯函数 + 按 entries 版本记忆化的 hook
 * - 底层复用 kb.ts 的树函数与 kbVault.ts 的链接/搜索，避免两套规则
 */
import { useMemo, useSyncExternalStore } from "react";
import {
  buildKbTreeRows,
  kbEntrySort,
  kbParentKey,
  type KbTreeRowItem,
} from "../kb";
import {
  allTags,
  buildKbGraph,
  recentKb,
  searchKb,
  type KbGraph,
  type KbSearchHit,
} from "../kbVault";
import { getKbSnapshot, subscribeKb } from "./entriesStore";
import type { KbEntryRecord } from "./types";

export interface KbIndex {
  entries: KbEntryRecord[];
  byId: Map<string, KbEntryRecord>;
  /** 与 buildKbTreeRows 一致（未折叠；折叠是 UI 层状态） */
  treeRows: KbTreeRowItem[];
  tags: { tag: string; count: number }[];
  /** 某父键下的兄弟（已排序） */
  childrenOf: (parentKey: string) => KbEntryRecord[];
  /** 当前条目的出链/反链/死链；条目不存在返回 null */
  linksOf: (id: string) => KbGraph | null;
  search: (query: string, limit?: number) => KbSearchHit[];
  recent: (limit?: number) => KbEntryRecord[];
}

export function buildKbIndex(entries: KbEntryRecord[]): KbIndex {
  const byId = new Map<string, KbEntryRecord>();
  for (const e of entries) byId.set(e.id, e);

  const grouped = new Map<string, KbEntryRecord[]>();
  for (const e of entries) {
    const key = kbParentKey(e, entries);
    const arr = grouped.get(key);
    if (arr) arr.push(e);
    else grouped.set(key, [e]);
  }
  for (const arr of grouped.values()) arr.sort(kbEntrySort);

  const treeRows = buildKbTreeRows(entries);

  return {
    entries,
    byId,
    treeRows,
    tags: allTags(entries),
    childrenOf: (parentKey) => grouped.get(parentKey) || [],
    linksOf: (id) => {
      const active = byId.get(id);
      return active ? buildKbGraph(entries, active) : null;
    },
    search: (query, limit) => searchKb(entries, query, limit),
    recent: (limit) => recentKb(entries, limit),
  };
}

/** UI 用：entries 变化时重建索引（快照引用稳定，避免每次渲染重算） */
export function useKbIndex(): KbIndex {
  const snap = useSyncExternalStore(subscribeKb, getKbSnapshot, getKbSnapshot);
  return useMemo(() => buildKbIndex(snap.entries), [snap]);
}
