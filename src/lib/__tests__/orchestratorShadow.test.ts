/**
 * P1 Shadow：trace 汇总与序列化（对应设计文档 §9）
 * 覆盖：初始判定 → 运行复核 → contextTrace 字段；空结果/不确定判定。
 */
import { describe, expect, it } from "vitest";
import {
  completeShadow,
  looksEmptyResult,
  looksUncertain,
  planShadow,
  toContextTrace,
} from "../agent/orchestrator";

const userText = "介绍一下 React 19 的新特性";

describe("Shadow trace", () => {
  it("无异常信号时 finalDepth 等于初始深度，建议继续", () => {
    const plan = planShadow({ text: userText, infoQuery: true });
    const trace = completeShadow(plan, {
      turns: 2,
      toolCalls: 2,
      tokens: 1_000,
      answerText: "React 19 主要更新了 …",
    });
    expect(trace.depth).toBe("D1");
    expect(trace.finalDepth).toBe("D1");
    expect(trace.review.kind).toBe("continue");
    expect(trace.turns).toBe(2);
    expect(trace.toolCalls).toBe(2);
    expect(trace.tokens).toBe(1_000);
  });

  it("空结果 → 建议升级一级并写进 finalDepth", () => {
    const plan = planShadow({ text: userText, infoQuery: true });
    const trace = completeShadow(plan, {
      turns: 2,
      toolCalls: 1,
      tokens: 1_000,
      emptyResults: 1,
      answerText: "我没查到时 …",
    });
    expect(trace.review.kind).toBe("upgrade");
    expect(trace.review.reason).toBe("emptyResult");
    expect(trace.finalDepth).toBe("D2");
  });

  it("超过软预算 → 建议 L2 收尾（budgetTokens）", () => {
    const plan = planShadow({ text: userText, infoQuery: true });
    const trace = completeShadow(plan, {
      turns: 8,
      toolCalls: 6,
      tokens: 150_000,
      answerText: "结论是 …",
    });
    expect(trace.review.kind).toBe("finalize");
    expect(trace.review.ladder).toBe("L2");
    expect(trace.review.reason).toBe("budgetTokens");
  });

  it("全文无工具且已作答 → 收敛", () => {
    const plan = planShadow({ text: "在吗" });
    const trace = completeShadow(plan, {
      turns: 2,
      toolCalls: 0,
      tokens: 200,
      answerText: "在的，有什么可以帮你？",
    });
    expect(trace.review.kind).toBe("converge");
    expect(trace.review.reason).toBe("answered");
  });

  it("contextTrace 只落标签与计数，且字段类型符合 TurnRecord", () => {
    const plan = planShadow({ text: userText, infoQuery: true });
    const trace = completeShadow(plan, {
      turns: 3,
      toolCalls: 2,
      tokens: 2_000,
      emptyResults: 1,
      answerText: "结论 …",
    });
    const flat = toContextTrace(trace);
    expect(flat.shadowDepth).toBe("D1");
    expect(flat.shadowFinalDepth).toBe("D2");
    expect(typeof flat.shadowConfidence).toBe("number");
    expect(Array.isArray(flat.shadowSignals)).toBe(true);
    expect(String(flat.shadowScores)).toContain("D1:");
    expect(flat.shadowOutput).toBe("answer");
    expect(flat.shadowReview).toBe("upgrade/emptyResult");
    expect(flat.shadowFinalize).toBeNull();
    expect(flat.shadowTurns).toBe(3);
    expect(flat.shadowToolCalls).toBe(2);
    expect(flat.shadowTokens).toBe(2_000);
    // 不落用户原文与回答正文
    expect(JSON.stringify(flat)).not.toContain(userText);
    expect(JSON.stringify(flat)).not.toContain("结论");
  });
});

describe("Shadow 观测辅助", () => {
  it("looksEmptyResult 只认明确的空集合/空串", () => {
    expect(looksEmptyResult([])).toBe(true);
    expect(looksEmptyResult({ results: [] })).toBe(true);
    expect(looksEmptyResult({ results: [{ title: "a" }] })).toBe(false);
    expect(looksEmptyResult("")).toBe(true);
    expect(looksEmptyResult("（空结果）")).toBe(true);
    expect(looksEmptyResult(null)).toBe(false);
    expect(looksEmptyResult("有内容")).toBe(false);
    expect(looksEmptyResult({ count: 0 })).toBe(true);
  });

  it("looksUncertain 命中常见「信息不足」表述", () => {
    expect(looksUncertain("我无法确认这个版本号")).toBe(true);
    expect(looksUncertain("资料里没有找到相关数据")).toBe(true);
    expect(looksUncertain("据官方文档，发布于 2026 年")).toBe(false);
  });
});
