import { beforeEach, describe, expect, it } from "vitest";
import {
  adaptKbEntries,
  adaptMemoryItems,
  adaptStudyCards,
  adaptStudySubjects,
  extractKnowledgeTags,
  extractWikiLinks,
  parseKnowledgeBlocks,
} from "../knowledge/adapters";
import { buildKnowledgeView, loadKnowledgeView } from "../knowledge/view";
import {
  KNOWLEDGE_CONTRACT_FLAG,
  isKnowledgeContractEnabled,
  setKnowledgeContractEnabled,
} from "../knowledge/flag";
import type { KnowledgeReviewCard } from "../knowledge/contract";

beforeEach(() => {
  localStorage.clear();
});

function storageSnapshot(): [string, string | null][] {
  const out: [string, string | null][] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key) out.push([key, localStorage.getItem(key)]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

describe("knowledge contract · Markdown 块与引用", () => {
  it("解析标题/列表/引用/代码/表格", () => {
    const blocks = parseKnowledgeBlocks(
      [
        "# 标题",
        "",
        "段落一",
        "- 项目 A",
        "1. 步骤一",
        "> 引用",
        "```ts",
        "const a = 1;",
        "```",
        "| a | b |",
      ].join("\n"),
      "kb:e1",
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "list",
      "list",
      "quote",
      "code",
      "table",
    ]);
    expect(blocks[0]).toMatchObject({ level: 1, text: "标题" });
    expect(blocks[3].ordered).toBe(true);
    expect(blocks[5]).toMatchObject({ language: "ts", text: "const a = 1;" });
    expect(blocks.every((b) => b.id.startsWith("kb:e1:b"))).toBe(true);
  });

  it("标签忽略 Markdown 标题，拉丁标签转小写", () => {
    expect(extractKnowledgeTags("# 标题\n正文 #前端 #React #CSS")).toEqual([
      "前端",
      "react",
      "css",
    ]);
  });

  it("双链保留别名并标记未解析", () => {
    expect(extractWikiLinks("见 [[部署说明|部署]] 与 [[孤立页]]")).toEqual([
      {
        kind: "wiki",
        sourceId: "kb",
        refId: "部署说明",
        label: "部署",
        resolved: false,
      },
      {
        kind: "wiki",
        sourceId: "kb",
        refId: "孤立页",
        label: "孤立页",
        resolved: false,
      },
    ]);
  });
});

describe("knowledge contract · 知识库映射", () => {
  it("映射标题/正文/父页/标签/双链/Notion 元数据", () => {
    const { entries, warnings } = adaptKbEntries([
      {
        id: "e1",
        name: "React 要点",
        content: "# React\n[[部署说明]] #前端",
        createdAt: 100,
        notionSyncedAt: 200,
        notionId: "n1",
        parentId: "p1",
        order: 2,
        titleLocked: true,
      },
    ]);
    expect(warnings).toEqual([]);
    expect(entries[0]).toMatchObject({
      id: "kb:e1",
      sourceId: "kb",
      sourceKey: "e1",
      kind: "note",
      title: "React 要点",
      collectionId: "kb:p1",
      createdAt: 100,
      updatedAt: 200,
      tags: ["前端"],
      meta: { notionId: "n1", notionSyncedAt: 200, order: 2, titleLocked: true },
    });
    expect(entries[0].references[0]).toMatchObject({
      refId: "部署说明",
      resolved: false,
    });
  });

  it("缺失字段：占位 id、标题从 H1 推导、时间按 0 并告警", () => {
    const { entries, warnings } = adaptKbEntries([{ content: "# 只有标题" }]);
    expect(entries[0]).toMatchObject({
      id: "kb:unknown#0",
      title: "只有标题",
      createdAt: 0,
      updatedAt: 0,
    });
    expect(warnings.map((w) => w.field)).toEqual([
      "id",
      "createdAt",
      "name",
    ]);
  });

  it("旧数据：只有 name/content/createdAt 也能映射", () => {
    const { entries } = adaptKbEntries([
      { id: "old", name: "", content: "无标题正文", createdAt: 42 },
    ]);
    expect(entries[0].title).toBe("未命名条目");
    expect(entries[0].createdAt).toBe(42);
  });
});

