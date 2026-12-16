/**
 * Character Interaction State Layer · 状态机
 * ------------------------------------------------------------------
 * 事件驱动 + 派生状态：不在事件处理里直接切状态，而是维护
 * 「活动任务 / thinking / streaming / 结果」四个事实，再按优先级派生。
 *
 * 关键约束：
 * - 多工具并发：任务按 taskId 计数，完成事件只移除对应任务；
 * - 乱序不回退：seq 严格递增，缺省 seq 时用单调 `at`；旧事件只记日志；
 * - 清理：用户新消息、TASK_FAILED、STREAM_COMPLETED 都会清空活动任务，
 *   避免中断/超时留下永久 searching；
 * - 无定时器：超时由调用方显式发 TASK_FAILED(reason=timeout)；
 * - 无文本推断：状态只由事件决定。
 */

import type {
  CharacterActiveTask,
  CharacterEvent,
  CharacterEventType,
  CharacterInteractionCounts,
  CharacterInteractionListener,
  CharacterInteractionLogEntry,
  CharacterInteractionMachine,
  CharacterInteractionOptions,
  CharacterInteractionResult,
  CharacterInteractionSnapshot,
  CharacterInteractionState,
  CharacterInteractionToolKind,
  CharacterInteractionTransition,
} from "./types";

const DEFAULT_MAX_LOGS = 100;

/** 派生优先级：数值越大越优先（仅用于文档/测试断言，实际顺序见 derive） */
export const CHARACTER_INTERACTION_STATE_PRIORITY: Readonly<
  Record<CharacterInteractionState, number>
> = {
  idle: 0,
  success: 10,
  listening: 20,
  thinking: 30,
  tool_executing: 40,
  retrieving: 50,
  searching: 60,
  speaking: 70,
  error: 80,
};

function eventTaskId(event: CharacterEvent): string | undefined {
  return "taskId" in event ? event.taskId : undefined;
}

function eventToolName(event: CharacterEvent): string | undefined {
  return "toolName" in event ? event.toolName : undefined;
}

