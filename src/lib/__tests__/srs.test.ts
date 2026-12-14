import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  addCards,
  cardsForNode,
  dueCards,
  gradeCard,
  intervalLabel,
  loadCards,
  mutateCards,
  normalizeCard,
  parseCards,
  parseCardsImport,
  exportCards,
  removeCard,
  removeCardsForNode,
  reviewLogs,
  schedule,
  setScheduler,
  srsStats,
  updateCard,
  CARDS_KEY,
  CARDS_REV_KEY,
} from "../srs";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  setScheduler(null);
});

const base = { interval: 0, ease: 2.3, reps: 0, lapses: 0 };

describe("SRS 调度", () => {
  it("新卡评分推进间隔", () => {
    const good = schedule(base, "good", 0);
    expect(good.interval).toBe(3);
    expect(good.reps).toBe(1);
    expect(good.due).toBe(3 * 86_400_000);
    expect(good.stability).toBeGreaterThan(0);
    expect(good.state).toBe("review");

    const again = schedule(base, "again", 0);
    expect(again.interval).toBe(0);
    // 新卡第一次“忘记”不算遗忘（还没有学会），只进入重学
    expect(again.lapses).toBe(0);
    expect(again.state).toBe("relearning");
    expect(again.due).toBe(10 * 60_000);

    const easy = schedule(base, "easy", 0);
    expect(easy.interval).toBeGreaterThan(good.interval);
    expect(easy.ease).toBeGreaterThan(base.ease);
  });

  it("成熟卡间隔增长，hard 与 again 降级", () => {
    const grown = schedule(
      { ...base, interval: 10, ease: 2.3, reps: 3 },
      "good",
      0,
    );
    expect(grown.interval).toBeGreaterThan(10);
    expect(grown.stability).toBeGreaterThan(10);

    const hard = schedule(
      { ...base, interval: 10, ease: 2.3, reps: 3 },
      "hard",
      0,
    );
    expect(hard.interval).toBeGreaterThan(10);
    expect(hard.interval).toBeLessThan(grown.interval);
    expect(hard.ease).toBeLessThan(2.3);

    const easy = schedule(
      { ...base, interval: 10, ease: 2.3, reps: 3 },
      "easy",
      0,
    );
    expect(easy.interval).toBeGreaterThan(grown.interval);

    const again = schedule(
      { ...base, interval: 10, ease: 2.3, reps: 3 },
      "again",
      0,
    );
    expect(again.interval).toBe(0);
    expect(again.lapses).toBe(1);
    expect(again.state).toBe("relearning");
    expect(again.stability).toBeLessThan(10);
    expect(again.difficulty).toBeGreaterThanOrEqual(1);
    expect(again.difficulty).toBeLessThanOrEqual(10);

    expect(
      intervalLabel(
        {
          ...base,
          id: "x",
          subjectId: "",
          nodeId: "",
          front: "",
          back: "",
          due: 0,
          createdAt: 0,
          updatedAt: 0,
        } as never,
        "good",
      ),
    ).toBe("3 天");
  });

  it("调度器可替换（保留升级到完整 FSRS 的口子）", () => {
    setScheduler((_card, _grade, now = 0) => ({
      due: now + 7 * 86_400_000,
      interval: 7,
      ease: 2,
      reps: 1,
      lapses: 0,
      updatedAt: now,
      stability: 5,
      difficulty: 5,
      state: "review",
      lastReview: now,
    }));
    expect(schedule(base, "good", 0).interval).toBe(7);
  });
});