describe("knowledge contract · 学习节点映射", () => {
  it("科目→collection，节点→concept，依赖→reference", () => {
    const { entries, warnings } = adaptStudySubjects([
      {
        id: "sub1",
        name: "线性代数",
        goal: "掌握矩阵",
        createdAt: 10,
        nodes: [
          {
            id: "n1",
            title: "矩阵乘法",
            type: "concept",
            status: "doing",
            deps: ["n0"],
            content: "## 定义\n内容 #数学",
            updatedAt: 20,
          },
        ],
      },
    ]);
    expect(warnings).toEqual([]);
    expect(entries.map((e) => [e.id, e.kind, e.collectionId])).toEqual([
      ["study:sub1", "collection", undefined],
      ["study:sub1:n1", "concept", "study:sub1"],
    ]);
    expect(entries[1]).toMatchObject({
      title: "矩阵乘法",
      updatedAt: 20,
      tags: ["数学"],
      meta: { type: "concept", status: "doing" },
    });
    expect(entries[1].references[0]).toMatchObject({
      kind: "dependency",
      refId: "study:sub1:n0",
    });
  });

  it("非法 nodes/deps 与缺失标题：告警且不崩溃", () => {
    const { entries, warnings } = adaptStudySubjects([
      { id: "sub2", name: "", nodes: "bad" },
    ]);
    expect(entries[0].title).toBe("未命名科目");
    expect(warnings.map((w) => w.field)).toEqual(["createdAt", "name", "nodes"]);
  });
});

describe("knowledge contract · 复习卡映射", () => {
  it("完整 FSRS 卡片：调度、来源卡片关联、标签", () => {
    const { entries, warnings } = adaptStudyCards([
      {
        id: "c1",
        subjectId: "sub1",
        nodeId: "n1",
        front: "什么是稳定性？",
        back: "记忆稳定度 #fsrs",
        due: 1000,
        interval: 3,
        ease: 2.3,
        reps: 2,
        lapses: 1,
        createdAt: 10,
        updatedAt: 20,
        stability: 2.5,
        difficulty: 5,
        state: "review",
        lastReview: 15,
        deckId: "deck1",
      },
    ]);
    expect(warnings).toEqual([]);
    const card = entries[0] as KnowledgeReviewCard;
    expect(card).toMatchObject({
      id: "srs:c1",
      kind: "card",
      title: "什么是稳定性？",
      collectionId: "study:sub1",
      card: { front: "什么是稳定性？", back: "记忆稳定度 #fsrs" },
      schedule: {
        due: 1000,
        interval: 3,
        ease: 2.3,
        reps: 2,
        lapses: 1,
        state: "review",
        stability: 2.5,
        difficulty: 5,
        lastReview: 15,
        deckId: "deck1",
      },
      tags: ["fsrs"],
    });
    expect(card.references[0]).toMatchObject({
      kind: "card-of",
      refId: "study:sub1:n1",
    });
  });

  it("旧卡片缺 state/stability/updatedAt：补默认值并告警", () => {
    const { entries, warnings } = adaptStudyCards([
      {
        id: "c2",
        subjectId: "sub1",
        nodeId: "n1",
        front: "旧卡",
        back: "答案",
        due: 0,
        interval: 0,
        ease: 0,
        reps: 0,
        lapses: 0,
        createdAt: 10,
      },
    ]);
    expect(entries[0].updatedAt).toBe(10);
    expect((entries[0] as KnowledgeReviewCard).schedule).toMatchObject({
      ease: 2.3,
      state: "new",
      stability: undefined,
      difficulty: undefined,
    });
    expect(warnings.map((w) => w.field)).toEqual(["state"]);
  });

  it("缺失正反面与科目关联：全部告警", () => {
    const { warnings } = adaptStudyCards([{ id: "c3" }]);
    expect(warnings.map((w) => w.field).sort()).toEqual(
      ["back", "front", "state", "subjectId/nodeId"].sort(),
    );
  });
});

