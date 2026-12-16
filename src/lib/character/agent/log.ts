/**
 * Character Agent · 执行日志（内存环形缓冲）
 * ------------------------------------------------------------------
 * 每条日志记录：工具名、会话 id、耗时、成功/失败、错误码、参数摘要、结果摘要。
 * 参数中的长文本（例如关系记忆 content）只记录长度，避免日志泄漏原文。
 */

import type {
  CharacterToolErrorCode,
  CharacterToolLogEntry,
} from "./types";

const MAX_LOGS = 200;
const logs: CharacterToolLogEntry[] = [];
let seq = 0;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 日志参数脱敏：长文本只留长度；其余标量原样保留。 */
export function sanitizeCharacterToolArgs(args: unknown): Record<string, unknown> {
  const source = asRecord(args);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value.length > 80) {
      out[key] = `[${value.length} chars]`;
    } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = `[array:${value.length}]`;
    } else if (value && typeof value === "object") {
      out[key] = "[object]";
    }
  }
  return out;
}

export function recordCharacterToolLog(input: {
  tool: string;
  sessionId: string;
  durationMs: number;
  ok: boolean;
  code?: CharacterToolErrorCode | null;
  args?: unknown;
  summary: string;
  now?: number;
}): CharacterToolLogEntry {
  seq += 1;
  const now = input.now ?? Date.now();
  const entry: CharacterToolLogEntry = {
    id: `char-log-${now}-${seq}`,
    tool: input.tool,
    sessionId: input.sessionId,
    at: new Date(now).toISOString(),
    durationMs: Math.max(0, Math.round(input.durationMs * 100) / 100),
    ok: input.ok,
    code: input.code ?? null,
    args: sanitizeCharacterToolArgs(input.args),
    summary: input.summary,
  };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  return entry;
}

/** 最近的日志（默认 50 条，新的在前）。 */
export function listCharacterToolLogs(limit = 50): readonly CharacterToolLogEntry[] {
  const size = Math.max(1, Math.min(MAX_LOGS, Math.floor(limit)));
  return logs.slice(-size).reverse();
}

export function clearCharacterToolLogsForTests(): void {
  logs.length = 0;
  seq = 0;
}
