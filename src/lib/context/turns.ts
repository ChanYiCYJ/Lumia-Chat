/**
 * 轮次日志：turnId / messageId / runId
 * ------------------------------------------------------------------
 * 一次「用户输入 → 助手最终回复」= 一个 turn；Agent 执行实例额外有 runId。
 * 目的：消息、交互状态、Agent 执行记录都能回溯到同一轮次，
 * 刷新/重试/切模型后仍能判断「哪条回复对应哪次输入」。
 */

export interface TurnRecord {
  turnId: string;
  conversationId: number;
  userMessageId: string;
  assistantMessageId?: string;
  runId?: string;
  startedAt: number;
  endedAt?: number;
  failed?: boolean;
  /** 本轮上下文装配摘要（裁剪条数、选项解析等），便于排查 */
  contextTrace?: Record<string, number | string | boolean | string[] | null>;
}

const MAX_TURNS = 50;
let seq = 0;

/** 生成带前缀的唯一标识（前端本地：时间 + 自增 + 随机，避免同毫秒碰撞） */
export function newId(prefix: string): string {
  seq = (seq + 1) % 46_656;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

function storageKey(conversationId: number): string {
  return `kimo_turn_log_${conversationId}`;
}

function readTurns(conversationId: number): TurnRecord[] {
  try {
    const raw = localStorage.getItem(storageKey(conversationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as TurnRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTurns(conversationId: number, turns: TurnRecord[]): void {
  try {
    localStorage.setItem(
      storageKey(conversationId),
      JSON.stringify(turns.slice(-MAX_TURNS)),
    );
  } catch {}
}

/** 最近若干轮（按发生顺序） */
export function loadRecentTurns(
  conversationId: number,
  limit = 20,
): TurnRecord[] {
  return readTurns(conversationId).slice(-Math.max(1, limit));
}

/** 开始一轮：立即落盘，异常中断时仍能看到「有始无终」的轮次 */
export function createTurn(
  conversationId: number,
  opts: { userMessageId?: string } = {},
): TurnRecord {
  const record: TurnRecord = {
    turnId: newId("turn"),
    conversationId,
    userMessageId: opts.userMessageId || newId("msg"),
    startedAt: Date.now(),
  };
  saveTurns(conversationId, [...readTurns(conversationId), record]);
  return record;
}

/** 结束一轮：补齐助手消息、runId 与上下文 trace */
export function completeTurn(
  record: TurnRecord,
  patch: Partial<Omit<TurnRecord, "turnId" | "conversationId">> = {},
): TurnRecord {
  const next: TurnRecord = {
    ...record,
    ...patch,
    endedAt: patch.endedAt ?? Date.now(),
  };
  const turns = readTurns(record.conversationId);
  const index = turns.findIndex((turn) => turn.turnId === record.turnId);
  if (index >= 0) turns[index] = next;
  else turns.push(next);
  saveTurns(record.conversationId, turns);
  return next;
}

export function clearTurns(conversationId: number): void {
  try {
    localStorage.removeItem(storageKey(conversationId));
  } catch {}
}
