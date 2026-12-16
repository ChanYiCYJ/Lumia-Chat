/**
 * P2：ExecutionPolicy 与预算解析（对应设计文档 §3、§6）
 * 覆盖：与旧三档数值等价、回滚路径、深度判定记录、升级/降级、开关默认值。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEPTH_BUDGET,
  LEGACY_BUDGET,
  ORCHESTRATOR_V2_KEY,
  decideTurnPolicy,
  isOrchestratorV2Enabled,
  withDepth,
} from "../agent/orchestrator";
import { resolveRunLimits } from "../agent/piRunner";
import { runAgentTurn } from "../agent/piRunner";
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

describe("P2 ExecutionPolicy：与旧三档等价", () => {
  it.each(["fast", "auto", "deep"] as const)(
    "%s：policy 预算等于旧 BUDGET，且默认不限制单轮",
    (mode) => {
      const policy = decideTurnPolicy({ mode, webEnabled: mode !== "fast" });
      expect(policy.budget).toEqual({
        turns: LEGACY_BUDGET[mode].turns,
        toolCalls: LEGACY_BUDGET[mode].toolCalls,
        callsPerTurn: 0,
      });
      expect(policy.context.maxRequestChars).toBe(60_000);
      expect(policy.finalize).toEqual({ turnsBefore: 2, callsBefore: 4 });
      expect(policy.source).toBe("legacy-equivalent");

      const limits = resolveRunLimits({ mode, policy });
      expect(limits).toEqual({
        turnLimit: LEGACY_BUDGET[mode].turns,
        callLimit: LEGACY_BUDGET[mode].toolCalls,
        callsPerTurn: 0,
        maxRequestChars: 60_000,
        finalizeTurnsBefore: 2,
        finalizeCallsBefore: 4,
      });
    },
  );

  it("回滚路径：不传 policy 时完全走旧 BUDGET", () => {
    expect(resolveRunLimits({ mode: "fast" })).toMatchObject({
      turnLimit: 5,
      callLimit: 8,
      callsPerTurn: 0,
      maxRequestChars: 60_000,
    });
    expect(resolveRunLimits({ mode: "deep" })).toMatchObject({
      turnLimit: 16,
      callLimit: 36,
    });
  });

  it("显式 maxTurns / contextMaxChars 优先于 policy", () => {
    const policy = decideTurnPolicy({ mode: "auto" });
    expect(
      resolveRunLimits({ mode: "auto", policy, maxTurns: 2 }).turnLimit,
    ).toBe(2);
    expect(
      resolveRunLimits({ mode: "auto", policy, contextMaxChars: 12_000 })
        .maxRequestChars,
    ).toBe(12_000);
  });
});

describe("P2 ExecutionPolicy：工具与联网策略", () => {
  it("fast：不下发联网工具、禁用自建插件", () => {
    const p = decideTurnPolicy({ mode: "fast", webEnabled: false });
    expect(p.tools.webEnabled).toBe(false);
    expect(p.web.needed).toBe(false);
    expect(p.web.reason).toBe("noNeed");
    expect(p.tools.forge).toBe(false);
    expect(p.tools.write).toBe(true);
  });

  it("auto / deep：允许联网，deep 走加量来源", () => {
    const auto = decideTurnPolicy({ mode: "auto", webEnabled: true });
    const deep = decideTurnPolicy({ mode: "deep", webEnabled: true });
    expect(auto.tools.webEnabled).toBe(true);
    expect(auto.web.depth).toBe("shallow");
    expect(deep.tools.webEnabled).toBe(true);
    expect(deep.web.depth).toBe("deep");
    expect(deep.tools.forge).toBe(true);
  });

  it("只读权限下 tools.write=false", () => {
    const p = decideTurnPolicy({ mode: "auto", permission: "read" });
    expect(p.tools.write).toBe(false);
  });

  it("联网理由可解释：时效词 → infoNeed", () => {
    const p = decideTurnPolicy({ mode: "auto", text: "查一下最新的版本号" });
    expect(p.web.reason).toBe("infoNeed");
  });

  it("深度只记录、不影响 P2 预算", () => {
    const p = decideTurnPolicy({ mode: "auto", text: "帮我写一篇 2026 年手机盘点" });
    expect(p.depth).toBe("D3");
    expect(p.budget.turns).toBe(10);
    expect(p.depthBudget).toEqual(DEPTH_BUDGET.D3);
  });
});

describe("P2 升级/降级（纯函数，P3 才接线）", () => {
  it("升级：深度抬高，目标预算随之变化，但生效预算不变", () => {
    const p = decideTurnPolicy({ mode: "auto", depth: "D1" });
    const up = withDepth(p, "D2");
    expect(up.depth).toBe("D2");
    expect(up.depthBudget.turns).toBe(DEPTH_BUDGET.D2.turns);
    expect(up.budget).toEqual(p.budget);
  });

  it("降级：深度回落", () => {
    const p = decideTurnPolicy({ mode: "auto", depth: "D3" });
    const down = withDepth(p, "D1");
    expect(down.depth).toBe("D1");
    expect(down.depthBudget.maxRequestChars).toBe(
      DEPTH_BUDGET.D1.maxRequestChars,
    );
  });
});

describe("P2 开关 kimo_orchestrator_v2", () => {
  afterEach(() => localStorage.removeItem(ORCHESTRATOR_V2_KEY));

  it("默认开启（缺省值）", () => {
    expect(isOrchestratorV2Enabled()).toBe(true);
  });

  it("显式 0 关闭（回滚）", () => {
    localStorage.setItem(ORCHESTRATOR_V2_KEY, "0");
    expect(isOrchestratorV2Enabled()).toBe(false);
  });

  it("显式 1 开启", () => {
    localStorage.setItem(ORCHESTRATOR_V2_KEY, "1");
    expect(isOrchestratorV2Enabled()).toBe(true);
  });
});

describe("P2 预算在 runner 内生效（policy 覆盖）", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("policy.turns=1 时工具轮后不再发起第二次请求", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse([
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"write_artifact","arguments":"{\\"kind\\":\\"note\\",\\"title\\":\\"t\\",\\"content\\":\\"c\\"}"}}]}}]}',
        '{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const policy = decideTurnPolicy({ mode: "auto" });
    const res = await runAgentTurn({
      cfg,
      systemPrompt: "",
      history: [],
      userText: "写个产物",
      signal: new AbortController().signal,
      policy: { ...policy, budget: { ...policy.budget, turns: 1 } },
      toolContext: {
        pageId: 1,
        sessionId: "p2-budget",
        mode: "auto",
        webEnabled: true,
        policy: policy.tools,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.turns).toBe(1);
    expect(res.toolCalls).toBe(1);
  });
});
