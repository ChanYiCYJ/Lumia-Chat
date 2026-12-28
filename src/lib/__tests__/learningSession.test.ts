import { beforeEach, describe, expect, it } from "vitest";
import { addCards, cardsForNode, loadCards } from "../srs";
import type { StudyCard } from "../srs";
import {
  currentLearningCard,
  endLearning,
  formatLearningSummary,
  getLearningState,
  learningBrief,
  learningSummary,
  rateCurrent,
  revealAnswer,
  setLearningConversation,
  skipCurrent,
  startLearning,
} from "../learning/session";
import {
  COMPLETE_FEEDBACK,
  RATING_FEEDBACK,
  REVEAL_FEEDBACK,
} from "../learning/feedback";

function seed(): StudyCard[] {
  addCards("s1", "n1", [
    { front: "appeal", back: "吸引；呼吁" },
    { front: "apply", back: "申请；应用" },
    { front: "attain", back: "获得" },
  ]);
  return cardsForNode("n1");
}

beforeEach(() => {
  endLearning();
  localStorage.clear();
});

describe("学习会话", () => {
  it("开始 → 显示答案 → 评分推进，且评分落到 SRS", () => {
    const cards = seed();
    expect(startLearning({ cards, title: "核心词汇 · 第一组" })).toBe(true);
    const s0 = getLearningState();
    expect(s0.status).toBe("active");
    expect(s0.index).toBe(0);
    expect(currentLearningCard()?.front).toBe("appeal");

    // 未显示答案时不能评分
    const early = rateCurrent("good");
    expect(early.ok).toBe(false);

    expect(revealAnswer()).toBe(true);
    const r = rateCurrent("good");
    expect(r.ok).toBe(true);
    expect(r.completed).toBe(false);
    expect(getLearningState().index).toBe(1);
    expect(getLearningState().ratings).toBe(1);
    expect(getLearningState().feedback).toBe(RATING_FEEDBACK.good.text);

    // 评分已持久化到 SRS
    const card = loadCards().find((c) => c.front === "appeal");
    expect(card!.reps).toBe(1);
    expect(card!.due).toBeGreaterThan(Date.now());
  });

  it("评分前必须显示答案；完成后不能继续评分", () => {
    const cards = seed();
    startLearning({ cards, title: "t" });
    expect(rateCurrent("again").error).toMatch(/显示答案/);

    revealAnswer();
    rateCurrent("easy");
    revealAnswer();
    rateCurrent("again");
    revealAnswer();
    rateCurrent("hard");
    expect(getLearningState().status).toBe("completed");
    expect(rateCurrent("good").ok).toBe(false);
  });

  it("跳过不评分，但会话继续", () => {
    const cards = seed();
    startLearning({ cards, title: "t" });
    const before = loadCards();
    const r = skipCurrent();
    expect(r.ok).toBe(true);
    expect(getLearningState().index).toBe(1);
    expect(loadCards()).toEqual(before);
  });

  it("空卡片不会创建空会话", () => {
    expect(startLearning({ cards: [] })).toBe(false);
    expect(getLearningState().status).toBe("idle");
  });

  it("结束后清空会话，但复习记录保留", () => {
    const cards = seed();
    startLearning({ cards, title: "t" });
    revealAnswer();
    rateCurrent("good");
    endLearning();
    expect(getLearningState().status).toBe("idle");
    expect(loadCards().find((c) => c.front === "appeal")!.reps).toBe(1);
  });

  it("learningBrief 只包含当前卡片与进度", () => {
    const cards = seed();
    startLearning({ cards, title: "核心词汇" });
    const brief = learningBrief();
    expect(brief).toContain("核心词汇");
    expect(brief).toContain("appeal");
    expect(brief).toContain("1/3");
  });
});

