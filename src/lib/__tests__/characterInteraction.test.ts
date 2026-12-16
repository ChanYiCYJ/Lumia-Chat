import { describe, expect, it } from "vitest";

import {
  CHARACTER_INTERACTION_STATE_PRIORITY,
  CHARACTER_KNOWLEDGE_TOOL_NAMES,
  CHARACTER_WEB_TOOL_NAMES,
  classifyCharacterTool,
  createCharacterAgentInteractionSource,
  createCharacterInteractionExpressionBridge,
  createCharacterInteractionMachine,
  characterToolEndEvent,
  characterToolStartEvent,
  expressionEventForInteraction,
  INTERACTION_EXPRESSION_TABLE,
  type CharacterEvent,
  type CharacterInteractionSnapshot,
  type CharacterInteractionState,
} from "../character/interaction";
import type {
  CharacterExpressionEngine,
  CharacterExpressionEvent,
  CharacterExpressionSnapshot,
} from "../character/expression";

function setup(start = 0) {
  let now = start;
  const machine = createCharacterInteractionMachine({ clock: () => now });
  return {
    machine,
    advance(ms: number) {
      now += ms;
      return now;
    },
    now: () => now,
  };
}

function event<T extends CharacterEvent>(value: T): T {
  return value;
}

const EXPRESSION_SNAPSHOT: CharacterExpressionSnapshot = {
  modelId: "",
  state: "idle",
  emotion: "neutral",
  appliedEmotion: "neutral",
  priority: 0,
  fallback: false,
  binding: null,
  since: 0,
  holdUntil: 0,
  lastError: null,
};

function fakeExpressionEngine() {
  const events: CharacterExpressionEvent[] = [];
  let throwOnType: CharacterExpressionEvent["type"] | null = null;

  const engine: CharacterExpressionEngine = {
    bindModel: () => {},
    handle(input) {
      events.push(input);
      if (throwOnType === input.type) {
        throwOnType = null;
        throw new Error("expression engine exploded");
      }
      return {
        accepted: true,
        result: "applied",
        eventType: input.type,
        requestedEmotion: null,
        appliedEmotion: null,
        state: "idle",
        priority: 0,
        fallback: false,
        binding: null,
        snapshot: EXPRESSION_SNAPSHOT,
      };
    },
    tick: () => null,
    getSnapshot: () => EXPRESSION_SNAPSHOT,
    getLogs: () => [],
    reset: () => {},
  };

  return {
    engine,
    events,
    throwOn(type: CharacterExpressionEvent["type"]) {
      throwOnType = type;
    },
  };
}

