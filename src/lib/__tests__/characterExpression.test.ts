import { beforeEach, describe, expect, it } from "vitest";

import {
  createCharacterExpressionEngine,
  createLive2DExpressionRuntimeAdapter,
  resolveExpression,
  type CharacterExpressionBinding,
  type CharacterExpressionMap,
  type CharacterExpressionRuntime,
} from "../character/expression";

class FakeRuntime implements CharacterExpressionRuntime {
  binds: { modelId: string; map: CharacterExpressionMap }[] = [];
  applies: {
    modelId: string;
    requestedEmotion: string;
    appliedEmotion: string;
    binding: CharacterExpressionBinding;
  }[] = [];
  resets = 0;
  failNext: string | null = null;

  bindModel(input: { modelId: string; map: CharacterExpressionMap }): void {
    this.binds.push(input);
  }

  apply(input: {
    modelId: string;
    requestedEmotion: string;
    appliedEmotion: string;
    binding: CharacterExpressionBinding;
  }): void {
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      throw new Error(message);
    }
    this.applies.push(input);
  }

  reset(): void {
    this.resets += 1;
  }
}

const MAP: CharacterExpressionMap = {
  neutral: { expression: "neutral.exp" },
  happy: { expression: "happy.exp", motion: "smile01" },
  sad: { expression: "sad.exp", motion: "sad01" },
  angry: { expression: "angry.exp", motion: "angry01" },
  thinking: { expression: "thinking.exp" },
  surprised: { expression: "surprised.exp" },
  shy: { expression: "shy.exp" },
};

function setup(map: CharacterExpressionMap = MAP) {
  let now = 0;
  const runtime = new FakeRuntime();
  const engine = createCharacterExpressionEngine({
    runtime,
    clock: () => now,
    sameStateDebounceMs: 500,
    switchDebounceMs: 200,
    emotionHoldMs: 1600,
  });
  engine.bindModel("m1", map);
  return {
    engine,
    runtime,
    advance(ms: number) {
      now += ms;
      return now;
    },
    now: () => now,
  };
}

beforeEach(() => {
  // 每个测试独立 engine；无全局状态
});

describe("Expression Engine · 映射与降级", () => {
  it("按模型 emotion → expression/motion 映射落地", () => {
    const { engine, runtime } = setup();
    const transition = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });

    expect(transition).toMatchObject({
      accepted: true,
      requestedEmotion: "happy",
      appliedEmotion: "happy",
      state: "happy",
      fallback: false,
    });
    expect(transition.binding).toEqual({
      expression: "happy.exp",
      motion: "smile01",
    });
    expect(runtime.binds).toHaveLength(1);
    expect(runtime.applies[0]).toMatchObject({
      modelId: "m1",
      requestedEmotion: "happy",
      appliedEmotion: "happy",
      binding: { expression: "happy.exp", motion: "smile01" },
    });
    expect(engine.getSnapshot()).toMatchObject({
      modelId: "m1",
      state: "happy",
      emotion: "happy",
      appliedEmotion: "happy",
    });
  });

  it("缺失情绪映射降级 neutral；neutral 也缺失时 reset 空实现", () => {
    const neutralOnly = setup({ neutral: { expression: "neutral.exp" } });
    const happy = neutralOnly.engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(happy).toMatchObject({
      accepted: true,
      requestedEmotion: "happy",
      appliedEmotion: "neutral",
      fallback: true,
    });
    expect(neutralOnly.runtime.applies[0].binding).toEqual({
      expression: "neutral.exp",
    });
    expect(neutralOnly.engine.getLogs().at(-1)).toMatchObject({ fallback: true });

    const empty = setup({});
    const sad = empty.engine.handle({
      type: "emotion",
      emotion: "sad",
      source: "agent",
    });
    expect(sad).toMatchObject({
      accepted: true,
      appliedEmotion: "neutral",
      fallback: true,
      binding: null,
    });
    expect(empty.runtime.applies).toHaveLength(0);
    expect(empty.runtime.resets).toBeGreaterThan(0);
  });

  it("resolveExpression 直接命中 / neutral 回退 / 空绑定", () => {
    expect(resolveExpression({ happy: { expression: "h" } }, "happy")).toEqual({
      requestedEmotion: "happy",
      appliedEmotion: "happy",
      binding: { expression: "h" },
      fallback: false,
    });
    expect(resolveExpression({ neutral: { motion: "idle01" } }, "sad")).toEqual({
      requestedEmotion: "sad",
      appliedEmotion: "neutral",
      binding: { motion: "idle01" },
      fallback: true,
    });
    expect(resolveExpression({ happy: { expression: "  " } }, "happy")).toMatchObject({
      appliedEmotion: "neutral",
      binding: null,
      fallback: true,
    });
  });

  it("无模型时纯空实现：状态可更新，不调用表现层", () => {
    const { engine, runtime } = setup();
    runtime.binds = [];
    runtime.applies = [];
    engine.bindModel("");
    const transition = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(transition).toMatchObject({
      accepted: true,
      state: "happy",
      appliedEmotion: "neutral",
      fallback: true,
    });
    expect(runtime.binds).toHaveLength(0);
    expect(runtime.applies).toHaveLength(0);
  });
});