describe("背诵会话按 conversationId 隔离", () => {
  const A = "conv-A";
  const B = "conv-B";
  const C = "conv-C";

  beforeEach(() => {
    endLearning(A);
    endLearning(B);
    endLearning(C);
  });

  it("A 的背诵不会出现在 B，切回 A 恢复原进度", () => {
    const cards = seed();
    setLearningConversation(A);
    startLearning({ cards, title: "A 的单词", conversationId: A });
    revealAnswer(A);
    rateCurrent("good", A);
    expect(getLearningState(A).index).toBe(1);

    // 切到普通会话 B：没有任何卡片状态
    setLearningConversation(B);
    expect(getLearningState(B).status).toBe("idle");
    expect(currentLearningCard(B)).toBeUndefined();

    // B 自己的背诵与 A 完全独立
    startLearning({ cards, title: "B 的单词", conversationId: B });
    expect(getLearningState(B).index).toBe(0);
    expect(getLearningState(B).title).toBe("B 的单词");
    expect(getLearningState(A).title).toBe("A 的单词");
    expect(getLearningState(A).index).toBe(1);

    // 切回 A：原进度、原标题、原索引都还在
    setLearningConversation(A);
    expect(getLearningState().title).toBe("A 的单词");
    expect(getLearningState().index).toBe(1);
  });

  it("结束 A 只清理 A，不影响 B / C", () => {
    const cards = seed();
    startLearning({ cards, title: "A", conversationId: A });
    startLearning({ cards, title: "B", conversationId: B });

    endLearning(A);
    expect(getLearningState(A).status).toBe("idle");
    expect(getLearningState(B).status).toBe("active");
    expect(getLearningState(C).status).toBe("idle");
    // 新建会话默认是普通聊天
    setLearningConversation(C);
    expect(getLearningState().status).toBe("idle");
  });

  it("按会话持久化：只保存实际存在的学习会话", () => {
    const cards = seed();
    startLearning({ cards, title: "A", conversationId: A });
    const raw = JSON.parse(
      localStorage.getItem("kimo_learning_sessions_v2") || "{}",
    );
    expect(raw[A]?.title).toBe("A");
    expect(raw[B]).toBeUndefined();
    expect(raw[C]).toBeUndefined();
  });

  it("揭晓/评分只能作用于指定会话", () => {
    const cards = seed();
    startLearning({ cards, title: "A", conversationId: A });
    startLearning({ cards, title: "B", conversationId: B });

    expect(revealAnswer(A)).toBe(true);
    expect(getLearningState(A).revealed).toBe(true);
    expect(getLearningState(B).revealed).toBe(false);

    expect(rateCurrent("good", A).ok).toBe(true);
    expect(getLearningState(A).index).toBe(1);
    expect(getLearningState(B).index).toBe(0);
  });
});

describe("评分 → 角色反馈映射", () => {  it("四档各有独立情绪与台词", () => {
    expect(RATING_FEEDBACK.again.emotion).toBe("shy");
    expect(RATING_FEEDBACK.hard.emotion).toBe("thinking");
    expect(RATING_FEEDBACK.good.emotion).toBe("happy");
    expect(RATING_FEEDBACK.easy.emotion).toBe("wink");
    const texts = Object.values(RATING_FEEDBACK).map((r) => r.text);
    expect(new Set(texts).size).toBe(4);
  });

  it("显示答案与完成使用温和的既有情绪", () => {
    expect(REVEAL_FEEDBACK.emotion).toBe("thinking");
    expect(COMPLETE_FEEDBACK.emotion).toBe("happy");
  });
});

describe("背诵成果快照", () => {
  it("按档累计评分，并生成可读的一句话摘要", () => {
    const cards = seed();
    startLearning({ cards, title: "核心词汇 · 成果" });
    revealAnswer();
    rateCurrent("good");
    revealAnswer();
    rateCurrent("again");

    const sum = learningSummary();
    expect(sum).not.toBeNull();
    expect(sum!.title).toBe("核心词汇 · 成果");
    expect(sum!.total).toBe(3);
    expect(sum!.rated).toBe(2);
    expect(sum!.counts).toEqual({ again: 1, hard: 0, good: 1, easy: 0 });

    const line = formatLearningSummary(sum!);
    expect(line).toContain("核心词汇 · 成果");
    expect(line).toContain("已评 2 张");
    expect(line).toContain("忘记 1");

    // 结束会话后评分仍保留在 SRS，但快照不再可用
    endLearning();
    expect(learningSummary()).toBeNull();
  });

  it("没有会话时不产生成果记录", () => {
    expect(learningSummary()).toBeNull();
  });
});
