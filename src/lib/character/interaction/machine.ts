/**
 * Character Interaction State Machine
 * ------------------------------------------------------------------
 * 纯事件驱动：USER_MESSAGE / THINKING_* / WEB_SEARCH_* / KNOWLEDGE_SEARCH_* /
 * TOOL_EXECUTION_* / STREAM_* / TASK_*。没有关键词匹配，也没有「等 N 毫秒假装
 * 在思考」的定时器；时间只用于 success 展示时长与超时清理。
 *
 * 并发与乱序：
 * - 搜索/工具用 taskId（真实 toolCallId）计数，同一刻多条任务不会互相清状态；
 * - 结束事件找不到对应 taskId 视为晚到，只记录日志不回退状态；
 * - 事件自带 turnId 且与当前轮不一致时整条忽略，避免上一轮迟到事件污染新一轮。
 *
 * 失败/取消/超时都会清空所有活动任务，error 会一直保留到下一轮或 RESET，
 * 不会出现「转圈永远停不下来」。
 */

import type { CharacterExpressionEvent } from "../expression";
import type {
  CharacterActiveTask,
  CharacterEvent,
  CharacterEventType,
  CharacterInteractionLogEntry,
  CharacterInteractionMachine,
  CharacterInteractionOptions,
  CharacterInteractionSnapshot,
  CharacterInteractionState,
  CharacterInteractionTransition,
  CharacterTaskKind,
} from "./types";

const DEFAULT_SUCCESS_HOLD_MS = 900;
const DEFAULT_CHANNEL_TIMEOUT_MS = 120_000;
const DEFAULT_THINKING_TIMEOUT_MS = 180_000;
const MAX_LOGS = 100;

const EMPTY_SNAPSHOT: CharacterInteractionSnapshot = {
  state: "idle",
  turnId: "",
  active: [],
  thinking: false,
  streaming: false,
  error: null,
  since: 0,
  lastEvent: null,
  revision: 0,
};

interface TaskEntry {
  readonly kind: CharacterTaskKind;
  readonly label: string;
  readonly startedAt: number;
}

