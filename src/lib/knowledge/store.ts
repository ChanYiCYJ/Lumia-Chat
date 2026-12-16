/**
 * 统一知识 store（第二阶段：只读内存快照，不写旧 key、不迁移数据）
 * ------------------------------------------------------------------
 * - 快照 = loadKnowledgeView() 的结果 + 单调 rev
 * - 数据层保存后 markKnowledgeDataChanged()；下次读取自动刷新快照（无需整页刷新）
 * - refresh 强制重新读取并通知订阅者
 * - 仅作为新视图/检索的数据源；旧路径（kb.ts/study.ts/srs.ts）完全不受影响
 */
import { getKnowledgeDataRevision } from "./invalidate";
import { loadKnowledgeView } from "./view";
import type { KnowledgeView } from "./contract";

export interface KnowledgeStoreSnapshot {
  view: KnowledgeView;
  /** 每次刷新递增；索引按它做缓存失效 */
  rev: number;
}

let snapshot: KnowledgeStoreSnapshot | null = null;
let rev = 0;
/** 上次构建快照时看到的数据变更版本 */
let dataRevision = -1;
const listeners = new Set<() => void>();

/**
 * 取当前快照：
 * - 首次读取构建
 * - 数据层有写入（revision 变化）时自动重建，保证同会话内检索立即可见
 * 自动重建不通知订阅者，避免在检索/渲染过程中触发额外渲染。
 */
export function getKnowledgeSnapshot(): KnowledgeStoreSnapshot {
  const current = getKnowledgeDataRevision();
  if (!snapshot) {
    rev += 1;
    snapshot = { view: loadKnowledgeView(), rev };
    dataRevision = current;
    return snapshot;
  }
  if (current !== dataRevision) {
    rev += 1;
    snapshot = { view: loadKnowledgeView(), rev };
    dataRevision = current;
  }
  return snapshot;
}

export function refreshKnowledgeStore(): KnowledgeStoreSnapshot {
  rev += 1;
  snapshot = { view: loadKnowledgeView(), rev };
  dataRevision = getKnowledgeDataRevision();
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
  dataRevision = -1;
  listeners.clear();
}
