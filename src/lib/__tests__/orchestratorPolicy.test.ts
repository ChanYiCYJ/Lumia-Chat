/**
 * P3：深度预算、单轮上限、token 软/硬预算与收尾阶梯
 * 覆盖：DEPTH_BUDGET 生效、回滚路径、callsPerTurn、L1–L4、runner finalize 回传。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALLS_PER_TURN_KEY,
  DEPTH_BUDGET,
  MAX_UPGRADES,
  ORCHESTRATOR_V2_KEY,
  UPGRADE_COOLDOWN_TURNS,
  decideLadder,
  decideRuntimeDepth,
  decideTurnPolicy,
  formatTransitions,
  isOrchestratorV2Enabled,
  loadCallsPerTurnOverride,
  toPolicyTrace,
  withDepth,
  type LadderLimits,
  type RuntimeSignals,
} from "../agent/orchestrator";
import {
  FINALIZE_STRUCTURED_TEXT,
  resolveRunLimits,
  runAgentTurn,
} from "../agent/piRunner";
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

  it("L3 端到端：L2 轮无正文 → 禁用工具并注入「结论/依据/缺口」", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sse([TOOL_CALL_CHUNK, usageChunk(200)]))
      .mockResolvedValueOnce(sse([TOOL_CALL_CHUNK, TEXT_TOOL_CALL_STOP]))
      .mockResolvedValueOnce(sse([textStopChunk]));
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "deep", depth: "D3" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "整理成文章",
      signal: new AbortController().signal,
      policy: {
        ...policy,
        budget: { ...policy.budget, softTokens: 100, hardTokens: 300_000 },
      },
      toolContext: {
        pageId: 1,
        sessionId: "p3-l3",
        mode: "deep",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.finalize?.ladder).toBe("L3");
    // 收尾提示词要求模型按「结论 / 依据 / 缺口」输出
    expect(FINALIZE_STRUCTURED_TEXT).toContain("结论 / 依据 / 缺口");
    // L2 收尾轮工具被收缩到只允许一次 write_artifact
    const l2Body = JSON.parse(
      String((fetchMock.mock.calls[2]?.[1] as RequestInit)?.body ?? "{}"),
    ) as { tools?: { function: { name: string } }[] };
    expect(l2Body.tools?.map((t) => t.function.name)).toEqual([
      "write_artifact",
    ]);
  });

  it("模型自述不确定 → 升级 D1→D2 并写入迁移链", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse([
        '{"choices":[{"delta":{"content":"信息不足，我无法确定当前版本"},"finish_reason":"stop"}]}',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "这个版本什么时候发布",
      signal: new AbortController().signal,
      policy,
      toolContext: {
        pageId: 1,
        sessionId: "p3-upgrade",
        mode: "auto",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(res.depth).toBe("D2");
    expect(res.transitions).toEqual([
      {
        atTurn: 1,
        from: "D1",
        to: "D2",
        direction: "up",
        reason: "uncertain",
      },
    ]);
    expect(formatTransitions(res.transitions ?? [])).toBe(
      "D1→D2:uncertain@t1",
    );
  });

  it("回滚：无 policy 时不产生迁移链与深度", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse([
        '{"choices":[{"delta":{"content":"信息不足"},"finish_reason":"stop"}]}',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "随便聊聊",
      signal: new AbortController().signal,
      toolContext: {
        pageId: 1,
        sessionId: "p3-rollback",
        mode: "auto",
        webEnabled: true,
      },
    });
    expect(res.transitions).toEqual([]);
    expect(res.depth).toBeUndefined();
  });
});

/** 工具调用且 finish_reason=tool_calls（第二轮模拟重复落盘） */
const TEXT_TOOL_CALL_STOP =
  '{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}';

const runtimeSignals = (over: Partial<RuntimeSignals> = {}): RuntimeSignals => ({
  turn: 2,
  tokens: 0,
  emptyResult: false,
  toolErrorStreak: 0,
  toolErrorIsConfig: false,
  uncertain: false,
  contextTrimmed: false,
  followUp: false,
  noNewInfo: false,
  toolUnavailable: false,
  ...over,
});

const runtimeState = (over: Partial<Parameters<typeof decideRuntimeDepth>[0]> = {}) => ({
  depth: "D1" as const,
  upgrades: 0,
  downgrades: 0,
  lastUpgradeTurn: -99,
  ...over,
});

describe("P3 运行时升级/降级 decideRuntimeDepth", () => {
  it("五类加深信号：空结果/工具失败/不确定/上下文被裁/追问", () => {
    expect(decideRuntimeDepth(runtimeState(), runtimeSignals({ emptyResult: true }))).toMatchObject({
      kind: "upgrade",
      to: "D2",
      reason: "emptyResult",
    });
    expect(
      decideRuntimeDepth(runtimeState(), runtimeSignals({ toolErrorStreak: 2 })),
    ).toMatchObject({ kind: "upgrade", reason: "toolError" });
    expect(
      decideRuntimeDepth(runtimeState(), runtimeSignals({ uncertain: true })),
    ).toMatchObject({ kind: "upgrade", reason: "uncertain" });
    expect(
      decideRuntimeDepth(runtimeState(), runtimeSignals({ contextTrimmed: true })),
    ).toMatchObject({ kind: "upgrade", reason: "contextTrimmed" });
    expect(
      decideRuntimeDepth(runtimeState(), runtimeSignals({ followUp: true })),
    ).toMatchObject({ kind: "upgrade", reason: "followUp" });
  });

  it("配置类失败不加深（交给收敛），连续失败才加深", () => {
    expect(
      decideRuntimeDepth(
        runtimeState(),
        runtimeSignals({ toolErrorStreak: 3, toolErrorIsConfig: true }),
      ),
    ).toEqual({ kind: "hold" });
    expect(MAX_UPGRADES).toBe(2);
    expect(UPGRADE_COOLDOWN_TURNS).toBe(1);
  });

  it("冷却：升级后至少观察 1 轮", () => {
    const state = runtimeState({ depth: "D2", upgrades: 1, lastUpgradeTurn: 3 });
    expect(
      decideRuntimeDepth(state, runtimeSignals({ turn: 3, emptyResult: true })),
    ).toEqual({ kind: "hold" });
    expect(
      decideRuntimeDepth(state, runtimeSignals({ turn: 4, emptyResult: true })),
    ).toMatchObject({ kind: "upgrade", to: "D3" });
  });

  it("上限：最多升级 2 次、D3 不能继续加深", () => {
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D2", upgrades: 2 }),
        runtimeSignals({ emptyResult: true }),
      ),
    ).toEqual({ kind: "hold" });
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D3", upgrades: 1 }),
        runtimeSignals({ uncertain: true }),
      ),
    ).toEqual({ kind: "hold" });
  });

  it("收敛：工具通道不可用 → D0；无新信息 → 降一档且只降一次", () => {
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D2" }),
        runtimeSignals({ toolUnavailable: true }),
      ),
    ).toEqual({ kind: "downgrade", to: "D0", reason: "toolUnavailable" });
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D2" }),
        runtimeSignals({ noNewInfo: true }),
      ),
    ).toEqual({ kind: "downgrade", to: "D1", reason: "noNewInfo" });
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D2", downgrades: 1 }),
        runtimeSignals({ noNewInfo: true }),
      ),
    ).toEqual({ kind: "hold" });
    expect(
      decideRuntimeDepth(
        runtimeState({ depth: "D1" }),
        runtimeSignals({ noNewInfo: true }),
      ),
    ).toEqual({ kind: "hold" });
  });
});

