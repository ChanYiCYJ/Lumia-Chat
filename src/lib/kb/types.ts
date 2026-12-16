/**
 * 知识库共享类型（P0 地基）
 * - 单一来源：KbEntryRecord 定义在此，kb.ts 继续 re-export，调用方无需改 import
 * - 冲突模型为 T3.1 预留：新增字段全部可选，旧数据缺省即兼容
 */

export interface KbEntryRecord {
  id: string;
  name: string;
  content: string;
  createdAt: number;
  /** 已同步到的 Notion 页面 id（双写/删除时使用）；未同步时缺省 */
  notionId?: string;
  /** 最近一次成功同步到 Notion 的时间戳（拉取时判断是否被 Notion 侧更新覆盖） */
  notionSyncedAt?: number;
  /** Content access 根页面 id（该条目所属根；1 根=整个知识库，≥2 根=按根分类） */
  notionRootId?: string;
  /** Content access 根页面标题（分类组名） */
  notionRootName?: string;
  /** 父页面 id（子页面有值；用于知识库内子页面树嵌套） */
  notionParentId?: string;
  /** 父页面标题 */
  notionParentName?: string;
  /** 本地父条目 id（未同步页面的父子关系；已同步页面用 notionParentId 关联 Notion 父页） */
  parentId?: string;
  /** 本地排序序号（同父兄弟重排用；Notion API 无法设置子页面顺序，仅本地持久化） */
  order?: number;
  /** 手动重命名后锁定标题（正文 H1/首行变化不再覆盖 name；可在 UI「恢复自动标题」解锁） */
  titleLocked?: boolean;
  /**
   * 本地内容最后修改时间（T3.1 引入，冲突判定用；旧数据缺省）
   * P0 只声明字段，不写入，避免依赖待拍板项。
   */
  localUpdatedAt?: number;
  /** 上次成功同步时的内容指纹（T3.1，短哈希） */
  notionSyncedHash?: string;
  /** 上次从 Notion 拉取到的 lastEdited（T3.1，用于三方比较） */
  notionRemoteEditedAt?: number;
}

/** 冲突维度；一个条目可同时命中多个维度 */
export type KbConflictKind =
  | "content"
  | "title"
  | "parent"
  | "remote-deleted"
  | "local-deleted";

/**
 * 一条待用户处理的冲突快照（T3.1/T3.2 使用；P0 只定义类型）
 * 内容为检测时刻的只读快照，不随 store 变化，避免对比过程中被后台同步改写。
 */
export interface KbConflict {
  /** `${entryId}:${notionId}:${kind}`，稳定可去重 */
  id: string;
  entryId: string;
  notionId?: string;
  title: string;
  kind: KbConflictKind;
  local: { name: string; content: string; updatedAt?: number };
  remote: { name: string; content: string; lastEdited?: number };
  /** 三方合并基线（上次同步时的内容），用于 diff */
  base?: { content: string; syncedAt?: number };
  detectedAt: number;
}