describe("Character Interaction · 基础转移", () => {
  it("用户消息 → 倾听 → 思考 → 工具 → 成功 → 回复 → 空闲", () => {
    const { machine, advance } = setup(1000);

    expect(machine.getState()).toBe("idle");
    expect(
      machine.dispatch(
        event({ type: "USER_MESSAGE_RECEIVED", turnId: "turn-1" }),
      ),
    ).toMatchObject({
      accepted: true,
      result: "applied",
      from: "idle",
      to: "listening",
    });
    expect(machine.getSnapshot()).toMatchObject({
      state: "listening",
      listening: true,
      turnId: "turn-1",
      since: 1000,
      active: { total: 0, webSearch: 0, knowledgeRetrieval: 0, tool: 0 },
    });

    advance(10);
    machine.dispatch(event({ type: "THINKING_STARTED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "thinking",
      listening: false,
      thinking: true,
    });

    advance(10);
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "tool-1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      thinking: false,
      lastToolName: "todo_add",
      active: { total: 1, webSearch: 0, knowledgeRetrieval: 0, tool: 1 },
    });

    advance(10);
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        taskId: "tool-1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "success",
      active: { total: 0, webSearch: 0, knowledgeRetrieval: 0, tool: 0 },
    });

    advance(10);
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "speaking",
      streaming: true,
      thinking: false,
    });

    advance(10);
    machine.dispatch(event({ type: "STREAM_COMPLETED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "idle",
      streaming: false,
      thinking: false,
      listening: false,
      lastError: null,
    });
  });

  it("失败 → error，用户新消息恢复 listening 并清空错误", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    machine.dispatch(
      event({ type: "TASK_FAILED", reason: "error", message: "gateway 502" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "error",
      lastError: "gateway 502",
      streaming: false,
      thinking: false,
    });

    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED", turnId: "turn-2" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "listening",
      lastError: null,
      turnId: "turn-2",
    });
  });

  it("搜索与知识检索分别进入 searching / retrieving，完成后回 success", () => {
    const { machine } = setup();
    machine.dispatch(
      event({ type: "WEB_SEARCH_STARTED", taskId: "w1", toolName: "web_search" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "searching",
      lastToolName: "web_search",
      active: { total: 1, webSearch: 1, knowledgeRetrieval: 0, tool: 0 },
    });
    machine.dispatch(
      event({
        type: "WEB_SEARCH_COMPLETED",
        taskId: "w1",
        toolName: "web_search",
      }),
    );
    expect(machine.getState()).toBe("success");

    machine.dispatch(
      event({
        type: "KNOWLEDGE_RETRIEVAL_STARTED",
        taskId: "k1",
        toolName: "kb_read",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "retrieving",
      lastToolName: "kb_read",
      active: { total: 1, webSearch: 0, knowledgeRetrieval: 1, tool: 0 },
    });
    machine.dispatch(
      event({
        type: "KNOWLEDGE_RETRIEVAL_COMPLETED",
        taskId: "k1",
        toolName: "kb_read",
      }),
    );
    expect(machine.getState()).toBe("success");
  });

  it("多工具并发：计数、按优先级派生、逐个完成", () => {
    const { machine } = setup();
    machine.dispatch(
      event({ type: "WEB_SEARCH_STARTED", taskId: "w1" }),
    );
    machine.dispatch(
      event({ type: "KNOWLEDGE_RETRIEVAL_STARTED", taskId: "k1" }),
    );
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "searching",
      active: { total: 3, webSearch: 1, knowledgeRetrieval: 1, tool: 1 },
    });
    expect(machine.getSnapshot().tasks.map((task) => task.taskId)).toEqual([
      "w1",
      "k1",
      "t1",
    ]);

    machine.dispatch(event({ type: "WEB_SEARCH_COMPLETED", taskId: "w1" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "retrieving",
      active: { total: 2, webSearch: 0, knowledgeRetrieval: 1, tool: 1 },
    });

    machine.dispatch(
      event({ type: "KNOWLEDGE_RETRIEVAL_COMPLETED", taskId: "k1" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      active: { total: 1, webSearch: 0, knowledgeRetrieval: 0, tool: 1 },
    });

    machine.dispatch(
      event({ type: "TOOL_EXECUTION_COMPLETED", taskId: "t1", toolName: "todo_add" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "success",
      active: { total: 0, webSearch: 0, knowledgeRetrieval: 0, tool: 0 },
    });
  });

  it("重复开始与未知完成不会重复计数", () => {
    const { machine } = setup();
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    const duplicate = machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(duplicate).toMatchObject({ accepted: false, result: "duplicate" });
    expect(machine.getSnapshot().active.total).toBe(1);

    const unknown = machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        taskId: "missing",
        toolName: "todo_add",
      }),
    );
    expect(unknown).toMatchObject({ accepted: false, result: "unknown-task" });
    expect(machine.getSnapshot().active.total).toBe(1);
  });

  it("同类工具并发只按 taskId 移除", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "WEB_SEARCH_STARTED", taskId: "w1" }));
    machine.dispatch(event({ type: "WEB_SEARCH_STARTED", taskId: "w2" }));
    expect(machine.getSnapshot().active.webSearch).toBe(2);

    machine.dispatch(event({ type: "WEB_SEARCH_COMPLETED", taskId: "w1" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "searching",
      active: { total: 1, webSearch: 1 },
    });
    machine.dispatch(event({ type: "WEB_SEARCH_COMPLETED", taskId: "w2" }));
    expect(machine.getState()).toBe("success");
  });
});

