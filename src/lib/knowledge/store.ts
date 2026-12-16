/**
 * 统一知识 store（第二阶段：只读内存快照，不写旧 key、不迁移数据）
 * ------------------------------------------------------------------
 * - 快照 = loadKnowledgeView() 的结果 + 单调 rev
 * - refresh 重新读取现有 localStorage 并通知订阅者
 * - 仅作为新视图/检索的数据源；旧路径（kb.ts/study.ts/srs.ts）完全不受影响
 */
import { loadKnowledgeView } from "./view";
import type { KnowledgeView } from "./contract";

export interface KnowledgeStoreSnapshot {
  view: KnowledgeView;
  /** 每次 refresh 递增；索引按它做缓存失效 */
  rev: number;
}

let snapshot: KnowledgeStoreSnapshot | null = null;
let rev = 0;
const listeners = new Set<() => void>();

export function getKnowledgeSnapshot(): KnowledgeStoreSnapshot {
  if (!snapshot) {
    rev += 1;
    snapshot = { view: loadKnowledgeView(), rev };
  }
  return snapshot;
}

export function refreshKnowledgeStore(): KnowledgeStoreSnapshot {
  rev += 1;
  snapshot = { view: loadKnowledgeView(), rev };
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* 订阅方异常不影响数据 */
    }
  });
  return snapshot;
}

export function subscribeKnowledge(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 测试用：清空快照与订阅（不触碰 localStorage） */
export function resetKnowledgeStoreForTests(): void {
  snapshot = null;
  listeners.clear();
}