export function createCharacterInteractionMachine(
  options: CharacterInteractionOptions = {},
): CharacterInteractionMachine {
  const clock = options.clock ?? (() => Date.now());
  const maxLogs = Math.max(1, options.maxLogs ?? DEFAULT_MAX_LOGS);
  const logs: CharacterInteractionLogEntry[] = [];
  const listeners = new Set<CharacterInteractionListener>();

  let state: CharacterInteractionState = "idle";
  let previousState: CharacterInteractionState = "idle";
  let since = clock();
  let updatedAt = since;
  let lastSeq = 0;
  let lastAt = Number.NEGATIVE_INFINITY;
  let turnId = options.initialTurnId ?? "";

  let listening = false;
  let thinking = false;
  let streaming = false;
  let outcome: "none" | "success" | "error" = "none";
  let lastError: string | null = null;
  let lastEvent: CharacterEventType | null = null;
  let lastToolName: string | null = null;

  const tasks = new Map<string, CharacterActiveTask>();

  const counts = (): CharacterInteractionCounts => {
    let webSearch = 0;
    let knowledgeRetrieval = 0;
    let tool = 0;
    for (const task of tasks.values()) {
      if (task.kind === "web_search") webSearch += 1;
      else if (task.kind === "knowledge_retrieval") knowledgeRetrieval += 1;
      else tool += 1;
    }
    return {
      total: tasks.size,
      webSearch,
      knowledgeRetrieval,
      tool,
    };
  };

  const snapshot = (): CharacterInteractionSnapshot => ({
    state,
    previousState,
    since,
    updatedAt,
    seq: lastSeq,
    turnId,
    active: counts(),
    tasks: [...tasks.values()].map((task) => ({ ...task })),
    listening,
    thinking,
    streaming,
    lastError,
    lastEvent,
    lastToolName,
  });

  const pushLog = (entry: CharacterInteractionLogEntry): void => {
    logs.push(entry);
    if (logs.length > maxLogs) logs.shift();
  };

  const notify = (transition: CharacterInteractionTransition): void => {
    const current = transition.snapshot;
    for (const listener of listeners) {
      try {
        listener(current, transition);
      } catch {
        /* 订阅方异常不影响状态机 */
      }
    }
    try {
      options.onTransition?.(current, transition);
    } catch {
      /* 同上 */
    }
  };

  const derive = (): CharacterInteractionState => {
    if (outcome === "error") return "error";
    if (streaming) return "speaking";
    if (tasks.size > 0) {
      let best: CharacterInteractionState = "tool_executing";
      for (const task of tasks.values()) {
        if (task.kind === "web_search") return "searching";
        if (task.kind === "knowledge_retrieval") best = "retrieving";
      }
      return best;
    }
    if (thinking) return "thinking";
    if (listening) return "listening";
    if (outcome === "success") return "success";
    return "idle";
  };

  const clearActivity = (): void => {
    tasks.clear();
    listening = false;
    thinking = false;
    streaming = false;
  };

  const reject = (
    result: CharacterInteractionResult,
    eventType: CharacterEventType,
    seqForLog: number,
    at: number,
    message?: string,
    taskId?: string,
    toolName?: string,
  ): CharacterInteractionTransition => {
    const transition: CharacterInteractionTransition = {
      accepted: false,
      result,
      eventType,
      from: state,
      to: state,
      seq: seqForLog,
      snapshot: snapshot(),
      ...(message ? { message } : {}),
    };
    pushLog({
      at,
      seq: seqForLog,
      eventType,
      result,
      from: state,
      to: state,
      ...(taskId ? { taskId } : {}),
      ...(toolName ? { toolName } : {}),
      ...(message ? { message } : {}),
    });
    return transition;
  };

  const addTask = (
    taskId: string,
    kind: CharacterInteractionToolKind,
    toolName: string,
    seq: number,
    at: number,
  ): CharacterActiveTask | null => {
    if (tasks.has(taskId)) return null;
    const task: CharacterActiveTask = {
      taskId,
      kind,
      toolName,
      startedAt: at,
      seq,
    };
    tasks.set(taskId, task);
    return task;
  };

  const dispatch = (event: CharacterEvent): CharacterInteractionTransition => {
    const eventType = event.type;

    // 1) 序号优先；没有 seq 时用单调时间。两者都只记录乱序，不改变事实。
    const providedSeq =
      typeof event.seq === "number" && Number.isFinite(event.seq)
        ? Math.floor(event.seq)
        : null;
    if (providedSeq !== null) {
      if (providedSeq <= lastSeq) {
        return reject(
          "stale",
          eventType,
          providedSeq,
          event.at ?? clock(),
          "事件序号不递增，按乱序丢弃",
        );
      }
    } else if (event.at !== undefined && event.at < lastAt) {
      return reject("stale", eventType, lastSeq, event.at, "事件时间早于已接受事件");
    }

    const at = Math.max(event.at ?? clock(), lastAt);
    const nextSeq = providedSeq ?? lastSeq + 1;
    lastSeq = nextSeq;
    lastAt = at;
    updatedAt = at;

    // 2) 语义拒绝：序号已占位（防止后续更旧事件回退），但不改状态
    if (eventType === "THINKING_STARTED" && streaming) {
      return reject("ignored", eventType, nextSeq, at, "流式回复已开始，忽略思考开始");
    }

    const from = state;

    switch (event.type) {
      case "USER_MESSAGE_RECEIVED": {
        clearActivity();
        listening = true;
        outcome = "none";
        lastError = null;
        lastToolName = null;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "THINKING_STARTED": {
        listening = false;
        thinking = true;
        outcome = "none";
        lastError = null;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "WEB_SEARCH_STARTED": {
        const task = addTask(
          event.taskId,
          "web_search",
          event.toolName || "web_search",
          nextSeq,
          at,
        );
        if (!task) {
          return reject("duplicate", eventType, nextSeq, at, "同一任务已开始，忽略重复开始");
        }
        listening = false;
        thinking = false;
        // 工具开始 = 当前 assistant 消息的可见正文流结束，进入工具执行态；
        // 下一轮 text_start 会重新发 STREAM_STARTED。
        streaming = false;
        outcome = "none";
        lastError = null;
        lastToolName = task.toolName;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "KNOWLEDGE_RETRIEVAL_STARTED": {
        const task = addTask(
          event.taskId,
          "knowledge_retrieval",
          event.toolName || "kb_search",
          nextSeq,
          at,
        );
        if (!task) {
          return reject("duplicate", eventType, nextSeq, at, "同一任务已开始，忽略重复开始");
        }
        listening = false;
        thinking = false;
        streaming = false;
        outcome = "none";
        lastError = null;
        lastToolName = task.toolName;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "TOOL_EXECUTION_STARTED": {
        const task = addTask(
          event.taskId,
          "tool",
          event.toolName,
          nextSeq,
          at,
        );
        if (!task) {
          return reject("duplicate", eventType, nextSeq, at, "同一任务已开始，忽略重复开始");
        }
        listening = false;
        thinking = false;
        streaming = false;
        outcome = "none";
        lastError = null;
        lastToolName = task.toolName;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "WEB_SEARCH_COMPLETED":
      case "KNOWLEDGE_RETRIEVAL_COMPLETED":
      case "TOOL_EXECUTION_COMPLETED": {
        const task = tasks.get(event.taskId);
        if (!task) {
          return reject(
            "unknown-task",
            eventType,
            nextSeq,
            at,
            "完成事件没有对应的开始任务，可能是乱序或跨轮事件",
          );
        }
        tasks.delete(event.taskId);
        lastToolName = task.toolName;
        if (event.ok === false) {
          lastError = `${task.toolName} 执行失败`;
          if (tasks.size === 0 && !streaming) outcome = "error";
        } else if (tasks.size === 0 && !streaming && !thinking) {
          outcome = "success";
          lastError = null;
        }
        break;
      }

      case "STREAM_STARTED": {
        streaming = true;
        thinking = false;
        listening = false;
        outcome = "none";
        lastError = null;
        if (event.turnId) turnId = event.turnId;
        break;
      }

      case "STREAM_COMPLETED": {
        streaming = false;
        thinking = false;
        listening = false;
        tasks.clear();
        lastToolName = null;
        if (event.status === "failed") {
          outcome = "error";
          lastError = event.message || "流式回复失败";
        } else {
          outcome = "none";
          lastError = null;
        }
        break;
      }

      case "TASK_FAILED": {
        const reason = event.reason ?? "error";
        if (event.taskId) {
          const task = tasks.get(event.taskId);
          if (task) {
            tasks.delete(event.taskId);
            lastToolName = task.toolName;
          }
          if (reason === "cancelled") {
            if (tasks.size === 0 && !streaming) {
              outcome = "none";
              lastError = null;
            }
          } else {
            lastError =
              event.message ||
              (task ? `${task.toolName} 执行失败` : "任务执行失败");
            if (tasks.size === 0 && !streaming) outcome = "error";
          }
        } else {
          clearActivity();
          lastToolName = event.toolName ?? null;
          if (reason === "cancelled") {
            outcome = "none";
            lastError = null;
          } else {
            outcome = "error";
            lastError =
              event.message || (reason === "timeout" ? "任务超时" : "任务失败");
          }
        }
        break;
      }
    }

    const to = derive();
    previousState = from;
    state = to;
    if (to !== from) since = at;
    lastEvent = eventType;

    const transition: CharacterInteractionTransition = {
      accepted: true,
      result: "applied",
      eventType,
      from,
      to,
      seq: nextSeq,
      snapshot: snapshot(),
    };
    pushLog({
      at,
      seq: nextSeq,
      eventType,
      result: "applied",
      from,
      to,
      ...(eventTaskId(event) ? { taskId: eventTaskId(event) } : {}),
      ...(eventToolName(event) ? { toolName: eventToolName(event) } : {}),
    });
    notify(transition);
    return transition;
  };

  return {
    getState: () => state,

    getSnapshot: snapshot,

    getLogs(): readonly CharacterInteractionLogEntry[] {
      return logs.slice();
    },

    subscribe(listener: CharacterInteractionListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispatch,
  };
}
