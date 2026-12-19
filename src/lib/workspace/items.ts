/**
 * 统一工作区索引：把「资料（知识库）」「学习（科目/知识点）」「产物」聚成同一份列表。
 * ------------------------------------------------------------------
 * 只读聚合：不搬动、不改写任何原有存储，原来的知识库 / 学习库 / 产物页面照常工作。
 * 所有构建函数都是纯函数，读取版本由 loadWorkspaceItems 单独负责，方便单测。
 */

import {
  artifactKindLabel,
  artifactSnippet,
  artifactSummary,
  type Artifact,
} from "../artifacts";
import { loadKbEntries, type KbEntryRecord } from "../kb";
import { loadSubjects, subjectProgress, type StudySubject } from "../study";
import {
  WORKSPACE_KIND_LABEL,
  WORKSPACE_KIND_ORDER,
  type WorkspaceFilter,
  type WorkspaceItem,
  type WorkspaceItemKind,
} from "./types";

/** 会话标题表：由 AIChat 的会话列表推导（产物需要标注来自哪个会话） */
export type SessionTitleMap = Record<string, string>;

/** 一条资料正文的摘要长度（列表用，避免长文撑爆列表） */
const KB_SNIPPET = 96;

function normalizeText(raw: string): string {
  return (raw || "").replace(/\s+/g, " ").trim();
}

function kbSummary(content: string): string {
  const text = artifactSnippet(content || "", KB_SNIPPET);
  return text || "知识库条目";
}

/** 知识库条目 → 工作区条目（Notion 同步状态作为标签） */
export function kbItemFromEntry(entry: KbEntryRecord): WorkspaceItem {
  const notion = entry.notionId ? "Notion" : "本地";
  return {
    key: `material:${entry.id}`,
    kind: "material",
    subtype: entry.notionId ? "notion" : "local",
    title: entry.name || "未命名条目",
    summary: kbSummary(entry.content),
    tags: [notion],
    createdAt: entry.createdAt || 0,
    updatedAt: entry.notionSyncedAt || entry.createdAt || 0,
    ref: { type: "kb", id: entry.id },
  };
}

/** 学习科目 → 工作区条目（进度作为摘要与标签） */
export function studyItemFromSubject(subject: StudySubject): WorkspaceItem {
  const progress = subjectProgress(subject);
  const nodes = subject.nodes.length;
  return {
    key: `study:${subject.id}`,
    kind: "study",
    subtype: "subject",
    title: subject.name || "未命名科目",
    summary:
      subject.goal?.trim() ||
      (nodes ? `${nodes} 个知识点，已完成 ${progress.done} 个` : "还没有知识点"),
    tags: progress.pct >= 100 ? ["已完成"] : progress.done ? ["进行中"] : ["未开始"],
    createdAt: subject.createdAt || 0,
    updatedAt: subject.nodes.reduce(
      (max, n) => Math.max(max, n.updatedAt || 0),
      subject.createdAt || 0,
    ),
    ref: { type: "study", id: subject.id },
    progress: { done: progress.done, total: progress.total, pct: progress.pct },
  };
}

/** 产物 → 工作区条目（带来源会话，便于跳回对应会话） */
export function artifactItemFromArtifact(
  artifact: Artifact,
  sessionTitle?: string,
): WorkspaceItem {
  return {
    key: `artifact:${artifact.sessionId}:${artifact.id}`,
    kind: "artifact",
    subtype: artifact.kind,
    title: artifact.title || "未命名产物",
    summary: artifactSummary(artifact),
    tags: [artifactKindLabel(artifact.kind)],
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
    sessionId: artifact.sessionId,
    sessionTitle,
    ref: {
      type: "artifact",
      id: artifact.id,
      sessionId: artifact.sessionId,
    },
  };
}

export interface BuildWorkspaceInput {
  kbEntries?: KbEntryRecord[];
  subjects?: StudySubject[];
  /** 全部会话的产物（Record<sessionId, Artifact[]>） */
  artifactsBySession?: Record<string, Artifact[]>;
  sessionTitles?: SessionTitleMap;
}

/**
 * 构建统一列表。
 * 排序：更新时间倒序（同类内），再按大类顺序 资料 → 学习 → 产物，保证界面稳定。
 */
export function buildWorkspaceItems(input: BuildWorkspaceInput): WorkspaceItem[] {
  const out: WorkspaceItem[] = [];
  for (const entry of input.kbEntries || []) {
    if (!entry?.id) continue;
    out.push(kbItemFromEntry(entry));
  }
  for (const subject of input.subjects || []) {
    if (!subject?.id) continue;
    out.push(studyItemFromSubject(subject));
  }
  for (const [sessionId, list] of Object.entries(input.artifactsBySession || {})) {
    for (const artifact of list || []) {
      if (!artifact?.id) continue;
      out.push(artifactItemFromArtifact(artifact, input.sessionTitles?.[sessionId]));
    }
  }
  const kindRank = new Map(WORKSPACE_KIND_ORDER.map((k, i) => [k, i]));
  return out.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      (kindRank.get(a.kind) ?? 0) - (kindRank.get(b.kind) ?? 0) ||
      a.title.localeCompare(b.title, "zh-CN"),
  );
}

/** 关键词匹配：标题 / 摘要 / 标签，忽略大小写 */
function matchesQuery(item: WorkspaceItem, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return (
    item.title.toLowerCase().includes(needle) ||
    item.summary.toLowerCase().includes(needle) ||
    item.tags.some((t) => t.toLowerCase().includes(needle))
  );
}

