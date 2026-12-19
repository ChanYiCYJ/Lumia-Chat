/**
 * 统一工作区状态：聚合列表 + 搜索/筛选 + 选中项，供两种 UI 分支共用。
 * 数据仍来自各原有存储，本 Hook 只负责读取与刷新，不写业务数据。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  filterWorkspaceItems,
  loadWorkspaceItems,
  subscribeWorkspace,
  workspaceCounts,
  workspaceTags,
} from "./items";
import type { WorkspaceItem, WorkspaceItemKind } from "./types";

export interface WorkspaceApi {
  items: WorkspaceItem[];
  filtered: WorkspaceItem[];
  counts: Record<WorkspaceItemKind | "all", number>;
  tags: { tag: string; count: number }[];
  query: string;
  kind: WorkspaceItemKind | "all";
  tag?: string;
  selected?: WorkspaceItem;
  error?: string;
  setQuery: (v: string) => void;
  setKind: (v: WorkspaceItemKind | "all") => void;
  setTag: (v?: string) => void;
  select: (key: string | null) => void;
  refresh: () => void;
  clearFilters: () => void;
}

export function useWorkspace(pageId: number): WorkspaceApi {
  const [state, setState] = useState(() => loadWorkspaceItems(pageId));
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<WorkspaceItemKind | "all">("all");
  const [tag, setTag] = useState<string | undefined>();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setState(loadWorkspaceItems(pageId));
  }, [pageId]);

  useEffect(() => {
    setState(loadWorkspaceItems(pageId));
    setSelectedKey(null);
  }, [pageId]);

  useEffect(() => subscribeWorkspace(refresh), [refresh]);

  const items = state.items;
  const filtered = useMemo(
    () => filterWorkspaceItems(items, { query, kind, tag }),
    [items, query, kind, tag],
  );
  const counts = useMemo(() => workspaceCounts(items), [items]);
  const tags = useMemo(() => workspaceTags(items), [items]);
  const selected = useMemo(
    () => items.find((item) => item.key === selectedKey),
    [items, selectedKey],
  );

  const clearFilters = useCallback(() => {
    setQuery("");
    setKind("all");
    setTag(undefined);
  }, []);

  return {
    items,
    filtered,
    counts,
    tags,
    query,
    kind,
    tag,
    selected,
    error: state.error,
    setQuery,
    setKind,
    setTag,
    select: setSelectedKey,
    refresh,
    clearFilters,
  };
}