describe("knowledge contract · 长期记忆映射", () => {
  it("映射 scope/kind/confidence 与来源消息", () => {
    const { entries, warnings } = adaptMemoryItems([
      {
        id: "m1",
        scope: "user",
        conversationId: 7,
        subject: "city",
        text: "杭州",
        kind: "fact",
        confidence: 0.9,
        sourceMessageId: "msg1",
        createdAt: 10,
        updatedAt: 20,
        status: "active",
      },
    ]);
    expect(warnings).toEqual([]);
    expect(entries[0]).toMatchObject({
      id: "memory:m1",
      kind: "memory",
      title: "city",
      text: "杭州",
      tags: ["fact"],
      status: "active",
      meta: { scope: "user", kind: "fact", confidence: 0.9, conversationId: 7 },
    });
    expect(entries[0].references[0]).toMatchObject({
      kind: "provenance",
      refId: "msg1",
      label: "会话 7",
    });
  });

  it("superseded 保留状态；缺 text 告警", () => {
    const { entries, warnings } = adaptMemoryItems([
      { id: "m2", subject: "旧偏好", status: "superseded" },
    ]);
    expect(entries[0].status).toBe("superseded");
    expect(entries[0].title).toBe("旧偏好");
    expect(warnings.map((w) => w.field)).toContain("text");
  });
});

describe("knowledge contract · 统一视图", () => {
  it("四类来源计数、id 唯一、generatedAt 可控", () => {
    const view = buildKnowledgeView({
      kbEntries: [{ id: "e1", name: "笔记", content: "正文", createdAt: 1 }],
      studySubjects: [
        { id: "s1", name: "科目", nodes: [{ id: "n1", title: "节点" }] },
      ],
      cards: [{ id: "c1", front: "问", back: "答", subjectId: "s1", nodeId: "n1" }],
      memoryItems: [{ id: "m1", subject: "name", text: "小明", kind: "fact" }],
      now: 999,
    });
    expect(view.generatedAt).toBe(999);
    expect(view.counts).toEqual({ kb: 1, study: 2, srs: 1, memory: 1 });
    expect(new Set(view.entries.map((e) => e.id)).size).toBe(view.entries.length);
  });

  it("loadKnowledgeView 只读：不改写、不触发 KB 旧数据迁移", () => {
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([{ id: "e1", name: "笔记", content: "正文", createdAt: 1 }]),
    );
    localStorage.setItem("kimo_kb_notes", JSON.stringify([{ title: "旧笔记", content: "x" }]));
    localStorage.setItem(
      "kimo_study_v1",
      JSON.stringify([{ id: "s1", name: "科目", nodes: [] }]),
    );
    localStorage.setItem(
      "kimo_study_cards_v1",
      JSON.stringify([{ id: "c1", front: "问", back: "答" }]),
    );
    localStorage.setItem(
      "kimo_memory_items_v1",
      JSON.stringify([{ id: "m1", subject: "name", text: "小明" }]),
    );
    const before = storageSnapshot();
    const view = loadKnowledgeView(123);
    expect(storageSnapshot()).toEqual(before);
    expect(view.counts).toEqual({ kb: 1, study: 1, srs: 1, memory: 1 });
  });

  it("没有 kimo_kb_entries 时只读兼容 kimo_kb_notes，且不写回新 key", () => {
    localStorage.setItem(
      "kimo_kb_notes",
      JSON.stringify([{ title: "旧笔记", content: "旧正文", createdAt: 5 }]),
    );
    const view = loadKnowledgeView(1);
    expect(view.counts.kb).toBe(1);
    expect(view.entries[0]).toMatchObject({
      id: "kb:legacy-note-0",
      title: "旧笔记",
      createdAt: 5,
    });
    expect(localStorage.getItem("kimo_kb_entries")).toBeNull();
  });
});

describe("knowledge contract · 开关", () => {
  it("默认关闭；可开启/关闭", () => {
    expect(isKnowledgeContractEnabled()).toBe(false);
    setKnowledgeContractEnabled(true);
    expect(isKnowledgeContractEnabled()).toBe(true);
    expect(localStorage.getItem(KNOWLEDGE_CONTRACT_FLAG)).toBe("1");
    setKnowledgeContractEnabled(false);
    expect(isKnowledgeContractEnabled()).toBe(false);
  });

  it("非法值按关闭处理", () => {
    localStorage.setItem(KNOWLEDGE_CONTRACT_FLAG, "yes");
    expect(isKnowledgeContractEnabled()).toBe(false);
  });
});
