/**
 * P1 Shadow：运行中复核建议（对应设计文档 §6.3–§6.4、§7）
 * 覆盖：空结果/失败升级、升级冷却与次数上限、成本收尾、收敛。
 */
import { describe, expect, it } from "vitest";
import { reviewShadow, type ReviewState } from "../agent/orchestrator";

function state(overrides: Partial<ReviewState> = {}): ReviewState {
  return {
    depth: "D1",
    turn: 2,
    turnLimit: 24,
    upgrades: 0,
    lastUpgradeTurn: -1,
    frozen: false,
    tokens: 0,
    softRunTokens: 150_000,
    hardRunTokens: 2_400_000,
    toolErrorStreak: 0,
    toolErrorIsConfig: false,
    emptyResultStreak: 0,
    uncertain: false,
    noNewInfoStreak: 0,
    noToolStreak: 0,
    hasAnswer: false,
    ...overrides,
  };
}

describe("Shadow 升级信号", () => {
  it("检索空结果 → 升级一级", () => {
    const d = reviewShadow(state({ emptyResultStreak: 1 }));
    expect(d.kind).toBe("upgrade");
    expect(d.to).toBe("D2");
    expect(d.reason).toBe("emptyResult");
  });

  it("同类工具连续失败 → 升级换手段", () => {
    const d = reviewShadow(state({ toolErrorStreak: 2 }));
    expect(d.kind).toBe("upgrade");
    expect(d.to).toBe("D2");
    expect(d.reason).toBe("toolError");
  });

  it("工具失败原因是未配置/无权限 → 不升级，直接收尾", () => {
    const d = reviewShadow(state({ toolErrorStreak: 2, toolErrorIsConfig: true }));
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L2");
    expect(d.reason).toBe("toolUnavailable");
  });

  it("模型自述不确定 → 升级", () => {
    const d = reviewShadow(state({ uncertain: true }));
    expect(d.kind).toBe("upgrade");
    expect(d.reason).toBe("uncertain");
  });

  it("已在最深档仍不确定 → 进入 L3 结构化兜底", () => {
    const d = reviewShadow(state({ depth: "D3", uncertain: true }));
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L3");
    expect(d.reason).toBe("uncertain");
  });
});

describe("Shadow 升级冷却与上限", () => {
  it("同一轮刚升级过 → 冷却期内不再升级", () => {
    const d = reviewShadow(
      state({ turn: 3, upgrades: 1, lastUpgradeTurn: 3, emptyResultStreak: 1 }),
    );
    expect(d.kind).toBe("continue");
    expect(d.reason).toBe("cooldown");
  });

  it("隔一轮后允许再次升级", () => {
    const d = reviewShadow(
      state({ turn: 4, upgrades: 1, lastUpgradeTurn: 3, emptyResultStreak: 1 }),
    );
    expect(d.kind).toBe("upgrade");
    expect(d.to).toBe("D2");
  });

  it("达到升级次数上限后不再升级", () => {
    const d = reviewShadow(
      state({ turn: 6, upgrades: 2, lastUpgradeTurn: 2, emptyResultStreak: 1 }),
    );
    expect(d.kind).toBe("continue");
    expect(d.reason).toBe("maxUpgrades");
  });

  it("成本冻结时不再升级", () => {
    const d = reviewShadow(
      state({ frozen: true, upgrades: 0, emptyResultStreak: 1 }),
    );
    expect(d.kind).toBe("continue");
    expect(d.reason).toBe("frozen");
  });
});

describe("Shadow 收尾与收敛", () => {
  it("连续无新信息 → L2 收尾", () => {
    const d = reviewShadow(state({ noNewInfoStreak: 2 }));
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L2");
    expect(d.reason).toBe("noNewInfo");
  });

  it("超过软 token 预算 → L2 收尾", () => {
    const d = reviewShadow(state({ tokens: 150_000 }));
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L2");
    expect(d.reason).toBe("budgetTokens");
  });

  it("硬上限优先于其他收尾信号", () => {
    const d = reviewShadow(
      state({ tokens: 2_400_000, noNewInfoStreak: 2 }),
    );
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L4");
    expect(d.reason).toBe("hardLimit");
  });

  it("达到轮次上限 → L4 硬停", () => {
    const d = reviewShadow(state({ turn: 24, turnLimit: 24 }));
    expect(d.kind).toBe("finalize");
    expect(d.ladder).toBe("L4");
  });

  it("连续两轮无工具且已有正文 → 收敛", () => {
    const d = reviewShadow(state({ noToolStreak: 2, hasAnswer: true }));
    expect(d.kind).toBe("converge");
    expect(d.reason).toBe("answered");
  });

  it("无任何信号 → 继续", () => {
    const d = reviewShadow(state());
    expect(d.kind).toBe("continue");
    expect(d.reason).toBe("none");
  });
});
