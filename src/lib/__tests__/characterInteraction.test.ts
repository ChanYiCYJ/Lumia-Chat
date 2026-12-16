import { describe, expect, it } from "vitest";

import {
  classifyTool,
  createCharacterInteractionMachine,
  type CharacterEvent,
  type CharacterInteractionOptions,
} from "../character/interaction";
import type { CharacterExpressionEvent } from "../character/expression";

function setup(options: CharacterInteractionOptions = {}) {
  let now = 0;
  const expressions: CharacterExpressionEvent[] = [];
  const machine = createCharacterInteractionMachine({
    clock: () => now,
    successHoldMs: 900,
    channelTimeoutMs: 10_000,
    thinkingTimeoutMs: 20_000,
    ...options,
    onExpression: (event) => {
      expressions.push(event);
      options.onExpression?.(event);
    },
  });
  return {
    machine,
    expressions,
    advance(ms: number) {
      now += ms;
      return now;
    },
    now: () => now,
  };
}

const turn = (type: string, extra: Record<string, unknown> = {}): CharacterEvent =>
  ({ type, turnId: "t1", ...extra }) as CharacterEvent;

describe("Character Interaction · 状态推导", () => {
  it("用户消息先进入 listening，思考事件后进入 thinking", () => {
    const { machine } = setup();
    expect(machine.getSnapshot().state).toBe("idle");

    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    expect(machine.getSnapshot().state).toBe("listening");
    expect(machine.getSnapshot().turnId).toBe("t1");

    machine.handle(turn("THINKING_STARTED"));
    expect(machine.getSnapshot().state).toBe("thinking");
    expect(machine.getSnapshot().thinking).toBe(true);
  });

  it("生成开始必须退出思考，进入 speaking", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    machine.handle(turn("STREAM_STARTED"));

    const snapshot = machine.getSnapshot();
    expect(snapshot.state).toBe("speaking");
    expect(snapshot.thinking).toBe(false);
    expect(snapshot.streaming).toBe(true);
  });

  it("搜索/知识库/工具按真实 taskId 并发计数，不会被单条结束提前清掉", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(
      turn("WEB_SEARCH_STARTED", { taskId: "call-1", detail: "量子计算" }),
    );
    machine.handle(
      turn("WEB_SEARCH_STARTED", { taskId: "call-2", detail: "扩散模型" }),
    );
    expect(machine.getSnapshot().state).toBe("searching");
    expect(machine.getSnapshot().active).toHaveLength(2);

    machine.handle(turn("WEB_SEARCH_FINISHED", { taskId: "call-1" }));
    expect(machine.getSnapshot().state).toBe("searching");

    machine.handle(turn("WEB_SEARCH_FINISHED", { taskId: "call-2" }));
    expect(machine.getSnapshot().state).not.toBe("searching");
  });

  it("跨类别并发按固定优先级取状态，结束后回落到剩余任务类别", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("TOOL_EXECUTION_STARTED", { taskId: "t-1", toolName: "mcp_x" }));
    expect(machine.getSnapshot().state).toBe("tool_executing");
    machine.handle(turn("KNOWLEDGE_SEARCH_STARTED", { taskId: "k-1" }));
    expect(machine.getSnapshot().state).toBe("retrieving");
    machine.handle(turn("WEB_SEARCH_STARTED", { taskId: "w-1" }));
    expect(machine.getSnapshot().state).toBe("searching");

    machine.handle(turn("WEB_SEARCH_FINISHED", { taskId: "w-1" }));
    expect(machine.getSnapshot().state).toBe("retrieving");
    machine.handle(turn("KNOWLEDGE_SEARCH_FINISHED", { taskId: "k-1" }));
    expect(machine.getSnapshot().state).toBe("tool_executing");
  });
});

describe("Character Interaction · 乱序与隔离", () => {
  it("晚到的未知 taskId 结束事件被忽略，状态不回退", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("STREAM_STARTED"));

    const transition = machine.handle(
      turn("TOOL_EXECUTION_FINISHED", { taskId: "ghost", ok: true }),
    );
    expect(transition.accepted).toBe(false);
    expect(transition.ignored).toBe(true);
    expect(transition.reason).toBe("unknown-task");
    expect(machine.getSnapshot().state).toBe("speaking");
  });

  it("上一轮的迟到事件不会污染新一轮", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    machine.handle({ type: "USER_MESSAGE", turnId: "t2" });
    machine.handle(turn("THINKING_STARTED")); // t1 的事件

    expect(machine.getSnapshot().turnId).toBe("t2");
    expect(machine.getSnapshot().state).toBe("listening");

    machine.handle({ type: "THINKING_STARTED", turnId: "t2" });
    expect(machine.getSnapshot().state).toBe("thinking");
  });
});