describe("Character Interaction · 乱序与单调性", () => {
  it("seq 更小的事件被丢弃，不回退状态", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "STREAM_STARTED", seq: 10 }));
    expect(machine.getState()).toBe("speaking");

    const staleThinking = machine.dispatch(
      event({ type: "THINKING_STARTED", seq: 9 }),
    );
    expect(staleThinking).toMatchObject({ accepted: false, result: "stale" });
    expect(machine.getSnapshot()).toMatchObject({
      state: "speaking",
      seq: 10,
      thinking: false,
    });

    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        seq: 12,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      active: { total: 1, tool: 1 },
      seq: 12,
    });

    const staleComplete = machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        seq: 11,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(staleComplete).toMatchObject({ accepted: false, result: "stale" });
    expect(machine.getSnapshot().active.total).toBe(1);

    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        seq: 13,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "success",
      active: { total: 0 },
      seq: 13,
    });

    machine.dispatch(event({ type: "STREAM_COMPLETED", seq: 14 }));
    expect(machine.getState()).toBe("idle");
  });

  it("有 seq 时以序号为准，不因时间更早而丢弃", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "STREAM_STARTED", seq: 10, at: 200 }));
    const accepted = machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        seq: 11,
        at: 100,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(accepted.accepted).toBe(true);
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      active: { total: 1, tool: 1 },
      seq: 11,
    });
  });

  it("没有 seq 时用单调时间丢弃更早事件，相等时间允许", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "STREAM_STARTED", at: 200 }));
    expect(machine.getState()).toBe("speaking");

    const stale = machine.dispatch(event({ type: "THINKING_STARTED", at: 100 }));
    expect(stale).toMatchObject({ accepted: false, result: "stale" });
    expect(machine.getState()).toBe("speaking");

    const sameTime = machine.dispatch(event({ type: "STREAM_COMPLETED", at: 200 }));
    expect(sameTime.accepted).toBe(true);
    expect(machine.getState()).toBe("idle");
  });

  it("seq 相等按重复处理", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED", seq: 5 }));
    const duplicate = machine.dispatch(
      event({ type: "THINKING_STARTED", seq: 5 }),
    );
    expect(duplicate).toMatchObject({ accepted: false, result: "stale" });
    expect(machine.getState()).toBe("listening");
  });

  it("完成之后的迟到开始不会复活任务", () => {
    const { machine } = setup();
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        seq: 6,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        seq: 7,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        seq: 5,
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "success",
      active: { total: 0 },
      seq: 7,
    });
  });
});

