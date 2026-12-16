/**
 * P3：深度预算、单轮上限、token 软/硬预算与收尾阶梯
 * 覆盖：DEPTH_BUDGET 生效、回滚路径、callsPerTurn、L1–L4、runner finalize 回传。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALLS_PER_TURN_KEY,
  DEPTH_BUDGET,
  ORCHESTRATOR_V2_KEY,
  decideLadder,
  decideTurnPolicy,
  isOrchestratorV2Enabled,
  loadCallsPerTurnOverride,
  toPolicyTrace,
  withDepth,
  type LadderLimits,
} from "../agent/orchestrator";
import { resolveRunLimits, runAgentTurn } from "../agent/piRunner";
import type { AIChatConfig } from "../types";

const cfg: AIChatConfig = {
  endpoint: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "deepseek-v4-flash",
  botName: "测试",
  systemPrompt: "你是助手",
};

function sse(chunks: string[]): Response {
  const body = chunks.map((c) => `data: ${c}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const TOOL_CALL_CHUNK =
  '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"write_artifact","arguments":"{\\"kind\\":\\"note\\",\\"title\\":\\"t\\",\\"content\\":\\"c\\"}"}}]}}]}';

const usageChunk = (total: number) =>
  `{"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":${total - 20},"completion_tokens":20,"total_tokens":${total}}}`;

const textStopChunk =
  '{"choices":[{"delta":{"content":"最终回答"},"finish_reason":"stop"}]}';

const limits: LadderLimits = {
  turnLimit: 5,
  callLimit: 8,
  softTokens: 100,
  hardTokens: 300,
  finalizeTurnsBefore: 2,
  finalizeCallsBefore: 4,
};

describe("P3 DEPTH_BUDGET 生效", () => {
  it("D1（普通提问）：5 轮 / 8 次 / 单轮 2 / 40k 字符", () => {
    const policy = decideTurnPolicy({
      mode: "auto",
      text: "帮我解释一下 JavaScript 闭包的应用场景",
      infoQuery: true,
    });
    expect(policy.depth).toBe("D1");
    expect(policy.budget).toEqual({
      turns: 5,
      toolCalls: 8,
      callsPerTurn: 2,
      softTokens: 150_000,
      hardTokens: 300_000,
    });
    expect(policy.context.maxRequestChars).toBe(40_000);
    expect(resolveRunLimits({ mode: "auto", policy })).toMatchObject({
      turnLimit: 5,
      callLimit: 8,
      callsPerTurn: 2,
      maxRequestChars: 40_000,
    });
  });

  it("D3（长文任务）：20 轮 / 48 次 / 单轮 5 / 96k，收尾保留 write_artifact", () => {
    const policy = decideTurnPolicy({
      mode: "deep",
      text: "帮我写一篇 2026 年手机盘点",
    });
    expect(policy.depth).toBe("D3");
    expect(policy.budget.turns).toBe(DEPTH_BUDGET.D3.turns);
    expect(policy.context.maxRequestChars).toBe(96_000);
    expect(policy.finalize.tools).toEqual(["write_artifact"]);
    expect(resolveRunLimits({ mode: "deep", policy })).toMatchObject({
      turnLimit: 20,
      callLimit: 48,
      callsPerTurn: 5,
      maxRequestChars: 96_000,
      softTokens: 1_200_000,
      hardTokens: 2_400_000,
    });
  });

  it("回滚路径：无 policy 时仍走旧 BUDGET，且不启用单轮/token 预算", () => {
    expect(resolveRunLimits({ mode: "fast" })).toMatchObject({
      turnLimit: 5,
      callLimit: 8,
      callsPerTurn: 0,
      maxRequestChars: 60_000,
      softTokens: 0,
      hardTokens: 0,
      finalizeTools: [],
    });
    expect(resolveRunLimits({ mode: "deep" })).toMatchObject({
      turnLimit: 16,
      callLimit: 36,
    });
  });

  it("显式 maxTurns / contextMaxChars 优先于 policy", () => {
    const policy = decideTurnPolicy({
      mode: "auto",
      text: "帮我解释一下 JavaScript 闭包的应用场景",
      infoQuery: true,
    });
    expect(
      resolveRunLimits({ mode: "auto", policy, maxTurns: 2 }).turnLimit,
    ).toBe(2);
    expect(
      resolveRunLimits({ mode: "auto", policy, contextMaxChars: 12_000 })
        .maxRequestChars,
    ).toBe(12_000);
  });
});

describe("P3 单轮上限 callsPerTurn", () => {
  it("默认按深度：D1=2、D2=4、D3=5", () => {
    expect(decideTurnPolicy({ mode: "auto", depth: "D1" }).budget.callsPerTurn).toBe(2);
    expect(decideTurnPolicy({ mode: "auto", depth: "D2" }).budget.callsPerTurn).toBe(4);
    expect(decideTurnPolicy({ mode: "auto", depth: "D3" }).budget.callsPerTurn).toBe(5);
  });

  it("可通过 decideTurnPolicy 覆盖，0 = 不限", () => {
    expect(
      decideTurnPolicy({ mode: "auto", depth: "D1", callsPerTurn: 0 }).budget
        .callsPerTurn,
    ).toBe(0);
    expect(
      decideTurnPolicy({ mode: "auto", depth: "D1", callsPerTurn: 9 }).budget
        .callsPerTurn,
    ).toBe(9);
  });

  it("存储覆盖项 kimo_orchestrator_calls_per_turn", () => {
    afterEach(() => localStorage.removeItem(CALLS_PER_TURN_KEY));
    expect(loadCallsPerTurnOverride()).toBeUndefined();
    localStorage.setItem(CALLS_PER_TURN_KEY, "0");
    expect(loadCallsPerTurnOverride()).toBe(0);
    localStorage.setItem(CALLS_PER_TURN_KEY, "3");
    expect(loadCallsPerTurnOverride()).toBe(3);
    localStorage.setItem(CALLS_PER_TURN_KEY, "-1");
    expect(loadCallsPerTurnOverride()).toBeUndefined();
  });
});

describe("P3 收尾阶梯 decideLadder", () => {
  const base = { stage: 0 as const, contentEmpty: false, tokens: 0, turn: 1, toolCalls: 0 };

  it("超软预算（<1.5 倍）→ L1 收敛", () => {
    expect(decideLadder({ ...base, tokens: 120 }, limits)).toMatchObject({
      kind: "converge",
      ladder: "L1",
      reason: "budgetTokensSoft",
    });
  });

  it("超软预算 1.5 倍 → L2 总结", () => {
    expect(decideLadder({ ...base, tokens: 200 }, limits)).toMatchObject({
      kind: "summarize",
      ladder: "L2",
      reason: "budgetTokensSoft",
    });
  });

  it("接近轮次/工具上限 → L2（原因区分）", () => {
    expect(
      decideLadder({ ...base, turn: 3 }, limits),
    ).toMatchObject({ kind: "summarize", ladder: "L2", reason: "budgetTurns" });
    expect(
      decideLadder({ ...base, toolCalls: 4 }, limits),
    ).toMatchObject({ kind: "summarize", ladder: "L2", reason: "budgetCalls" });
  });

  it("L2 轮仍无正文 → L3 结构化兜底（只一次）", () => {
    const s = { ...base, stage: 2 as const, contentEmpty: true, tokens: 200 };
    expect(decideLadder(s, limits)).toMatchObject({ kind: "structured", ladder: "L3" });
    expect(decideLadder({ ...s, stage: 3 as const }, limits)).toEqual({ kind: "none" });
  });

  it("超硬预算 → L4 收口", () => {
    expect(decideLadder({ ...base, tokens: 400 }, limits)).toMatchObject({
      kind: "end",
      ladder: "L4",
      reason: "budgetTokensHard",
    });
  });

  it("L1 阶段不重复注入，正常状态继续", () => {
    expect(decideLadder({ ...base, stage: 1, tokens: 120 }, limits)).toEqual({
      kind: "none",
    });
  });
});

describe("P3 升级/降级（withDepth）", () => {
  it("升级：预算与上下文一起抬高", () => {
    const p = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const up = withDepth(p, "D2");
    expect(up.budget.turns).toBe(DEPTH_BUDGET.D2.turns);
    expect(up.context.maxRequestChars).toBe(DEPTH_BUDGET.D2.maxRequestChars);
    expect(up.finalize.tools).toEqual([]);
  });

  it("降级：深度与预算回落", () => {
    const p = decideTurnPolicy({ mode: "deep", depth: "D3" });
    const down = withDepth(p, "D0");
    expect(down.budget.toolCalls).toBe(0);
    expect(down.budget.callsPerTurn).toBe(1);
  });
});

describe("P3 trace 与开关", () => {
  it("toPolicyTrace 记录预算、深度、收尾原因；回滚时为空", () => {
    const policy = decideTurnPolicy({
      mode: "auto",
      text: "帮我解释一下 JavaScript 闭包的应用场景",
      infoQuery: true,
    });
    const trace = toPolicyTrace({
      policy,
      limits: resolveRunLimits({ mode: "auto", policy }),
      finalize: { ladder: "L2", reason: "budgetTokensSoft" },
      tokens: 1234,
    });
    expect(trace.policyDepth).toBe("D1");
    expect(trace.policyCallsPerTurn).toBe(2);
    expect(trace.policyFinalize).toBe("L2/budgetTokensSoft");
    expect(trace.policyFinalizeReason).toBe("budgetTokensSoft");
    expect(trace.policyTokens).toBe(1234);
    expect(toPolicyTrace({ tokens: 0 })).toEqual({});
  });

  it("开关默认开启，0 回滚", () => {
    afterEach(() => localStorage.removeItem(ORCHESTRATOR_V2_KEY));
    expect(isOrchestratorV2Enabled()).toBe(true);
    localStorage.setItem(ORCHESTRATOR_V2_KEY, "0");
    expect(isOrchestratorV2Enabled()).toBe(false);
  });
});

describe("P3 runner：预算与收尾实际生效", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("turns=1：工具轮后不再请求，finalize=L4/budgetTurns", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sse([TOOL_CALL_CHUNK, '{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}']));
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "写个产物",
      signal: new AbortController().signal,
      policy: { ...policy, budget: { ...policy.budget, turns: 1 } },
      toolContext: {
        pageId: 1,
        sessionId: "p3-turns",
        mode: "auto",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.turns).toBe(1);
    expect(res.finalize).toMatchObject({ ladder: "L4", reason: "budgetTurns" });
  });

  it("硬 token 预算：一轮即收口，finalize=L4/budgetTokensHard", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse(['{"choices":[{"delta":{"content":"答"},"finish_reason":"stop"}]}', usageChunk(400)]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "你好",
      signal: new AbortController().signal,
      policy: {
        ...policy,
        budget: { ...policy.budget, softTokens: 100, hardTokens: 300 },
      },
      toolContext: {
        pageId: 1,
        sessionId: "p3-hard",
        mode: "auto",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(res.finalize).toMatchObject({
      ladder: "L4",
      reason: "budgetTokensHard",
    });
  });

  it("软 token 预算：先 L1 收敛，再正常收尾", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sse([TOOL_CALL_CHUNK, usageChunk(120)]))
      .mockResolvedValueOnce(sse([textStopChunk]));
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "整理一下",
      signal: new AbortController().signal,
      policy: {
        ...policy,
        budget: { ...policy.budget, softTokens: 100, hardTokens: 300 },
      },
      toolContext: {
        pageId: 1,
        sessionId: "p3-soft",
        mode: "auto",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.finalize).toMatchObject({
      ladder: "L1",
      reason: "budgetTokensSoft",
    });
    expect(res.content).toContain("最终回答");
  });
});