export function createCharacterInteractionMachine(
  options: CharacterInteractionOptions = {},
): CharacterInteractionMachine {
  const clock = options.clock ?? (() => Date.now());
  const successHoldMs = Math.max(0, options.successHoldMs ?? DEFAULT_SUCCESS_HOLD_MS);
  const channelTimeoutMs = Math.max(
    1_000,
    options.channelTimeoutMs ?? DEFAULT_CHANNEL_TIMEOUT_MS,
  );
  const thinkingTimeoutMs = Math.max(
    1_000,
    options.thinkingTimeoutMs ?? DEFAULT_THINKING_TIMEOUT_MS,
  );
  const maxLogs = Math.max(1, options.maxLogs ?? MAX_LOGS);

  /** 任务表：taskId 去重，重复 started 不会把并发计数算两次 */
  const tasks = new Map<string, TaskEntry>();
  let turnId = "";
  let thinking = false;
  let streaming = false;
  /** 用户消息已发出、还没有任何真实信号（思考/工具/正文）时为 true */
  let listening = false;
  let thinkingStartedAt: number | null = null;
  let successUntil = 0;
  let error: string | null = null;
  let state: CharacterInteractionState = "idle";
  let since = clock();
  let lastEvent: CharacterEventType | null = null;
  let revision = 0;
  let logs: CharacterInteractionLogEntry[] = [];

  const activeList = (): CharacterActiveTask[] =>
    [...tasks.entries()].map(([taskId, task]) => ({ taskId, ...task }));

  const deriveState = (now: number): CharacterInteractionState => {
    if (error !== null) return "error";
    if (successUntil > 0 && now < successUntil) return "success";
    if (tasks.size > 0) {
      const kinds = new Set([...tasks.values()].map((task) => task.kind));
      if (kinds.has("web")) return "searching";
      if (kinds.has("knowledge")) return "retrieving";
      return "tool_executing";
    }
    if (streaming) return "speaking";
    if (thinking) return "thinking";
    if (listening) return "listening";
    return "idle";
  };

  const snapshot = (): CharacterInteractionSnapshot => ({
    state,
    turnId,
    active: activeList(),
    thinking,
    streaming,
    error,
    since,
    lastEvent,
    revision,
  });

  const emitExpression = (event: CharacterExpressionEvent): void => {
    try {
      options.onExpression?.(event);
    } catch {
      /* 表情失败不影响交互状态 */
    }
  };

  const log = (entry: CharacterInteractionLogEntry): void => {
    logs = [...logs, entry];
    if (logs.length > maxLogs) logs = logs.slice(-maxLogs);
    try {
      options.onLog?.(entry);
    } catch {
      /* 日志回调失败不影响状态机 */
    }
  };

  const transition = (
    event: CharacterEvent,
    accepted: boolean,
    ignored: boolean,
    from: CharacterInteractionState,
    now: number,
    reason?: string,
  ): CharacterInteractionTransition => {
    if (accepted) {
      revision += 1;
      const next = deriveState(now);
      if (next !== state) {
        state = next;
        since = now;
      }
      lastEvent = event.type;
    }
    log({
      at: now,
      eventType: event.type,
      accepted,
      ignored,
      from,
      to: state,
      ...(reason ? { reason } : {}),
    });
    return {
      accepted,
      ignored,
      ...(reason ? { reason } : {}),
      eventType: event.type,
      state,
      snapshot: snapshot(),
    };
  };

  const isStaleTurn = (event: CharacterEvent): boolean => {
    if (!("turnId" in event) || !event.turnId) return false;
    return Boolean(turnId && event.turnId !== turnId);
  };

  const clearTasks = (): void => {
    tasks.clear();
  };

  const finishTask = (event: CharacterEvent): boolean => {
    const taskId = "taskId" in event ? event.taskId : "";
    const task = tasks.get(taskId);
    if (!task) return false;
    tasks.delete(taskId);
    if (thinking) thinkingStartedAt = clock();
    if ("ok" in event && event.ok === false) {
      emitExpression({
        type: "tool.error",
        toolName: task.label,
        ...(event.message ? { message: event.message } : {}),
      });
    } else {
      emitExpression({ type: "tool.success", toolName: task.label });
    }
    return true;
  };

  const machine: CharacterInteractionMachine = {
    handle(event: CharacterEvent): CharacterInteractionTransition {
      const now = clock();
      const from = state;

      if (event.type === "USER_MESSAGE") {
        turnId = event.turnId;
        clearTasks();
        thinking = false;
        thinkingStartedAt = null;
        streaming = false;
        listening = true;
        successUntil = 0;
        error = null;
        return transition(event, true, false, from, now, "new-turn");
      }

      if (event.type === "RESET") {
        turnId = "";
        clearTasks();
        thinking = false;
        thinkingStartedAt = null;
        streaming = false;
        listening = false;
        successUntil = 0;
        error = null;
        return transition(event, true, false, from, now, "reset");
      }

      if (isStaleTurn(event)) {
        return transition(event, false, true, from, now, "stale-turn");
      }

      switch (event.type) {
        case "THINKING_STARTED":
          thinking = true;
          thinkingStartedAt = now;
          listening = false;
          emitExpression({ type: "thinking.start" });
          return transition(event, true, false, from, now);

        case "THINKING_FINISHED":
          thinking = false;
          thinkingStartedAt = null;
          emitExpression({ type: "thinking.end" });
          return transition(event, true, false, from, now);

        case "WEB_SEARCH_STARTED":
        case "KNOWLEDGE_SEARCH_STARTED":
        case "TOOL_EXECUTION_STARTED": {
          const kind: CharacterTaskKind =
            event.type === "WEB_SEARCH_STARTED"
              ? "web"
              : event.type === "KNOWLEDGE_SEARCH_STARTED"
                ? "knowledge"
                : "tool";
          const label =
            event.type === "TOOL_EXECUTION_STARTED"
              ? event.toolName
              : event.type === "WEB_SEARCH_STARTED"
                ? "web_search"
                : "kb_search";
          const existed = tasks.has(event.taskId);
          tasks.set(event.taskId, {
            kind,
            label: event.detail?.trim() || label,
            startedAt: existed ? tasks.get(event.taskId)!.startedAt : now,
          });
          listening = false;
          // 工具执行期间不参与「思考超时」计时：真实任务有自己的 channelTimeout
          thinkingStartedAt = null;
          if (!existed) {
            emitExpression({ type: "tool.start", toolName: label });
          }
          return transition(event, true, false, from, now);
        }

        case "WEB_SEARCH_FINISHED":
        case "KNOWLEDGE_SEARCH_FINISHED":
        case "TOOL_EXECUTION_FINISHED": {
          const handled = finishTask(event);
          if (!handled) {
            return transition(event, false, true, from, now, "unknown-task");
          }
          return transition(event, true, false, from, now);
        }

        case "STREAM_STARTED":
          // 生成开始必须退出思考：思考胶囊让位给语音胶囊
          thinking = false;
          thinkingStartedAt = null;
          listening = false;
          streaming = true;
          emitExpression({ type: "reply.start" });
          return transition(event, true, false, from, now);

        case "STREAM_FINISHED":
          streaming = false;
          return transition(event, true, false, from, now);

        case "TASK_COMPLETED":
          clearTasks();
          thinking = false;
          thinkingStartedAt = null;
          streaming = false;
          listening = false;
          error = null;
          successUntil = now + successHoldMs;
          emitExpression({ type: "reply.complete" });
          return transition(event, true, false, from, now, "completed");

        case "TASK_FAILED": {
          const message = event.message?.trim();
          clearTasks();
          thinking = false;
          thinkingStartedAt = null;
          streaming = false;
          listening = false;
          successUntil = 0;
          error = message || "生成失败，请重试";
          emitExpression({
            type: "reply.error",
            ...(message ? { message } : {}),
          });
          return transition(event, true, false, from, now, "failed");
        }

        case "TASK_CANCELLED":
          clearTasks();
          thinking = false;
          thinkingStartedAt = null;
          streaming = false;
          listening = false;
          successUntil = 0;
          error = null;
          emitExpression({ type: "thinking.end" });
          return transition(event, true, false, from, now, "cancelled");

        default:
          return transition(event, false, true, from, now, "unhandled");
      }
    },

    tick(now?: number): CharacterInteractionTransition | null {
      const at = now ?? clock();
      const from = state;

      if (error === null && successUntil > 0 && at >= successUntil) {
        successUntil = 0;
        revision += 1;
        const next = deriveState(at);
        if (next !== state) {
          state = next;
          since = at;
        }
        log({
          at,
          eventType: "TASK_COMPLETED",
          accepted: true,
          ignored: false,
          from,
          to: state,
          reason: "success-hold-ended",
        });
        return {
          accepted: true,
          ignored: false,
          reason: "success-hold-ended",
          eventType: "TASK_COMPLETED",
          state,
          snapshot: snapshot(),
        };
      }

      if (tasks.size > 0) {
        for (const [taskId, task] of tasks) {
          if (at - task.startedAt >= channelTimeoutMs) {
            tasks.delete(taskId);
            clearTasks();
            thinking = false;
            thinkingStartedAt = null;
            streaming = false;
            listening = false;
            successUntil = 0;
            error = `${task.label} 超时未返回`;
            emitExpression({ type: "reply.error", message: error });
            revision += 1;
            state = "error";
            since = at;
            lastEvent = "TASK_FAILED";
            log({
              at,
              eventType: "TASK_FAILED",
              accepted: true,
              ignored: false,
              from,
              to: state,
              reason: "channel-timeout",
            });
            return {
              accepted: true,
              ignored: false,
              reason: "channel-timeout",
              eventType: "TASK_FAILED",
              state,
              snapshot: snapshot(),
            };
          }
        }
      }

      if (
        thinking &&
        thinkingStartedAt !== null &&
        at - thinkingStartedAt >= thinkingTimeoutMs
      ) {
        thinking = false;
        thinkingStartedAt = null;
        listening = false;
        successUntil = 0;
        error = "思考超时未返回";
        emitExpression({ type: "reply.error", message: error });
        revision += 1;
        state = "error";
        since = at;
        lastEvent = "TASK_FAILED";
        log({
          at,
          eventType: "TASK_FAILED",
          accepted: true,
          ignored: false,
          from,
          to: state,
          reason: "thinking-timeout",
        });
        return {
          accepted: true,
          ignored: false,
          reason: "thinking-timeout",
          eventType: "TASK_FAILED",
          state,
          snapshot: snapshot(),
        };
      }

      return null;
    },

    getSnapshot(): CharacterInteractionSnapshot {
      return snapshot();
    },

    getLogs(): readonly CharacterInteractionLogEntry[] {
      return logs.slice();
    },

    reset(): void {
      turnId = "";
      tasks.clear();
      thinking = false;
      thinkingStartedAt = null;
      streaming = false;
      listening = false;
      successUntil = 0;
      error = null;
      state = "idle";
      since = clock();
      lastEvent = null;
      revision += 1;
      logs = [];
    },
  };

  return machine;
}