describe("Character Interaction · 取消 / 超时 / 失败清理", () => {
  it("取消清理所有活动任务并回 idle", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "WEB_SEARCH_STARTED", taskId: "w1" }));
    machine.dispatch(
      event({ type: "KNOWLEDGE_RETRIEVAL_STARTED", taskId: "k1" }),
    );
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    machine.dispatch(event({ type: "TASK_FAILED", reason: "cancelled" }));

    expect(machine.getSnapshot()).toMatchObject({
      state: "idle",
      streaming: false,
      thinking: false,
      listening: false,
      lastError: null,
      active: { total: 0, webSearch: 0, knowledgeRetrieval: 0, tool: 0 },
    });
  });

  it("超时进入 error 并清理", () => {
    const { machine } = setup();
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    machine.dispatch(
      event({ type: "TASK_FAILED", reason: "timeout", message: "30s 未返回" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "error",
      lastError: "30s 未返回",
      active: { total: 0 },
    });
  });

  it("指定任务的取消只清理该任务，其他并发任务继续", () => {
    const { machine } = setup();
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t1", toolName: "todo_add" }),
    );
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t2", toolName: "todo_list" }),
    );
    machine.dispatch(
      event({ type: "TASK_FAILED", reason: "cancelled", taskId: "t1" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      active: { total: 1, tool: 1 },
      lastError: null,
    });
    machine.dispatch(
      event({ type: "TASK_FAILED", reason: "cancelled", taskId: "t2" }),
    );
    expect(machine.getState()).toBe("idle");
  });

  it("工具失败但有其他任务时保持执行态，最后一个失败才 error", () => {
    const { machine } = setup();
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t1", toolName: "todo_add" }),
    );
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t2", toolName: "todo_list" }),
    );
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        taskId: "t1",
        toolName: "todo_add",
        ok: false,
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      active: { total: 1, tool: 1 },
    });
    expect(machine.getSnapshot().lastError).toContain("todo_add");

    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        taskId: "t2",
        toolName: "todo_list",
        ok: false,
      }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "error",
      active: { total: 0 },
    });
  });

  it("流式失败/取消分别进入 error / idle，并清理残留任务", () => {
    const failed = setup();
    failed.machine.dispatch(event({ type: "STREAM_STARTED" }));
    failed.machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    failed.machine.dispatch(
      event({ type: "STREAM_COMPLETED", status: "failed", message: "stream 断开" }),
    );
    expect(failed.machine.getSnapshot()).toMatchObject({
      state: "error",
      lastError: "stream 断开",
      active: { total: 0 },
      streaming: false,
    });

    const cancelled = setup();
    cancelled.machine.dispatch(event({ type: "STREAM_STARTED" }));
    cancelled.machine.dispatch(
      event({ type: "STREAM_COMPLETED", status: "cancelled" }),
    );
    expect(cancelled.machine.getSnapshot()).toMatchObject({
      state: "idle",
      active: { total: 0 },
      streaming: false,
    });
  });

  it("流式开始退出思考，流式期间忽略迟到的思考开始", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "THINKING_STARTED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "thinking",
      thinking: true,
    });

    machine.dispatch(event({ type: "STREAM_STARTED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "speaking",
      thinking: false,
      streaming: true,
    });

    const ignored = machine.dispatch(event({ type: "THINKING_STARTED" }));
    expect(ignored).toMatchObject({ accepted: false, result: "ignored" });
    expect(machine.getSnapshot()).toMatchObject({
      state: "speaking",
      thinking: false,
    });
  });

  it("流式结束回 idle", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    machine.dispatch(event({ type: "THINKING_STARTED" }));
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    machine.dispatch(event({ type: "STREAM_COMPLETED" }));
    expect(machine.getSnapshot()).toMatchObject({
      state: "idle",
      listening: false,
      thinking: false,
      streaming: false,
    });
  });
});

describe("Character Interaction · 快照 / 订阅 / 时钟", () => {
  it("快照与状态优先级常量", () => {
    const { machine } = setup();
    expect(machine.getState()).toBe("idle");
    expect(machine.getSnapshot()).toMatchObject({
      state: "idle",
      previousState: "idle",
      seq: 0,
      turnId: "",
      active: { total: 0, webSearch: 0, knowledgeRetrieval: 0, tool: 0 },
      tasks: [],
      listening: false,
      thinking: false,
      streaming: false,
      lastError: null,
      lastEvent: null,
      lastToolName: null,
    });
    expect(CHARACTER_INTERACTION_STATE_PRIORITY.idle).toBeLessThan(
      CHARACTER_INTERACTION_STATE_PRIORITY.success,
    );
    expect(CHARACTER_INTERACTION_STATE_PRIORITY.success).toBeLessThan(
      CHARACTER_INTERACTION_STATE_PRIORITY.listening,
    );
    expect(CHARACTER_INTERACTION_STATE_PRIORITY.speaking).toBeLessThan(
      CHARACTER_INTERACTION_STATE_PRIORITY.error,
    );
  });

  it("订阅只收到被接受的状态转移，取消订阅后停止", () => {
    const { machine } = setup();
    const seen: string[] = [];
    const unsubscribe = machine.subscribe((_snapshot, transition) => {
      seen.push(`${transition.from}->${transition.to}:${transition.eventType}`);
    });

    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED", seq: 1 }));
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    expect(seen).toEqual([
      "idle->listening:USER_MESSAGE_RECEIVED",
      "listening->speaking:STREAM_STARTED",
    ]);

    unsubscribe();
    machine.dispatch(event({ type: "STREAM_COMPLETED" }));
    expect(seen).toHaveLength(2);
  });

  it("监听器抛错不影响状态机，onTransition 也会收到转移", () => {
    let optionCalls = 0;
    const machine = createCharacterInteractionMachine({
      onTransition: () => {
        optionCalls += 1;
      },
    });
    machine.subscribe(() => {
      throw new Error("listener boom");
    });
    const transition = machine.dispatch(
      event({ type: "USER_MESSAGE_RECEIVED" }),
    );
    expect(transition.accepted).toBe(true);
    expect(optionCalls).toBe(1);
    expect(machine.getState()).toBe("listening");
  });

  it("注入时钟：状态不变时不重置 since，updatedAt 仍前进", () => {
    const { machine, advance } = setup(1000);
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    advance(10);
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t1", toolName: "a" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      since: 1010,
      updatedAt: 1010,
    });

    advance(10);
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t2", toolName: "b" }),
    );
    expect(machine.getSnapshot()).toMatchObject({
      state: "tool_executing",
      since: 1010,
      updatedAt: 1020,
      active: { total: 2, tool: 2 },
    });
  });

  it("日志环形缓冲保留最近事件（含乱序）", () => {
    const machine = createCharacterInteractionMachine({ maxLogs: 2 });
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED", seq: 1 }));
    machine.dispatch(event({ type: "THINKING_STARTED", seq: 2 }));
    machine.dispatch(event({ type: "THINKING_STARTED", seq: 1 }));
    const logs = machine.getLogs();
    expect(logs).toHaveLength(2);
    expect(logs.map((entry) => entry.eventType)).toEqual([
      "THINKING_STARTED",
      "THINKING_STARTED",
    ]);
    expect(logs[1].result).toBe("stale");
  });
});

