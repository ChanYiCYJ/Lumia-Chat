import { describe, it, expect, beforeEach } from "vitest";
import { createSubject, loadSubjects } from "../study";
import { createAgentTools } from "../agent/plugins";
import { addCards, loadCards, gradeCard, dueCards } from "../srs";
import type { StudyChatCardRef } from "../studyChat";

const ctx = {
  pageId: 1,
  sessionId: "anki",
  mode: "auto" as const,
  webEnabled: true,
};

function tool(name: string) {
  const t = createAgentTools(ctx).find((x) => x.name === name);
  if (!t) throw new Error(`missing ${name}`);
  return t;
}

const text = (r: { content: unknown[] }) =>
  (r.content[0] as { text: string }).text;
const cardOf = (r: unknown) =>
  (r as { details: { card: StudyChatCardRef } }).details.card;

beforeEach(() => localStorage.clear());

describe("Anki 式复习插件", () => {
  it("只产出草稿，用户确认后才写库", async () => {
    const s = createSubject("线性代数", "", [{ title: "向量" }])!;
    const res = await tool("anki_add_cards").execute("1", {
      subject: "线性代数",
      node: "向量",
      cards: [
        { front: "什么是向量的线性组合？", back: "若干向量乘标量再相加" },
        { front: "什么是向量的线性组合？", back: "重复题" },
        { front: "向量加法满足交换律吗？", back: "满足" },
      ],
    });
    expect(text(res)).toContain("已生成 2 张卡片草稿");
    expect(text(res)).toContain("跳过 1 张重复");
    // 关键：草稿不落库，复习队列不受影响
    expect(loadCards()).toHaveLength(0);
    const card = cardOf(res);
    expect(card.kind).toBe("draft");
    expect(card.draft).toHaveLength(2);

    // 用户在卡片里确认保存
    const added = addCards(
      s.id,
      s.nodes[0].id,
      card.draft || [],
      Date.now(),
      { type: "chat", sessionId: "anki" },
    );
    expect(added).toBe(2);
    expect(loadCards()).toHaveLength(2);
    expect(loadCards()[0].source).toEqual({
      type: "chat",
      sessionId: "anki",
    });
  });

  it("重复题干不再生成草稿，直接返回现有练习卡", async () => {
    const s = createSubject("线性代数", "", [{ title: "向量" }])!;
    addCards(s.id, s.nodes[0].id, [
      { front: "向量加法满足交换律吗?", back: "满足" },
    ]);
    const res = await tool("anki_add_cards").execute("1", {
      subject: "线性代数",
      node: "向量",
      // 仅标点不同：归一化后应判为重复
      cards: [{ front: "向量加法满足交换律吗？", back: "满足" }],
    });
    expect(text(res)).toContain("已经有了");
    expect(cardOf(res).kind).toBe("practice");
    expect(loadCards()).toHaveLength(1);
  });

  it("查到期、评分后不再到期", async () => {
    const s = createSubject("线性代数", "", [{ title: "向量" }])!;
    addCards(s.id, s.nodes[0].id, [
      { front: "什么是向量的线性组合？", back: "若干向量乘标量再相加" },
      { front: "向量加法满足交换律吗？", back: "满足" },
    ]);

    const due = await tool("anki_due").execute("2", { subject: "线性代数" });
    expect(text(due)).toContain("2 张到期");
    expect(text(due)).toContain("线性组合");

    loadCards().forEach((c) => gradeCard(c.id, "good"));
    expect(dueCards(s.id)).toHaveLength(0);
    const after = await tool("anki_due").execute("3", {});
    expect(text(after)).toContain("今天没有到期卡片");
    expect(loadSubjects()[0].nodes[0].status).toBe("todo");
  });

  it("复习统计：留存率与最容易忘的卡片来自真实记录", async () => {
    const s = createSubject("线性代数", "", [{ title: "向量" }])!;
    addCards(s.id, s.nodes[0].id, [
      { front: "什么是向量", back: "带方向的量" },
      { front: "什么是矩阵", back: "数的阵列" },
    ]);
    const [a, b] = loadCards();
    gradeCard(a.id, "again");
    gradeCard(a.id, "again");
    gradeCard(b.id, "good");

    const res = await tool("anki_stats").execute("1", { subject: "线性代数" });
    const t = text(res);
    expect(t).toContain("共 2 张");
    expect(t).toContain("复习 3 次");
    expect(t).toContain("留存率 33%");
    expect(t).toContain("最容易忘");
    expect(t).toContain("什么是向量");
  });

  it("科目/知识点不存在时明确报错", async () => {
    await expect(
      tool("anki_add_cards").execute("1", {
        subject: "不存在",
        node: "x",
        cards: [{ front: "a", back: "b" }],
      }),
    ).rejects.toThrow("没有找到科目");
  });
});
