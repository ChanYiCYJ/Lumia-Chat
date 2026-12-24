// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  reviewCardNow,
  runGenUIAction,
  saveCardsToSubject,
} from "../genui/actionRunner";
import { createSubject } from "../study";
import { addCards, dueCards, loadCards, reviewLogs } from "../srs";

function setupSubject() {
  const subject = createSubject("数据结构", "准备考试", [
    { title: "链表", type: "concept" },
  ]);
  if (!subject) throw new Error("subject not created");
  return subject;
}

function ctx() {
  return { conversationId: 1, sessionId: "sess_1" };
}

beforeEach(() => {
  localStorage.clear();
});

describe("SaveAnkiCards 真实写入", () => {
  it("保存到原有 SRS 队列并记录来源会话", () => {
    const subject = setupSubject();
    const result = saveCardsToSubject(
      subject.name,
      "链表",
      [
        { front: "链表和数组的区别？", back: "链表插入删除 O(1)，随机访问 O(n)" },
        { front: "链表节点包含什么？", back: "值与下一个节点指针" },
      ],
      ctx(),
    );
    expect(result.ok).toBe(true);
    expect(result.added).toBe(2);
    const cards = loadCards();
    expect(cards).toHaveLength(2);
    expect(cards[0].subjectId).toBe(subject.id);
    expect(cards[0].source).toMatchObject({ type: "chat", sessionId: "sess_1" });
  });

  it("重复题干不重复写入", () => {
    const subject = setupSubject();
    const cards = [{ front: "什么是链表？", back: "链式存储的线性表" }];
    saveCardsToSubject(subject.name, "链表", cards, ctx());
    const second = saveCardsToSubject(subject.name, "链表", cards, ctx());
    expect(second.ok).toBe(false);
    expect(second.added).toBe(0);
    expect(loadCards()).toHaveLength(1);
  });

  it("知识点不存在时自动创建并归属到该科目", () => {
    const subject = setupSubject();
    const result = saveCardsToSubject(
      subject.name,
      "栈与队列",
      [{ front: "栈的特点？", back: "后进先出" }],
      ctx(),
    );
    expect(result.added).toBe(1);
    expect(result.message).toContain("栈与队列");
  });

  it("科目不存在时明确失败，不创建孤儿数据", () => {
    setupSubject();
    const result = saveCardsToSubject(
      "不存在的科目",
      "链表",
      [{ front: "问题", back: "答案" }],
      ctx(),
    );
    expect(result.ok).toBe(false);
    expect(loadCards()).toHaveLength(0);
  });
});

describe("ReviewAnkiCard 真实评分", () => {
  it("评分写入复习日志并更新下次到期时间", () => {
    const subject = setupSubject();
    addCards(subject.id, subject.nodes[0].id, [
      { front: "链表插入复杂度？", back: "O(1)" },
    ]);
    const card = dueCards()[0];
    const result = reviewCardNow(card.id, "good");
    expect(result.ok).toBe(true);
    const updated = loadCards().find((item) => item.id === card.id);
    expect(updated?.reps).toBe(1);
    expect(updated?.due).toBeGreaterThan(Date.now());
    expect(reviewLogs(card.id)).toHaveLength(1);
  });

  it("缺少 cardId 时取第一张到期卡", () => {
    const subject = setupSubject();
    addCards(subject.id, subject.nodes[0].id, [
      { front: "栈的特点？", back: "后进先出" },
    ]);
    expect(reviewCardNow(undefined, "easy").ok).toBe(true);
    expect(reviewLogs()).toHaveLength(1);
  });

  it("非法评分被拒绝", () => {
    expect(reviewCardNow(undefined, "perfect").ok).toBe(false);
  });
});

describe("runGenUIAction", () => {
  it("表单提交转成回传消息（带表单数据）", async () => {
    const result = await runGenUIAction(
      {
        type: "continue_conversation",
        humanFriendlyMessage: "按这个方案来",
        formState: { plan: { days: 4 } },
      },
      ctx(),
    );
    expect(result.kind).toBe("message");
    expect(result.relay).toContain("按这个方案来");
    expect(result.relay).toContain("days");
  });

  it("open_url 只打开 http(s)", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const bad = await runGenUIAction(
      { type: "open_url", params: { url: "javascript:alert(1)" } },
      ctx(),
    );
    expect(bad.ok).toBe(false);
    expect(open).not.toHaveBeenCalled();

    const good = await runGenUIAction(
      { type: "open_url", params: { url: "https://example.com/doc" } },
      ctx(),
    );
    expect(good.ok).toBe(true);
    expect(open).toHaveBeenCalledWith(
      "https://example.com/doc",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("SaveAnkiCards / ReviewAnkiCard 动作走真实业务", async () => {
    const subject = setupSubject();
    const saved = await runGenUIAction(
      {
        type: "SaveAnkiCards",
        params: {
          subject: subject.name,
          node: "链表",
          cards: [{ front: "头结点的作用？", back: "统一插入删除操作" }],
        },
      },
      ctx(),
    );
    expect(saved.ok).toBe(true);
    expect(loadCards()).toHaveLength(1);
    // 保存成功后返回统一学习卡引用，聊天里可直接接续复习
    expect(saved.card).toMatchObject({
      kind: "review",
      subjectId: subject.id,
    });

    const graded = await runGenUIAction(
      {
        type: "ReviewAnkiCard",
        params: { cardId: loadCards()[0].id, grade: "hard" },
      },
      ctx(),
    );
    expect(graded.ok).toBe(true);
    expect(reviewLogs()).toHaveLength(1);
  });

  it("OpenLearningMaterial 触发学习库导航", async () => {
    const openStudy = vi.fn();
    const result = await runGenUIAction(
      { type: "OpenLearningMaterial", params: { subject: "数据结构" } },
      { ...ctx(), openStudy },
    );
    expect(result.ok).toBe(true);
    expect(openStudy).toHaveBeenCalledWith("数据结构", undefined);
  });

  it("未知动作返回 ignored，不抛错", async () => {
    const result = await runGenUIAction({ type: "Hack" }, ctx());
    expect(result.ok).toBe(false);
    expect(result.kind).toBe("ignored");
  });

  it("未知动作只要带按钮文案就回传对话，避免点击无反应", async () => {
    const result = await runGenUIAction(
      {
        type: "SubmitAnswer",
        humanFriendlyMessage: "我的答案是 O(1)",
        formState: { quiz: { q1: "O(1)" } },
      },
      ctx(),
    );
    expect(result.kind).toBe("message");
    expect(result.relay).toContain("O(1)");
  });

  it("内建动作名的大小写/别名都能继续对话", async () => {
    for (const type of ["ToAssistant", "submit", "send"]) {
      const result = await runGenUIAction(
        { type, humanFriendlyMessage: "继续" },
        ctx(),
      );
      expect(result.kind).toBe("message");
      expect(result.relay).toContain("继续");
    }
  });
});