describe("Character Interaction · Agent 事件源", () => {
  it("piRunner 回调映射：思考/流式/工具开始结束", () => {
    const { machine } = setup();
    const source = createCharacterAgentInteractionSource({ machine });
    const seen: string[] = [];
    machine.subscribe((_snapshot, transition) => {
      seen.push(`${transition.eventType}:${transition.to}`);
    });

    source.beginTurn({ turnId: "turn-1" });
    expect(machine.getSnapshot()).toMatchObject({
      state: "listening",
      turnId: "turn-1",
    });

    source.onThinking();
    source.onThinking();
    expect(machine.getState()).toBe("thinking");
    expect(seen.filter((item) => item.startsWith("THINKING_STARTED"))).toHaveLength(1);

    source.onToolStart({ toolCallId: "call-1", toolName: "web_search" });
    expect(machine.getSnapshot()).toMatchObject({
      state: "searching",
      active: { total: 1, webSearch: 1 },
    });

    source.onToolEnd({
      toolCallId: "call-1",
      toolName: "web_search",
      isError: false,
    });
    expect(machine.getState()).toBe("success");

    source.onToken();
    source.onToken();
    expect(machine.getState()).toBe("speaking");
    expect(seen.filter((item) => item.startsWith("STREAM_STARTED"))).toHaveLength(1);

    source.completeStream();
    expect(machine.getState()).toBe("idle");
  });

  it("流式开始后的 onThinking 不会重新进入思考", () => {
    const { machine } = setup();
    const source = createCharacterAgentInteractionSource({ machine });
    source.beginTurn();
    source.onToken();
    source.onThinking();
    expect(machine.getSnapshot()).toMatchObject({
      state: "speaking",
      thinking: false,
    });
  });

  it("agent/turn/message/thinking/text 生命周期驱动 start 事件", () => {
    const { machine } = setup();
    const source = createCharacterAgentInteractionSource({ machine });

    source.beginTurn();
    source.onAgentStart();
    expect(machine.getState()).toBe("thinking");

    // agent_start 已进入 thinking，后续 turn/message 边界不重复派发
    source.onTurnStart();
    source.onAssistantMessageStart();
    expect(machine.getState()).toBe("thinking");

    source.onThinkingStart();
    source.onStreamStart();
    expect(machine.getState()).toBe("speaking");

    // 工具开始结束当前可见流，工具完成后下一轮重新 thinking
    source.onToolStart({ toolCallId: "c1", toolName: "todo_add" });
    expect(machine.getState()).toBe("tool_executing");
    source.onToolEnd({
      toolCallId: "c1",
      toolName: "todo_add",
      isError: false,
    });
    expect(machine.getState()).toBe("success");

    source.onTurnStart();
    expect(machine.getState()).toBe("thinking");
    source.onStreamStart();
    source.onToken();
    expect(machine.getState()).toBe("speaking");

    source.completeStream();
    expect(machine.getState()).toBe("idle");
  });

  it("超时 / 取消通过显式事件清理", () => {
    const timeout = setup();
    const timeoutSource = createCharacterAgentInteractionSource({
      machine: timeout.machine,
    });
    timeoutSource.beginTurn();
    timeoutSource.onToolStart({ toolCallId: "t1", toolName: "todo_add" });
    timeoutSource.fail({ reason: "timeout", message: "timeout" });
    expect(timeout.machine.getSnapshot()).toMatchObject({
      state: "error",
      active: { total: 0 },
    });

    const cancel = setup();
    const cancelSource = createCharacterAgentInteractionSource({
      machine: cancel.machine,
    });
    cancelSource.beginTurn();
    cancelSource.onToolStart({ toolCallId: "t1", toolName: "todo_add" });
    cancelSource.cancel();
    expect(cancel.machine.getSnapshot()).toMatchObject({
      state: "idle",
      active: { total: 0 },
    });
  });

  it("工具名归类与事件工厂", () => {
    for (const name of CHARACTER_WEB_TOOL_NAMES) {
      expect(classifyCharacterTool(name)).toBe("web_search");
      expect(characterToolStartEvent(name, "id")).toMatchObject({
        type: "WEB_SEARCH_STARTED",
        taskId: "id",
        toolName: name,
      });
    }
    for (const name of CHARACTER_KNOWLEDGE_TOOL_NAMES) {
      expect(classifyCharacterTool(name)).toBe("knowledge_retrieval");
      expect(characterToolStartEvent(name, "id")).toMatchObject({
        type: "KNOWLEDGE_RETRIEVAL_STARTED",
        taskId: "id",
        toolName: name,
      });
    }

    for (const name of [
      "kb_save",
      "kb_delete",
      "read_page",
      "notion_query",
      "todo_add",
      "",
    ]) {
      expect(classifyCharacterTool(name)).toBe("tool");
    }

    expect(characterToolEndEvent("kb_search", "id", true)).toMatchObject({
      type: "KNOWLEDGE_RETRIEVAL_COMPLETED",
      ok: false,
    });
    expect(characterToolEndEvent("todo_list", "id", false)).toMatchObject({
      type: "TOOL_EXECUTION_COMPLETED",
      ok: true,
    });
  });
});