describe("Character Interaction · 完成/失败/取消/超时", () => {
  it("完成后 success 保持展示时长再回 idle", () => {
    const { machine, advance } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    machine.handle(turn("STREAM_STARTED"));
    machine.handle(turn("STREAM_FINISHED"));
    machine.handle(turn("TASK_COMPLETED"));

    expect(machine.getSnapshot().state).toBe("success");
    advance(899);
    expect(machine.tick()).toBeNull();
    expect(machine.getSnapshot().state).toBe("success");
    advance(1);
    expect(machine.tick()?.state).toBe("idle");
    expect(machine.getSnapshot().state).toBe("idle");
  });

  it("失败保留错误状态，不会被 tick 清掉，也不会无限加载", () => {
    const { machine, advance } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    machine.handle(
      turn("TASK_FAILED", { message: "模型鉴权失败" }),
    );

    expect(machine.getSnapshot().state).toBe("error");
    expect(machine.getSnapshot().error).toBe("模型鉴权失败");
    advance(60_000);
    expect(machine.tick()).toBeNull();
    expect(machine.getSnapshot().state).toBe("error");

    machine.handle({ type: "USER_MESSAGE", turnId: "t2" });
    expect(machine.getSnapshot().state).toBe("listening");
    expect(machine.getSnapshot().error).toBeNull();
  });

  it("取消会清空活动任务并回 idle", () => {
    const { machine } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("WEB_SEARCH_STARTED", { taskId: "w-1" }));
    machine.handle(turn("TOOL_EXECUTION_STARTED", { taskId: "t-1", toolName: "kb_save" }));
    machine.handle(turn("TASK_CANCELLED", { reason: "user-abort" }));

    expect(machine.getSnapshot().state).toBe("idle");
    expect(machine.getSnapshot().active).toHaveLength(0);
  });

  it("任务超时自动转 error 并清空，不留转圈", () => {
    const { machine, advance } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("WEB_SEARCH_STARTED", { taskId: "w-1", detail: "慢搜索" }));
    advance(10_000);

    const transition = machine.tick();
    expect(transition?.state).toBe("error");
    expect(machine.getSnapshot().state).toBe("error");
    expect(machine.getSnapshot().error).toContain("超时");
    expect(machine.getSnapshot().active).toHaveLength(0);
  });

  it("只思考不产出时按 thinking 超时兜底", () => {
    const { machine, advance } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    advance(20_000);

    expect(machine.tick()?.state).toBe("error");
    expect(machine.getSnapshot().error).toContain("思考超时");
  });
});

describe("Character Interaction · 表情事件复用 Phase 5", () => {
  it("事件按顺序映射为 CharacterExpressionEvent", () => {
    const { machine, expressions } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("THINKING_STARTED"));
    machine.handle(turn("KNOWLEDGE_SEARCH_STARTED", { taskId: "k-1" }));
    machine.handle(turn("KNOWLEDGE_SEARCH_FINISHED", { taskId: "k-1" }));
    machine.handle(turn("STREAM_STARTED"));
    machine.handle(turn("TASK_COMPLETED"));

    expect(expressions.map((event) => event.type)).toEqual([
      "thinking.start",
      "tool.start",
      "tool.success",
      "reply.start",
      "reply.complete",
    ]);
  });

  it("工具失败映射为 tool.error，任务失败映射为 reply.error", () => {
    const { machine, expressions } = setup();
    machine.handle({ type: "USER_MESSAGE", turnId: "t1" });
    machine.handle(turn("TOOL_EXECUTION_STARTED", { taskId: "t-1", toolName: "kb_search" }));
    machine.handle(
      turn("TOOL_EXECUTION_FINISHED", { taskId: "t-1", ok: false, message: "网络错误" }),
    );
    machine.handle(turn("TASK_FAILED", { message: "最终失败" }));

    expect(expressions.map((event) => event.type)).toEqual([
      "tool.start",
      "tool.error",
      "reply.error",
    ]);
  });
});

describe("classifyTool", () => {
  it("按真实插件工具名分类", () => {
    expect(classifyTool("web_search")).toBe("web");
    expect(classifyTool("fetch_page")).toBe("web");
    expect(classifyTool("kb_search")).toBe("knowledge");
    expect(classifyTool("kb_read")).toBe("knowledge");
    expect(classifyTool("mcp_wechat_books")).toBe("tool");
    expect(classifyTool("live2d_perform")).toBe("tool");
  });
});
