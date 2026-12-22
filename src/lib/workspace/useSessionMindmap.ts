/**
 * 会话导图 React 绑定：读取当前会话导图、订阅变更、提供节点编辑动作。
 * 只做状态桥接，合并/持久化逻辑全部在 mindmap / mindmapSync 里（两个 UI 分支共用）。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  addChildNode,
  flattenMindMap,
  loadMindMap,
  mindmapCounts,
  notifyMindMapChanged,
  removeNode,
  saveMindMap,
  subscribeMindMap,
  toggleNodeCollapsed,
  updateNodeContent,
} from "./mindmap";
import type { MindMapDoc, MindMapNodeStatus } from "./types";
import {
  rebuildSessionMindmap,
  type SessionMessageLike,
} from "./mindmapSync";

export interface SessionMindmapApi {
  doc: MindMapDoc;
  rows: ReturnType<typeof flattenMindMap>;
  counts: ReturnType<typeof mindmapCounts>;
  isEmpty: boolean;
  renameNode: (id: string, title: string) => void;
  editNode: (id: string, patch: { title?: string; summary?: string }) => void;
  setNodeStatus: (id: string, status: MindMapNodeStatus) => void;
  deleteNode: (id: string) => void;
  toggleCollapse: (id: string, collapsed?: boolean) => void;
  addChild: (parentId: string, title: string) => string;
  /** 按当前会话消息重新生成（失败重试 / 手动重建） */
  regenerate: (
    messages: SessionMessageLike[],
    sessionTitle?: string,
  ) => void;
}

export function useSessionMindmap(
  pageId: number,
  sessionId: string,
): SessionMindmapApi {
  const [doc, setDoc] = useState<MindMapDoc>(() =>
    loadMindMap(pageId, sessionId),
  );

  // 会话切换：立刻换成对应会话的导图（新建会话 = 空白）
  useEffect(() => {
    setDoc(loadMindMap(pageId, sessionId));
  }, [pageId, sessionId]);

  // 自动更新 / 其它视图编辑：只接收当前会话的通知
  useEffect(
    () =>
      subscribeMindMap((changed) => {
        if (changed && changed !== sessionId) return;
        setDoc(loadMindMap(pageId, sessionId));
      }),
    [pageId, sessionId],
  );

  // 跨标签页修改
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === `kimo_session_mindmap_${pageId}`) {
        setDoc(loadMindMap(pageId, sessionId));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [pageId, sessionId]);

  const commit = useCallback(
    (mutate: (doc: MindMapDoc) => MindMapDoc) => {
      setDoc((prev) => {
        const next = mutate(prev);
        if (next === prev) return prev;
        saveMindMap(pageId, next);
        notifyMindMapChanged(sessionId);
        return next;
      });
    },
    [pageId, sessionId],
  );

  const renameNode = useCallback(
    (id: string, title: string) => commit((d) => updateNodeContent(d, id, { title })),
    [commit],
  );
  const editNode = useCallback(
    (id: string, patch: { title?: string; summary?: string }) =>
      commit((d) => updateNodeContent(d, id, patch)),
    [commit],
  );
  const setNodeStatus = useCallback(
    (id: string, status: MindMapNodeStatus) =>
      commit((d) => updateNodeContent(d, id, { status })),
    [commit],
  );
  const deleteNode = useCallback(
    (id: string) => commit((d) => removeNode(d, id)),
    [commit],
  );
  const toggleCollapse = useCallback(
    (id: string, collapsed?: boolean) =>
      commit((d) => toggleNodeCollapsed(d, id, collapsed)),
    [commit],
  );
  const addChild = useCallback(
    (parentId: string, title: string) => {
      let created = "";
      commit((d) => {
        const result = addChildNode(d, parentId, title);
        created = result.nodeId;
        return result.doc;
      });
      return created;
    },
    [commit],
  );
  const regenerate = useCallback(
    (messages: SessionMessageLike[], sessionTitle?: string) => {
      rebuildSessionMindmap(pageId, { sessionId, sessionTitle, messages });
    },
    [pageId, sessionId],
  );

  const rows = useMemo(() => flattenMindMap(doc), [doc]);
  const counts = useMemo(() => mindmapCounts(doc), [doc]);

  return {
    doc,
    rows,
    counts,
    isEmpty: doc.nodes.length === 0,
    renameNode,
    editNode,
    setNodeStatus,
    deleteNode,
    toggleCollapse,
    addChild,
    regenerate,
  };
}