export function filterWorkspaceItems(
  items: WorkspaceItem[],
  filter: WorkspaceFilter,
): WorkspaceItem[] {
  const q = filter.query.trim();
  return items.filter(
    (item) =>
      (filter.kind === "all" || item.kind === filter.kind) &&
      (!filter.tag || item.tags.includes(filter.tag)) &&
      matchesQuery(item, q),
  );
}

/** 各类计数（筛选 chip 用；始终基于全部条目，不受当前筛选影响） */
export function workspaceCounts(
  items: WorkspaceItem[],
): Record<WorkspaceItemKind | "all", number> {
  const counts: Record<WorkspaceItemKind | "all", number> = {
    all: items.length,
    material: 0,
    study: 0,
    artifact: 0,
  };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

/** 标签清单（按出现次数倒序，最多 max 个） */
export function workspaceTags(
  items: WorkspaceItem[],
  max = 8,
): { tag: string; count: number }[] {
  const map = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.tags) map.set(tag, (map.get(tag) || 0) + 1);
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"))
    .slice(0, max);
}

/** 分类标题（UI 分组用） */
export function workspaceKindLabel(kind: WorkspaceItemKind): string {
  return WORKSPACE_KIND_LABEL[kind] ?? "内容";
}

/** 读取会话标题表（与 AIChat 的 SESSION_STORAGE 保持同一 key 约定） */
export function loadSessionTitles(pageId: number): SessionTitleMap {
  try {
    const raw = localStorage.getItem(`kimo_chat_sessions_${pageId}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return {};
    const out: SessionTitleMap = {};
    for (const s of parsed as { id?: string; title?: string }[]) {
      if (s?.id) out[s.id] = normalizeText(s.title || "") || "未命名会话";
    }
    return out;
  } catch {
    return {};
  }
}

/** 读取全部会话产物（不改写原存储） */
export function loadArtifactsBySession(
  pageId: number,
): Record<string, Artifact[]> {
  try {
    const raw = localStorage.getItem(`kimo_ai_artifacts_${pageId}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, Artifact[]> = {};
    for (const [sessionId, list] of Object.entries(
      parsed as Record<string, Artifact[]>,
    )) {
      if (Array.isArray(list)) out[sessionId] = list.filter((a) => !!a?.id);
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 从 localStorage 读取并构建工作区列表。
 * 读取失败时返回空列表 + error（UI 展示可重试的错误态），不影响其他页面。
 */
export function loadWorkspaceItems(pageId: number): {
  items: WorkspaceItem[];
  error?: string;
} {
  try {
    return {
      items: buildWorkspaceItems({
        kbEntries: loadKbEntries(),
        subjects: loadSubjects(),
        artifactsBySession: loadArtifactsBySession(pageId),
        sessionTitles: loadSessionTitles(pageId),
      }),
    };
  } catch (e) {
    return {
      items: [],
      error: e instanceof Error ? e.message : "工作区数据读取失败",
    };
  }
}

export interface WorkspaceItemDetail {
  content: string;
  meta?: string;
}

/**
 * 读取条目正文（详情面板 / 导出用）。
 * 数据来源仍是各自原有存储：资料读 kimo_kb_entries、学习读科目、产物读会话产物。
 */
export function loadItemDetail(
  item: WorkspaceItem,
  pageId: number,
): WorkspaceItemDetail {
  try {
    if (item.kind === "material") {
      const entry = loadKbEntries().find((e) => e.id === item.ref.id);
      if (!entry) return { content: "条目已不存在（可能已在知识库中删除）" };
      return {
        content: entry.content || "（空条目）",
        meta: entry.notionId ? "已同步 Notion" : "仅本地保存",
      };
    }
    if (item.kind === "study") {
      const subject = loadSubjects().find((s) => s.id === item.ref.id);
      if (!subject) return { content: "科目已不存在（可能已在学习库中删除）" };
      const lines = subject.nodes.length
        ? subject.nodes.map(
            (n, i) =>
              `${i + 1}. ${n.title}（${n.status === "done" ? "已完成" : n.status === "doing" ? "进行中" : "未开始"}）`,
          )
        : ["还没有知识点"];
      return {
        content: [subject.goal ? `目标：${subject.goal}` : "", ...lines]
          .filter(Boolean)
          .join("\n"),
        meta: `共 ${subject.nodes.length} 个知识点`,
      };
    }
    const artifact = (loadArtifactsBySession(pageId)[item.ref.sessionId || ""] || []).find(
      (a) => a.id === item.ref.id,
    );
    if (!artifact) {
      return {
        content: "产物内容已不在当前浏览范围（可能属于其它会话或已删除）",
        meta: item.sessionTitle ? `来自会话「${item.sessionTitle}」` : undefined,
      };
    }
    return {
      content: artifact.content || "（空产物）",
      meta: `${artifact.sources?.length || 0} 条来源`,
    };
  } catch (e) {
    return { content: e instanceof Error ? e.message : "内容读取失败" };
  }
}

/** 工作区数据变更信号（自身操作写完后通知其它视图刷新） */export const WORKSPACE_CHANGED_EVENT = "kimo:workspace:changed";

export function notifyWorkspaceChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(WORKSPACE_CHANGED_EVENT));
  } catch {
    /* 非浏览器环境忽略 */
  }
}

/** 订阅工作区数据变化（知识库写入 / 本模块主动通知 / 跨标签页 storage） */
export function subscribeWorkspace(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (!e.key || /kimo_(kb_entries|study_v1|ai_artifacts_)/.test(e.key)) {
      listener();
    }
  };
  window.addEventListener(WORKSPACE_CHANGED_EVENT, listener);
  window.addEventListener("kimo:kb:entries-changed", listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(WORKSPACE_CHANGED_EVENT, listener);
    window.removeEventListener("kimo:kb:entries-changed", listener);
    window.removeEventListener("storage", onStorage);
  };
}
