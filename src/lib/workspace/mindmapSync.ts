/**
 * 会话导图同步：流式完成后的自动更新、失败兜底、按会话重建
 * ------------------------------------------------------------------
 * 约束：
 * - 只在助手回复完成后调用（AIChat 在 settled 分支触发），且全程 try/catch：
 *   任何异常只把导图标记为 error，绝不向上抛，聊天回复不受影响。
 * - 同一轮（同 assistantMessageId）重复触发直接跳过；重试/切换会话用消息 id 去重，
 *   不会产生重复节点。
 * - 自动解析是确定性的（见 mindmapExtract），不额外消耗模型额度。
 */

import { listArtifacts } from "../artifacts";
import { loadKbEntries } from "../kb";
import { loadSubjects } from "../study";
import {
  applyDelta,
  emptyMindMap,
  loadMindMap,
  notifyMindMapChanged,
  saveMindMap,
} from "./mindmap";
import type { MindMapDoc } from "./types";
import { extractTurnDelta, type ExtractCandidate, type TurnExtractInput } from "./mindmapExtract";

export interface TurnRecord {
  sessionId: string;
  sessionTitle?: string;
  userText: string;
  assistantText: string;
  userMessageId?: string;
  assistantMessageId: string;
  turnId?: string;
}

export interface MindmapSyncResult {
  ok: boolean;
  /** 已处理过同一轮，未写入 */
  skipped?: boolean;
  error?: string;
  doc?: MindMapDoc;
}

interface Candidates {
  artifacts: ExtractCandidate[];
  kb: ExtractCandidate[];
  study: ExtractCandidate[];
}

/** 读取本会话段落可引用的资料/产物候选（只用于标题匹配，读失败按空处理） */
function collectCandidates(pageId: number, sessionId: string): Candidates {
  try {
    return {
      artifacts: listArtifacts(pageId, sessionId).map((a) => ({
        id: a.id,
        title: a.title,
      })),
      kb: loadKbEntries().map((e) => ({ id: e.id, title: e.name })),
      study: loadSubjects().map((s) => ({ id: s.id, title: s.name })),
    };
  } catch {
    return { artifacts: [], kb: [], study: [] };
  }
}

function markError(pageId: number, sessionId: string, error: string): MindMapDoc {
  const doc = loadMindMap(pageId, sessionId);
  const next: MindMapDoc = { ...doc, status: "error", error };
  saveMindMap(pageId, next);
  notifyMindMapChanged(sessionId);
  return next;
}

function runExtract(
  sessionId: string,
  input: TurnExtractInput,
  base: MindMapDoc,
): MindMapDoc {
  const delta = extractTurnDelta(input);
  let next = base;
  if (!next.nodes.length) {
    next = emptyMindMap(sessionId);
  }
  next = applyDelta(next, delta);
  return next;
}

/**
 * 一轮回复完成后：把本轮增量合并进当前会话导图。
 * 没有可抽取内容时只更新时间戳，不创建空节点。
 */
export function syncTurnToMindmap(
  pageId: number,
  turn: TurnRecord,
): MindmapSyncResult {
  const sessionId = turn.sessionId;
  if (!sessionId || !turn.assistantMessageId) return { ok: false };
  try {
    const current = loadMindMap(pageId, sessionId);
    if (current.lastAssistantMessageId === turn.assistantMessageId) {
      return { ok: true, skipped: true, doc: current };
    }
    if (!(turn.assistantText || "").trim()) {
      return { ok: true, skipped: true, doc: current };
    }
    const candidates = collectCandidates(pageId, sessionId);
    const next = runExtract(
      sessionId,
      {
        sessionId,
        sessionTitle: turn.sessionTitle,
        userText: turn.userText,
        assistantText: turn.assistantText,
        userMessageId: turn.userMessageId,
        assistantMessageId: turn.assistantMessageId,
        turnId: turn.turnId,
        ...candidates,
      },
      current,
    );
    const saved: MindMapDoc = {
      ...next,
      status: "ready",
      error: undefined,
      lastAssistantMessageId: turn.assistantMessageId,
      updatedAt: Date.now(),
    };
    saveMindMap(pageId, saved);
    notifyMindMapChanged(sessionId);
    return { ok: true, doc: saved };
  } catch (e) {
    const message = e instanceof Error ? e.message : "导图更新失败";
    markError(pageId, sessionId, message);
    return { ok: false, error: message };
  }
}

export interface SessionMessageLike {
  role: "user" | "assistant";
  content: string;
  id?: string;
  turnId?: string;
  error?: boolean;
}

export interface RebuildInput {
  sessionId: string;
  sessionTitle?: string;
  messages: SessionMessageLike[];
}

/**
 * 按当前会话重新生成导图（刷新恢复 / 失败重试 / 用户主动重建共用）。
 * 保留用户手动编辑过的节点（edited=true），其余按每轮内容重建。
 */
export function rebuildSessionMindmap(
  pageId: number,
  input: RebuildInput,
): MindmapSyncResult {
  const { sessionId } = input;
  if (!sessionId) return { ok: false };
  try {
    const candidates = collectCandidates(pageId, sessionId);
    const previous = loadMindMap(pageId, sessionId);
    const manual = previous.nodes.filter((n) => n.edited);
    let doc: MindMapDoc = { ...emptyMindMap(sessionId), nodes: manual };
    let lastAssistantMessageId: string | undefined;

    let pendingUser: { text: string; id?: string; turnId?: string } | null = null;
    for (const message of input.messages || []) {
      if (message.role === "user") {
        pendingUser = {
          text: message.content || "",
          id: message.id,
          turnId: message.turnId,
        };
        continue;
      }
      if (message.error) continue;
      if (!(message.content || "").trim()) continue;
      doc = runExtract(
        sessionId,
        {
          sessionId,
          sessionTitle: input.sessionTitle,
          userText: pendingUser?.text || "",
          assistantText: message.content,
          userMessageId: pendingUser?.id,
          assistantMessageId: message.id || `turn_${doc.revision}`,
          turnId: pendingUser?.turnId || message.turnId,
          ...candidates,
        },
        doc,
      );
      lastAssistantMessageId = message.id || lastAssistantMessageId;
      pendingUser = null;
    }

    const saved: MindMapDoc = {
      ...doc,
      status: "ready",
      error: undefined,
      lastAssistantMessageId,
      updatedAt: Date.now(),
    };
    saveMindMap(pageId, saved);
    notifyMindMapChanged(sessionId);
    return { ok: true, doc: saved };
  } catch (e) {
    const message = e instanceof Error ? e.message : "导图重建失败";
    markError(pageId, sessionId, message);
    return { ok: false, error: message };
  }
}