describe("卡片存储", () => {
  it("添加去重 + 按节点/到期筛选 + 评分落库", () => {
    expect(
      addCards("s1", "n1", [{ front: "什么是向量", back: "带方向的量" }]),
    ).toBe(1);
    expect(addCards("s1", "n1", [{ front: "什么是向量", back: "重复" }])).toBe(
      0,
    );
    expect(cardsForNode("n1")).toHaveLength(1);
    expect(dueCards("s1")).toHaveLength(1);

    const card = loadCards()[0];
    gradeCard(card.id, "good");
    expect(dueCards("s1")).toHaveLength(0); // 到期日推到 3 天后
    expect(srsStats("s1")).toMatchObject({ total: 1, due: 0 });

    removeCardsForNode("n1");
    expect(loadCards()).toHaveLength(0);
  });

  it("跨知识点题干重复也会跳过", () => {
    expect(
      addCards("s1", "n1", [{ front: "什么是梯度?", back: "最陡上升方向" }]),
    ).toBe(1);
    // 标点/大小写归一化后同一题干：换到同科目另一个知识点也不再新增
    expect(
      addCards("s1", "n2", [{ front: "什么是梯度？", back: "重复" }]),
    ).toBe(0);
    // 不同科目互不影响
    expect(
      addCards("s2", "n9", [{ front: "什么是梯度？", back: "另一门课" }]),
    ).toBe(1);
  });

  it("单卡编辑保留复习进度，重复题面拒绝保存", () => {
    addCards("s1", "n1", [
      { front: "什么是向量", back: "带方向的量" },
      { front: "什么是矩阵", back: "数的方阵" },
    ]);
    const [first, second] = loadCards();
    gradeCard(first.id, "good");
    const before = loadCards().find((c) => c.id === first.id)!;

    const ok = updateCard(first.id, { front: "向量是什么", back: "带方向的量" });
    expect(ok?.front).toBe("向量是什么");
    const after = loadCards().find((c) => c.id === first.id)!;
    expect(after.due).toBe(before.due);
    expect(after.interval).toBe(before.interval);
    expect(after.reps).toBe(before.reps);

    expect(updateCard(second.id, { front: "向量是什么?" })).toBeNull();
    expect(updateCard(second.id, { front: "" })).toBeNull();

    expect(removeCard(first.id)).toBe(true);
    expect(removeCard(first.id)).toBe(false);
    expect(loadCards()).toHaveLength(1);
  });

  it("导出/导入 JSON：兼容导出文件与 question/answer 数组", () => {
    addCards("s1", "n1", [{ front: "什么是向量", back: "带方向的量" }]);
    const dumped = JSON.stringify(exportCards("s1"));
    expect(parseCardsImport(dumped)).toEqual([
      { front: "什么是向量", back: "带方向的量" },
    ]);
    expect(
      parseCardsImport('[{"question":"同义","answer":"兼容"}]'),
    ).toEqual([{ front: "同义", back: "兼容" }]);
    expect(parseCardsImport("not json")).toBeNull();
    expect(parseCardsImport('{"foo":1}')).toBeNull();
    expect(parseCardsImport('[{"front":"","back":"空"}]')).toEqual([]);
  });

  it("旧卡读取时补齐新字段，评分后落库", () => {
    const legacy = {
      id: "old1",
      subjectId: "s1",
      nodeId: "n1",
      front: "旧题",
      back: "旧答",
      due: 0,
      interval: 10,
      ease: 2.3,
      reps: 3,
      lapses: 1,
      createdAt: 0,
      updatedAt: 0,
    };
    localStorage.setItem(CARDS_KEY, JSON.stringify([legacy]));

    const [loaded] = loadCards();
    expect(loaded.deckId).toBe("s1");
    expect(loaded.state).toBe("review");
    expect(loaded.stability).toBe(10);
    expect(loaded.difficulty).toBeGreaterThan(1);

    const graded = gradeCard("old1", "good", 0);
    expect(graded?.lastReview).toBe(0);
    expect(graded?.stability).toBeGreaterThan(10);
    const [saved] = loadCards();
    expect(saved.stability).toBeGreaterThan(10);
    expect(saved.state).toBe("review");
  });

  it("normalizeCard 不丢原字段", () => {
    const card = normalizeCard({
      ...base,
      id: "c1",
      subjectId: "s",
      nodeId: "n",
      front: "f",
      back: "b",
      due: 0,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(card).toMatchObject({
      id: "c1",
      due: 0,
      createdAt: 1,
      updatedAt: 2,
      deckId: "s",
      state: "new",
    });
  });

  it("并发写：修订号变化时重读重算，不覆盖别人", () => {
    addCards("s1", "n1", [{ front: "第一张", back: "a" }]);
    let calls = 0;
    const out = mutateCards((cards) => {
      calls += 1;
      if (calls === 1) {
        // 模拟另一个标签页在这期间写入（只改修订号，不改内容）
        localStorage.setItem(
          CARDS_REV_KEY,
          String(Number(localStorage.getItem(CARDS_REV_KEY) || 0) + 1),
        );
      }
      cards.push({
        ...normalizeCard({
          ...base,
          id: "extra",
          subjectId: "s1",
          nodeId: "n1",
          front: "第二张",
          back: "b",
          due: 0,
          createdAt: 0,
          updatedAt: 0,
        }),
      });
      return cards;
    });

    expect(out).not.toBeNull();
    expect(calls).toBe(2);
    expect(loadCards()).toHaveLength(2);
  });
});

describe("复习日志", () => {
  it("每次评分追加一条日志，记录前后状态", () => {
    addCards("s1", "n1", [{ front: "什么是梯度", back: "最陡上升方向" }]);
    const card = loadCards()[0];

    gradeCard(card.id, "good", 1000);
    expect(reviewLogs(card.id)).toHaveLength(1);
    const [log] = reviewLogs(card.id);
    expect(log).toMatchObject({
      cardId: card.id,
      grade: "good",
      at: 1000,
      prevInterval: 0,
      nextInterval: 3,
    });
    expect(log.nextDue).toBe(1000 + 3 * 86_400_000);
    expect(log.stability).toBeGreaterThan(0);

    gradeCard(card.id, "again", 2000);
    expect(reviewLogs(card.id)).toHaveLength(2);
    expect(reviewLogs(card.id)[1]).toMatchObject({
      grade: "again",
      prevInterval: 3,
      nextInterval: 0,
    });
    expect(reviewLogs("missing")).toHaveLength(0);
  });

  it("卡不存在时不写日志", () => {
    expect(gradeCard("nope", "good")).toBeUndefined();
    expect(reviewLogs()).toHaveLength(0);
  });
});

describe("解析 AI 出的题", () => {
  it("识别问/答（含编号、粗体、多题）", () => {
    const text = `1. 问：**向量的线性组合是什么？**
答：若干向量乘以标量再相加。

问：矩阵乘法满足交换律吗？
答：一般不满足。`;
    const cards = parseCards(text);
    expect(cards).toHaveLength(2);
    expect(cards[0].front).toContain("线性组合");
    expect(cards[1].back).toContain("不满足");
  });

  it("没有问答题时返回空，不去猜", () => {
    expect(parseCards("这是一段课件，没有题目。")).toEqual([]);
  });
});
