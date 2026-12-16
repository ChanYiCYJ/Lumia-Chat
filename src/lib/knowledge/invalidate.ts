/**
 * 知识数据变更信号（数据写入 → store 快照 → 索引增量重建）
 * ------------------------------------------------------------------
 * - 各数据层的保存入口调用 markKnowledgeDataChanged()
 * - store 在下一次读取时比对 revision，自动刷新快照；索引据此增量重建
 * - 本模块不依赖任何数据层，避免 store/view 与 kb/study/srs/memory 形成循环依赖
 */
let revision = 0;

export function getKnowledgeDataRevision(): number {
  return revision;
}

/** 标记知识数据（KB/学习/卡片/记忆）已变更；仅递增内存版本，不读写 localStorage */
export function markKnowledgeDataChanged(): void {
  revision += 1;
}

/** 测试用：重置变更版本（不影响用户数据） */
export function resetKnowledgeDataRevisionForTests(): void {
  revision = 0;
}