describe("Expression Engine · 防抖、优先级与互不覆盖", () => {
  it("同状态 500ms 内去重，超过后允许重播", () => {
    const { engine, runtime, advance } = setup();
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    advance(300);
    const second = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(second).toMatchObject({ accepted: false, result: "debounced" });
    advance(300);
    const third = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(third.accepted).toBe(true);
    expect(runtime.applies).toHaveLength(2);
  });

  it("高优先级可打断；同优先级在持有期不互相覆盖", () => {
    const { engine, advance } = setup();
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    advance(100);
    const sad = engine.handle({ type: "emotion", emotion: "sad", source: "agent" });
    expect(sad).toMatchObject({ accepted: false, result: "equal-priority" });
    expect(engine.getSnapshot().state).toBe("happy");

    advance(100);
    const angry = engine.handle({
      type: "emotion",
      emotion: "angry",
      source: "agent",
    });
    expect(angry).toMatchObject({ accepted: true, state: "angry" });
  });

  it("低优先级进入 pending，持有结束后由 tick 落地", () => {
    const { engine, advance } = setup();
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    advance(100);
    const thinking = engine.handle({
      type: "emotion",
      emotion: "thinking",
      source: "agent",
    });
    expect(thinking).toMatchObject({ accepted: false, result: "lower-priority" });
    expect(engine.getSnapshot().state).toBe("happy");

    advance(1000);
    expect(engine.tick()).toBeNull();
    advance(600);
    const applied = engine.tick();
    expect(applied).toMatchObject({ accepted: true, state: "thinking" });
    expect(engine.getSnapshot().state).toBe("thinking");
  });

  it("情绪持有结束后自动回到自然待机", () => {
    const { engine, advance } = setup();
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    advance(1000);
    expect(engine.tick()).toBeNull();
    advance(600);
    const idle = engine.tick();
    expect(idle).toMatchObject({ accepted: true, state: "idle" });
    expect(engine.getSnapshot().emotion).toBe("neutral");
  });

  it("表现层失败被隔离，记录 lastError 后继续工作", () => {
    const { engine, runtime, advance } = setup();
    runtime.failNext = "adapter boom";
    const failed = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(failed.accepted).toBe(true);
    expect(failed.error).toBe("adapter boom");
    expect(engine.getSnapshot().lastError).toBe("adapter boom");
    expect(engine.getSnapshot().state).toBe("happy");

    advance(2000);
    const next = engine.handle({
      type: "emotion",
      emotion: "sad",
      source: "agent",
    });
    expect(next).toMatchObject({ accepted: true, state: "sad" });
    expect(next.error).toBeUndefined();
    expect(runtime.applies).toHaveLength(1);
  });

  it("日志记录请求、结果、降级与错误", () => {
    const { engine, runtime, advance } = setup({ neutral: { expression: "n" } });
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    advance(2000);
    runtime.failNext = "fail";
    engine.handle({ type: "emotion", emotion: "sad", source: "agent" });
    const logs = engine.getLogs();
    expect(logs[0]).toMatchObject({
      eventType: "emotion",
      requestedEmotion: "happy",
      appliedEmotion: "neutral",
      fallback: true,
      result: "applied",
    });
    expect(logs[1]?.error).toBe("fail");
  });
});

