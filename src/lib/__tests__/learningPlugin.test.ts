// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import learningPlugin from "../agent/plugins/learningPlugin";
import { createAgentTools } from "../agent/piTools";
import type { ToolContext } from "../agent/plugins/types";
import { createSubject, updateNode, loadSubjects } from "../study";
import { addCards, loadCards, reviewLogs } from "../srs";

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    pageId: 1,
    sessionId: "sess_1",
    permission: "write",
    generate: vi.fn(async () => "1. 链表插入的时间复杂度是？\n答案：O(1)\n解析：改指针即可。"),
    ...overrides,
  };
}

function tool(name: string, context: ToolContext = ctx()) {
  const found = learningPlugin.tools(context).find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function setup() {
  const subject = createSubject("数据结构", "准备考试", [
    { title: "链表", type: "concept" },
  ]);
  if (!subject) throw new Error("subject not created");
  updateNode(subject.id, subject.nodes[0].id, {
    content: "链表由节点组成，插入删除 O(1)，随机访问 O(n)。",
  });
  return subject;
}

/** 工具结果里的文本内容（image 块忽略） */
function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content
    .map((part) => (part.type === "text" ? part.text || "" : ""))
    .join("");
}

beforeEach(() => {
  localStorage.clear();
});

describe("学习工具注册", () => {
  it("暴露统一的 10 个学习 / 复习工具", () => {
    const names = learningPlugin.tools(ctx()).map((item) => item.name);
    expect(names.sort()).toEqual(
      [
        "search_learning_material",
        "read_learning_material",
        "generate_quiz",
        "get_learning_progress",
        "update_learning_progress",
        "create_anki_cards",
        "save_anki_cards",
        "search_anki_cards",
        "review_anki_card",
        "get_anki_statistics",
      ].sort(),
    );
  });

  it("只读权限下拦截写工具，读工具不受影响", () => {
    const readCtx = ctx({ permission: "read" });
    expect(learningPlugin.guard?.(readCtx, "save_anki_cards")).toContain(
      "只读权限",
    );
    expect(
      learningPlugin.guard?.(readCtx, "update_learning_progress"),
    ).toContain("只读权限");
    expect(learningPlugin.guard?.(readCtx, "search_learning_material")).toBe(
      undefined,
    );
    expect(learningPlugin.guard?.(ctx(), "save_anki_cards")).toBeUndefined();
  });

  it("插件被自动发现并进入 Agent 工具集", () => {
    const names = createAgentTools({ pageId: 1, sessionId: "sess_1" }).map(
      (item) => item.name,
    );
    expect(names).toContain("save_anki_cards");
    expect(names).toContain("search_learning_material");
  });
});

describe("资料检索与阅读", () => {
  it("检索命中学习库知识点并返回 id", async () => {
    const subject = setup();
    const result = await tool("search_learning_material").execute("c1", {
      query: "链表",
    });
    expect(textOf(result)).toContain("数据结构 · 链表");
    expect(textOf(result)).toContain(subject.nodes[0].id);
    expect(result.details.count).toBe(1);
  });

  it("没有命中时给出可执行的下一步", async () => {
    setup();
    const result = await tool("search_learning_material").execute("c2", {
      query: "量子力学",
    });
    expect(textOf(result)).toContain("没有检索到");
  });

  it("读取知识点正文", async () => {
    setup();
    const result = await tool("read_learning_material").execute("c3", {
      subject: "数据结构",
      node: "链表",
    });
    expect(textOf(result)).toContain("随机访问 O(n)");
    expect(result.details.source).toBe("study");
  });

  it("正文为空时明确说明，而不是编造内容", async () => {
    const subject = setup();
    updateNode(subject.id, subject.nodes[0].id, { content: "" });
    const result = await tool("read_learning_material").execute("c4", {
      subject: "数据结构",
      node: "链表",
    });
    expect(textOf(result)).toContain("还没有正文");
    expect(result.details.empty).toBe(true);
  });
});

describe("练习与进度", () => {
  it("生成练习写入知识点练习区并返回练习卡", async () => {
    const subject = setup();
    const result = await tool("generate_quiz").execute("c5", {
      subject: "数据结构",
      node: "链表",
      count: 3,
    });
    const node = loadSubjects()[0].nodes[0];
    expect(node.content).toContain("## 练习");
    expect(result.details.card).toMatchObject({
      kind: "practice",
      subjectId: subject.id,
    });
  });

  it("进度查询与状态更新使用真实学习库", async () => {
    setup();
    const before = await tool("get_learning_progress").execute("c6", {
      subject: "数据结构",
    });
    expect(textOf(before)).toContain("0/1");

    await tool("update_learning_progress").execute("c7", {
      subject: "数据结构",
      node: "链表",
      status: "done",
    });
    expect(loadSubjects()[0].nodes[0].status).toBe("done");
    const after = await tool("get_learning_progress").execute("c8", {
      subject: "数据结构",
    });
    expect(textOf(after)).toContain("1/1");
  });
});

describe("Anki 卡片与复习", () => {
  it("生成草稿不写库，保存后才进入队列", async () => {
    setup();
    const draft = await tool("create_anki_cards").execute("c9", {
      subject: "数据结构",
      node: "链表",
      cards: [{ front: "链表插入复杂度？", back: "O(1)" }],
    });
    expect(draft.details.card).toMatchObject({ kind: "draft" });
    expect(loadCards()).toHaveLength(0);

    const saved = await tool("save_anki_cards").execute("c10", {
      subject: "数据结构",
      node: "链表",
      cards: [{ front: "链表插入复杂度？", back: "O(1)" }],
    });
    expect(saved.details.added).toBe(1);
    expect(loadCards()).toHaveLength(1);
  });

  it("搜索卡片返回真实 id 与答案", async () => {
    const subject = setup();
    addCards(subject.id, subject.nodes[0].id, [
      { front: "栈的特点？", back: "后进先出" },
    ]);
    const result = await tool("search_anki_cards").execute("c11", {
      query: "栈",
    });
    expect(textOf(result)).toContain("后进先出");
    expect(textOf(result)).toContain(loadCards()[0].id);
  });

  it("评分写入复习日志并返回下次间隔", async () => {
    const subject = setup();
    addCards(subject.id, subject.nodes[0].id, [
      { front: "队列的特点？", back: "先进先出" },
    ]);
    const result = await tool("review_anki_card").execute("c12", {
      grade: "good",
    });
    expect(textOf(result)).toContain("下次复习");
    expect(reviewLogs()).toHaveLength(1);
  });

  it("统计返回真实数量与留存率", async () => {
    const subject = setup();
    addCards(subject.id, subject.nodes[0].id, [
      { front: "图是什么？", back: "顶点与边的集合" },
    ]);
    await tool("review_anki_card").execute("c13", { grade: "easy" });
    const result = await tool("get_anki_statistics").execute("c14", {
      subject: "数据结构",
    });
    expect(textOf(result)).toContain("共 1 张");
    expect(textOf(result)).toContain("留存率 100%");
  });
});
