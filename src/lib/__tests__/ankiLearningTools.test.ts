import { beforeEach, describe, expect, it } from "vitest";
import plugin from "../agent/plugins/ankiPlugin";
import { addCards, loadCards } from "../srs";
import { endLearning, getLearningState } from "../learning/session";

const tools = new Map(
  plugin.tools({} as never).map((t) => [t.name, t]),
);

function tool(name: string) {
  const t = tools.get(name);
  if (!t) throw new Error(`missing tool ${name}`);
  return t;
}

function textOf(r: unknown): string {
  const content = (r as { content?: { text?: string }[] }).content || [];
  return content.map((c) => c.text || "").join("\n");
}

beforeEach(() => {
  endLearning();
  localStorage.clear();
});

describe("Agent × Anki 学习工具", () => {
  it("暴露开始背诵与背诵操作两个工具", () => {
    expect(tools.has("anki_start_session")).toBe(true);
    expect(tools.has("anki_review_action")).toBe(true);
    // 原有的查/加工具没有被替换
    expect(tools.has("anki_due")).toBe(true);
    expect(tools.has("anki_add_cards")).toBe(true);
  });

  it("开始会话 → 显示答案 → 评分 → 结束，会话与 SRS 同步", async () => {
    addCards("s1", "n1", [
      { front: "appeal", back: "吸引" },
      { front: "apply", back: "申请" },
    ]);
    const start = await tool("anki_start_session").execute("t1", {
      limit: 1,
    } as never);
    expect(textOf(start)).toContain("开始背诵");
    expect(getLearningState().status).toBe("active");
    expect(getLearningState().cardIds).toHaveLength(1);

    const reveal = await tool("anki_review_action").execute("t2", {
      action: "reveal",
    } as never);
    expect(textOf(reveal)).toContain("吸引");

    const rated = await tool("anki_review_action").execute("t3", {
      action: "good",
    } as never);
    expect(textOf(rated)).toContain("本轮已完成");
    expect(getLearningState().status).toBe("completed");
    expect(loadCards().find((c) => c.front === "appeal")!.reps).toBe(1);

    const end = await tool("anki_review_action").execute("t4", {
      action: "end",
    } as never);
    expect(textOf(end)).toContain("已结束");
    expect(getLearningState().status).toBe("idle");
  });

  it("没有会话时评分会失败而不是静默改数据", async () => {
    await expect(
      tool("anki_review_action").execute("t5", { action: "good" } as never),
    ).rejects.toThrow("当前没有进行中的学习会话");
    expect(loadCards()).toHaveLength(0);
  });

  it("普通聊天里只有到期查询，不会自动触发会话", async () => {
    addCards("s1", "n1", [{ front: "appeal", back: "吸引" }]);
    await tool("anki_due").execute("t6", {} as never);
    expect(getLearningState().status).toBe("idle");
  });
});