describe("Expression Engine · 结构化生命周期事件", () => {
  it("思考 → 回复 → 待机 → 工具 → 开心/难过", () => {
    const { engine, advance } = setup();

    expect(engine.handle({ type: "thinking.start" })).toMatchObject({
      accepted: true,
      state: "thinking",
      requestedEmotion: "thinking",
    });
    advance(100);
    expect(engine.handle({ type: "reply.start" })).toMatchObject({
      accepted: true,
      state: "replying",
    });
    advance(100);
    expect(engine.handle({ type: "reply.complete" })).toMatchObject({
      accepted: true,
      state: "idle",
    });
    advance(100);
    expect(engine.handle({ type: "tool.start", toolName: "search" })).toMatchObject({
      accepted: true,
      state: "thinking",
    });
    advance(100);
    expect(engine.handle({ type: "tool.success", toolName: "search" })).toMatchObject({
      accepted: true,
      state: "happy",
      requestedEmotion: "happy",
    });
    advance(2000);
    expect(engine.handle({ type: "tool.error", toolName: "search" })).toMatchObject({
      accepted: true,
      state: "sad",
      requestedEmotion: "sad",
    });
  });

  it("回复失败直接进入难过", () => {
    const { engine } = setup();
    expect(engine.handle({ type: "reply.error" })).toMatchObject({
      accepted: true,
      state: "sad",
      requestedEmotion: "sad",
    });
  });

  it("事件规则可覆盖默认 tool.success", () => {
    const runtime = new FakeRuntime();
    const engine = createCharacterExpressionEngine({
      runtime,
      clock: () => 0,
      eventMap: {
        "tool.success": {
          emotion: "neutral",
          state: "idle",
          priority: 0,
          holdMs: 0,
        },
      },
    });
    engine.bindModel("m1", MAP);
    expect(engine.handle({ type: "tool.success", toolName: "search" })).toMatchObject({
      accepted: true,
      state: "idle",
      requestedEmotion: "neutral",
    });
  });
});

describe("Expression Engine · 模型切换与 Live2D 适配", () => {
  it("模型切换后重新绑定映射，不残留旧模型映射", () => {
    const { engine, runtime } = setup();
    engine.handle({ type: "emotion", emotion: "happy", source: "agent" });
    expect(runtime.applies[0].binding.expression).toBe("happy.exp");

    engine.bindModel("m2", { happy: { expression: "m2-happy.exp" } });
    expect(engine.getSnapshot()).toMatchObject({ modelId: "m2", state: "idle" });
    expect(runtime.binds.at(-1)).toMatchObject({ modelId: "m2" });

    const transition = engine.handle({
      type: "emotion",
      emotion: "happy",
      source: "agent",
    });
    expect(transition.binding).toEqual({ expression: "m2-happy.exp" });
    expect(runtime.applies.at(-1)?.binding.expression).toBe("m2-happy.exp");
  });

  it("Live2D adapter 先 motion 后 expression，reset 转接宿主", async () => {
    const calls: string[] = [];
    const adapter = createLive2DExpressionRuntimeAdapter({
      bindModel: ({ modelId }) => {
        calls.push(`bind:${modelId}`);
      },
      playMotion: (group, name, priority) => {
        calls.push(`motion:${group}:${name}:${priority ?? ""}`);
      },
      setExpression: (name) => {
        calls.push(`expression:${name}`);
      },
      resetExpression: () => {
        calls.push("reset");
      },
    });

    await adapter.bindModel({ modelId: "m1", map: {} });
    await adapter.apply({
      modelId: "m1",
      requestedEmotion: "happy",
      appliedEmotion: "happy",
      binding: {
        expression: "happy.exp",
        motion: "smile01",
        motionGroup: "2",
        motionPriority: 3,
      },
    });
    await adapter.reset({ modelId: "m1" });

    expect(calls).toEqual([
      "bind:m1",
      "motion:2:smile01:3",
      "expression:happy.exp",
      "reset",
    ]);
  });

  it("Live2D adapter 单独失败不阻止另一个表现调用", async () => {
    const calls: string[] = [];
    const adapter = createLive2DExpressionRuntimeAdapter({
      playMotion: () => {
        calls.push("motion");
        throw new Error("motion failed");
      },
      setExpression: () => {
        calls.push("expression");
      },
    });
    await expect(
      adapter.apply({
        modelId: "m1",
        requestedEmotion: "happy",
        appliedEmotion: "happy",
        binding: { motion: "smile01", expression: "happy.exp" },
      }),
    ).rejects.toThrow("motion failed");
    expect(calls).toEqual(["motion", "expression"]);
  });
});