/** 便于宿主/测试构造空快照（不暴露内部状态） */
export function idleInteractionSnapshot(): CharacterInteractionSnapshot {
  return { ...EMPTY_SNAPSHOT };
}

/**
 * 工具名 → 事件分类。只认「真实存在的插件工具」：
 * - webPlugin：web_search / fetch_page / open_webpage / generate_article
 * - kbPlugin：kb_search / kb_read（知识库检索）
 * - mediaPlugin：image_search 也属于联网检索
 * 其余（含 mcp_*、角色工具、学习工具）统一 tool_executing。
 */
export function classifyTool(toolName: string): CharacterTaskKind {
  if (
    toolName === "web_search" ||
    toolName === "fetch_page" ||
    toolName === "open_webpage" ||
    toolName === "generate_article" ||
    toolName === "image_search"
  ) {
    return "web";
  }
  if (toolName === "kb_search" || toolName === "kb_read") return "knowledge";
  return "tool";
}

/** 真实工具回调 → 交互事件（start / finish 共用分类，保证 taskId 成对） */
export function toolInteractionEvent(
  phase: "start" | "finish",
  input: {
    readonly toolName: string;
    readonly taskId: string;
    readonly detail?: string;
    readonly ok?: boolean;
    readonly message?: string;
    readonly turnId?: string;
  },
): CharacterEvent {
  const kind = classifyTool(input.toolName);
  const base = {
    taskId: input.taskId,
    ...(input.turnId ? { turnId: input.turnId } : {}),
  };
  if (phase === "start") {
    if (kind === "web") {
      return {
        type: "WEB_SEARCH_STARTED",
        ...base,
        detail: input.detail?.trim() || input.toolName,
      };
    }
    if (kind === "knowledge") {
      return {
        type: "KNOWLEDGE_SEARCH_STARTED",
        ...base,
        detail: input.detail?.trim() || input.toolName,
      };
    }
    return {
      type: "TOOL_EXECUTION_STARTED",
      ...base,
      toolName: input.toolName,
      ...(input.detail ? { detail: input.detail } : {}),
    };
  }
  const result = {
    ...base,
    ...(input.ok === undefined ? {} : { ok: input.ok }),
    ...(input.message ? { message: input.message } : {}),
  };
  if (kind === "web") return { type: "WEB_SEARCH_FINISHED", ...result };
  if (kind === "knowledge") return { type: "KNOWLEDGE_SEARCH_FINISHED", ...result };
  return { type: "TOOL_EXECUTION_FINISHED", ...result };
}
