/**
 * 知识库 × Notion 三方合并判定（P0 地基，纯函数）
 * ------------------------------------------------------------------
 * 原则（已与用户确认）：双向合并；只有「单边变更」允许自动同步，
 * 任何双边变更一律返回 conflict，由用户逐条选择，绝不静默覆盖。
 *
 * 基线由三部分组成：
 *   - notionSyncedAt：上次成功同步时间
 *   - notionRemoteEditedAt：上次拉取到的远端 lastEdited（缺省回退 notionSyncedAt）
 *   - notionSyncedHash / base.hash：上次同步时的内容指纹（有则优先，避免时间戳误报）
 *
 * P0 只实现判定，不接线 UI/网络；字段全部可选，旧数据按保守规则处理。
 */
import type { KbConflictKind, KbEntryRecord } from "./types";

export interface MergeRemote {
  id: string;
  title: string;
  /** Notion 页面 lastEdited（ISO 字符串已解析为毫秒时间戳） */
  lastEdited: number;
  content: string;
  /** 远端父页面 id（可选；用于 parent 冲突） */
  parentId?: string;
}

export interface MergeBase {
  content: string;
  syncedAt?: number;
  hash?: string;
}

export interface MergeInput {
  local?: KbEntryRecord;
  remote?: MergeRemote;
  /** 上次同步基线；缺省时回退 local.notionSyncedHash */
  base?: MergeBase;
  /** 本地删除墓碑（T3.5）；有值表示本地已删、等待与远端对账 */
  localTombstone?: { deletedAt: number };
}

export type MergeDecision =
  | { type: "in-sync" }
  /** 仅本地变更：推送到 Notion */
  | { type: "push-local" }
  /** 仅远端变更：用远端覆盖本地 */
  | { type: "fast-forward-local" }
  /** 本地新增（无 notionId）：在 Notion 创建 */
  | { type: "create-remote" }
  /** 远端新增：导入本地 */
  | { type: "import-remote" }
  /** 远端已删除且本地未改：删除本地 */
  | { type: "delete-local" }
  /** 本地已删除且远端未改：删除远端 */
  | { type: "delete-remote" }
  /** 需要用户逐条处理 */
  | { type: "conflict"; kinds: KbConflictKind[] };

/**
 * FNV-1a 32 位内容指纹（十六进制）。
 * 只用于「内容是否变化」的比较，不用于安全场景。
 */
export function contentHash(text: string): string {
  let hash = 0x811c9dc5;
  const s = text || "";
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function localTouchedAt(local: KbEntryRecord): number {
  return local.localUpdatedAt ?? local.createdAt;
}

export function decideMerge(input: MergeInput): MergeDecision {
  const { local, remote, base, localTombstone } = input;

  // 本地已删除（墓碑）：只对账，不参与内容合并
  if (!local && localTombstone) {
    if (!remote) return { type: "in-sync" };
    return remote.lastEdited <= localTombstone.deletedAt
      ? { type: "delete-remote" }
      : { type: "conflict", kinds: ["local-deleted"] };
  }

  if (!local) {
    return remote ? { type: "import-remote" } : { type: "in-sync" };
  }

  if (!remote) {
    // 本地新增（从未同步）→ 去 Notion 创建
    if (!local.notionId) return { type: "create-remote" };
    return hasLocalChanged(local, base)
      ? { type: "conflict", kinds: ["remote-deleted"] }
      : { type: "delete-local" };
  }

  // 本地未同步但远端已有同标题页面：不自动合并，交给用户决定关联还是新建
  if (!local.notionId) {
    return { type: "conflict", kinds: ["title"] };
  }

  const syncedAt = local.notionSyncedAt;
  const baseHash = base?.hash ?? local.notionSyncedHash;
  const localHash = contentHash(local.content);
  const remoteHash = contentHash(remote.content);
  const titleDiff = local.name !== remote.title;
  const parentDiff =
    remote.parentId !== undefined &&
    (local.notionParentId || "") !== (remote.parentId || "");

  // 无同步时间基线（旧数据/异常）：内容一致视为同步，否则保守冲突
  if (syncedAt === undefined) {
    const kinds: KbConflictKind[] = [];
    if (localHash !== remoteHash) kinds.push("content");
    if (titleDiff) kinds.push("title");
    if (parentDiff) kinds.push("parent");
    return kinds.length ? { type: "conflict", kinds } : { type: "in-sync" };
  }

  const remoteBaseline = local.notionRemoteEditedAt ?? syncedAt;
  let localChanged = localTouchedAt(local) > syncedAt;
  let remoteChanged = remote.lastEdited > remoteBaseline;
  // 指纹相同 → 时间戳变化不算内容变化（避免保存/格式化导致的误报）
  if (baseHash && baseHash === localHash) localChanged = false;
  if (baseHash && baseHash === remoteHash) remoteChanged = false;

  if (localChanged && remoteChanged) {
    const kinds: KbConflictKind[] = [];
    if (localHash !== remoteHash) kinds.push("content");
    if (titleDiff) kinds.push("title");
    if (parentDiff) kinds.push("parent");
    return kinds.length
      ? { type: "conflict", kinds }
      : { type: "in-sync" };
  }

  // 单边变更：标题锁定且远端改了标题，仍需用户确认
  if (local.titleLocked && titleDiff) {
    return { type: "conflict", kinds: ["title"] };
  }

  if (remoteChanged) return { type: "fast-forward-local" };
  if (localChanged) return { type: "push-local" };

  // 时间戳都没变但内容/标题有差异（时钟漂移、旧数据）→ 保守冲突
  const kinds: KbConflictKind[] = [];
  if (localHash !== remoteHash) kinds.push("content");
  if (titleDiff) kinds.push("title");
  if (parentDiff) kinds.push("parent");
  return kinds.length ? { type: "conflict", kinds } : { type: "in-sync" };
}

function hasLocalChanged(
  local: KbEntryRecord,
  base?: MergeBase,
): boolean {
  const syncedAt = local.notionSyncedAt;
  if (syncedAt === undefined) return true;
  if (localTouchedAt(local) <= syncedAt) return false;
  const baseHash = base?.hash ?? local.notionSyncedHash;
  return !(baseHash && baseHash === contentHash(local.content));
}
