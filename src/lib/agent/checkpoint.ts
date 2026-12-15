/**
 * Agent 执行 checkpoint
 * ------------------------------------------------------------------
 * 长任务（搜索 → 读页 → 写产物 → 学习卡）中途被打断后，下一轮必须知道：
 * 目标是什么、哪些工具已经成功执行、哪些失败——否则会重复不可逆写操作或从头再来。
 *
 * 只记录「工具名 + 结果状态 + 时间」，不落敏感参数；
 * 按 sessionId（会话）隔离，不跨会话共享。
 */

export type CheckpointStatus = "running" | "completed" | "failed" | "interrupted";

export interface CheckpointStep {
  toolName: string;
  summary: string;
  isError: boolean;
  durationMs?: number;
  at: number;
}

export interface AgentCheckpoint {
  version: 1;
  runId: string;
  conversationId: number;
  sessionId: string;
  turnId?: string;
  goal: string;
  status: CheckpointStatus;
  steps: CheckpointStep[];
  summary?: string;
  createdAt: number;
  updatedAt: number;
}

const MAX_STEPS = 30;
/** 超过该时长仍为 running，视为上次异常退出（刷新/崩溃） */
const STALE_MS = 10 * 60 * 1000;

function storageKey(sessionId: string): string {
  return `kimo_agent_checkpoint_${sessionId}`;
}

export function loadCheckpoint(sessionId: string): AgentCheckpoint | null {
  try {
    const raw = localStorage.getItem(storageKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AgentCheckpoint;
    if (!parsed || parsed.sessionId !== sessionId || !Array.isArray(parsed.steps)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveCheckpoint(checkpoint: AgentCheckpoint): void {
  try {
    localStorage.setItem(storageKey(checkpoint.sessionId), JSON.stringify(checkpoint));
  } catch {}
}

/** 开始一次 Agent 运行（覆盖上一轮的 checkpoint，避免旧步骤混入新任务） */
export function startCheckpoint(input: {
  conversationId: number;
  sessionId: string;
  goal: string;
  turnId?: string;
}): AgentCheckpoint {
  const now = Date.now();
  const checkpoint: AgentCheckpoint = {
    version: 1,
    runId: `run_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    conversationId: input.conversationId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    goal: (input.goal || "").slice(0, 200),
    status: "running",
    steps: [],
    createdAt: now,
    updatedAt: now,
  };
  saveCheckpoint(checkpoint);
  return checkpoint;
}

/** 记录一次工具调用结果（由 onToolEnd 调用） */
export function recordCheckpointStep(
  sessionId: string,
  step: Omit<CheckpointStep, "at"> & { at?: number },
): AgentCheckpoint | null {
  const checkpoint = loadCheckpoint(sessionId);
  if (!checkpoint) return null;
  checkpoint.steps = [
    ...checkpoint.steps,
    {
      toolName: step.toolName,
      summary: step.summary.slice(0, 120),
      isError: step.isError,
      durationMs: step.durationMs,
      at: step.at ?? Date.now(),
    },
  ].slice(-MAX_STEPS);
  checkpoint.updatedAt = Date.now();
  saveCheckpoint(checkpoint);
  return checkpoint;
}

/** 结束一次运行；completed 的 checkpoint 不会再被注入恢复说明 */
export function finishCheckpoint(
  sessionId: string,
  status: Exclude<CheckpointStatus, "running">,
  summary?: string,
): AgentCheckpoint | null {
  const checkpoint = loadCheckpoint(sessionId);
  if (!checkpoint) return null;
  checkpoint.status = status;
  if (summary) checkpoint.summary = summary.slice(0, 400);
  checkpoint.updatedAt = Date.now();
  saveCheckpoint(checkpoint);
  return checkpoint;
}

/** 上次运行未正常结束（刷新/关页）→ 标记为 interrupted，供下一轮恢复 */
export function markStaleAsInterrupted(
  sessionId: string,
  staleMs = STALE_MS,
): AgentCheckpoint | null {
  const checkpoint = loadCheckpoint(sessionId);
  if (!checkpoint) return null;
  if (
    checkpoint.status === "running" &&
    Date.now() - checkpoint.updatedAt > staleMs
  ) {
    checkpoint.status = "interrupted";
    checkpoint.updatedAt = Date.now();
    saveCheckpoint(checkpoint);
    return checkpoint;
  }
  return checkpoint;
}

/**
 * 生成下一轮 Agent 的恢复说明。
 * 已正常完成 / 没有执行过工具 → 不注入，避免污染正常对话。
 */
export function buildResumeNote(
  checkpoint: AgentCheckpoint | null,
): string {
  if (!checkpoint || checkpoint.status === "completed") return "";
  if (!checkpoint.steps.length) return "";
  const done = checkpoint.steps.filter((step) => !step.isError).length;
  const failedSteps = checkpoint.steps.filter((step) => step.isError).length;
  const reason =
    checkpoint.status === "interrupted"
      ? "被中断"
      : checkpoint.status === "failed"
        ? "执行失败"
        : "尚未完成";
  const lines = [
    "【Agent 执行恢复｜系统记录，非用户新指令】",
    `上一轮任务${reason}，目标：${checkpoint.goal || "（未记录）"}`,
    `已完成 ${done} 步${failedSteps ? `，失败 ${failedSteps} 步` : ""}：`,
    ...checkpoint.steps.slice(-8).map((step, index) => {
      const state = step.isError ? "失败" : "完成";
      return `${index + 1}. ${step.toolName} → ${state}${step.summary ? `：${step.summary}` : ""}`;
    }),
    "请先判断这些结果是否已足以完成任务：足够就直接给出结论；不足再继续。",
    "不要重复执行已成功的写操作（保存知识库/写产物/加卡片等），避免重复写入。",
  ];
  return lines.join("\n");
}

export function clearCheckpoint(sessionId: string): void {
  try {
    localStorage.removeItem(storageKey(sessionId));
  } catch {}
}