describe("Character Interaction · Expression Bridge", () => {
  const base = setup().machine.getSnapshot();

  function snapshotOf(
    state: CharacterInteractionState,
    extra: Partial<CharacterInteractionSnapshot> = {},
  ): CharacterInteractionSnapshot {
    return { ...base, state, ...extra };
  }

  it("9 个状态都有映射，listening 降级 idle/neutral", () => {
    expect(Object.keys(INTERACTION_EXPRESSION_TABLE).sort()).toEqual(
      [
        "error",
        "idle",
        "listening",
        "retrieving",
        "searching",
        "speaking",
        "success",
        "thinking",
        "tool_executing",
      ].sort(),
    );
    expect(INTERACTION_EXPRESSION_TABLE.listening).toMatchObject({
      event: "idle",
      degraded: true,
    });

    const expected: [CharacterInteractionState, CharacterExpressionEvent][] = [
      ["idle", { type: "idle" }],
      ["listening", { type: "idle" }],
      ["thinking", { type: "thinking.start" }],
      ["searching", { type: "tool.start", toolName: "web_search" }],
      ["retrieving", { type: "tool.start", toolName: "kb_search" }],
      ["tool_executing", { type: "tool.start", toolName: "tool" }],
      ["speaking", { type: "reply.start" }],
      ["success", { type: "tool.success", toolName: "tool" }],
      ["error", { type: "reply.error" }],
    ];
    for (const [state, event] of expected) {
      expect(expressionEventForInteraction(snapshotOf(state))).toEqual(event);
    }
  });

  it("使用真实工具名、turnId 与错误信息，缺省时降级", () => {
    expect(
      expressionEventForInteraction(
        snapshotOf("searching", { lastToolName: "fetch_page" }),
      ),
    ).toEqual({ type: "tool.start", toolName: "fetch_page" });

    expect(
      expressionEventForInteraction(
        snapshotOf("thinking", { turnId: "turn-9" }),
      ),
    ).toEqual({ type: "thinking.start", turnId: "turn-9" });

    expect(
      expressionEventForInteraction(
        snapshotOf("error", { lastError: "boom", turnId: "turn-9" }),
      ),
    ).toEqual({
      type: "reply.error",
      message: "boom",
      turnId: "turn-9",
    });
  });

  it("只转发状态变化的转移，并发任务不重复触发表现", () => {
    const { machine } = setup();
    const fake = fakeExpressionEngine();
    const bridge = createCharacterInteractionExpressionBridge(
      machine,
      fake.engine,
    );

    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    expect(fake.events).toEqual([{ type: "idle" }]);

    machine.dispatch(event({ type: "THINKING_STARTED" }));
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_STARTED",
        taskId: "t2",
        toolName: "todo_list",
      }),
    );
    expect(fake.events).toEqual([
      { type: "idle" },
      { type: "thinking.start" },
      { type: "tool.start", toolName: "todo_add" },
    ]);

    const beforeComplete = fake.events.length;
    machine.dispatch(
      event({
        type: "TOOL_EXECUTION_COMPLETED",
        taskId: "t1",
        toolName: "todo_add",
      }),
    );
    expect(fake.events).toHaveLength(beforeComplete);
    expect(fake.events.at(-1)).toEqual({
      type: "tool.start",
      toolName: "todo_add",
    });

    bridge.dispose();
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    expect(fake.events).toHaveLength(3);
  });

  it("错误/成功/空闲事件按 Phase 5 合同转发", () => {
    const { machine } = setup();
    const fake = fakeExpressionEngine();
    const bridge = createCharacterInteractionExpressionBridge(
      machine,
      fake.engine,
    );

    machine.dispatch(
      event({ type: "TOOL_EXECUTION_STARTED", taskId: "t1", toolName: "kb_read" }),
    );
    machine.dispatch(
      event({ type: "TOOL_EXECUTION_COMPLETED", taskId: "t1", toolName: "kb_read" }),
    );
    expect(fake.events.at(-1)).toEqual({
      type: "tool.success",
      toolName: "kb_read",
    });

    machine.dispatch(event({ type: "TASK_FAILED", message: "失败原因" }));
    expect(fake.events.at(-1)).toEqual({
      type: "reply.error",
      message: "失败原因",
    });
    expect(bridge.getLastTransition()).not.toBeNull();
    expect(bridge.getLastError()).toBeNull();
  });

  it("没有 expression engine 时 no-op，引擎抛错被隔离", () => {
    const { machine } = setup();
    const noop = createCharacterInteractionExpressionBridge(machine, null);
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    expect(noop.getLastEvent()).toEqual({ type: "idle" });
    expect(noop.getLastTransition()).toBeNull();
    expect(noop.getLastError()).toBeNull();

    const fake = fakeExpressionEngine();
    const bridge = createCharacterInteractionExpressionBridge(machine, fake.engine);
    fake.throwOn("thinking.start");
    machine.dispatch(event({ type: "THINKING_STARTED" }));
    expect(bridge.getLastError()).toBe("expression engine exploded");
    machine.dispatch(event({ type: "STREAM_STARTED" }));
    expect(fake.events.at(-1)).toEqual({ type: "reply.start" });
  });

  it("emitCurrent 可以立即同步当前状态", () => {
    const { machine } = setup();
    machine.dispatch(event({ type: "USER_MESSAGE_RECEIVED" }));
    const fake = fakeExpressionEngine();
    createCharacterInteractionExpressionBridge(machine, fake.engine, {
      emitCurrent: true,
    });
    expect(fake.events).toEqual([{ type: "idle" }]);
  });
});
