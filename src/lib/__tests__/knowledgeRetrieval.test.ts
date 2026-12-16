import { beforeEach, describe, expect, it } from "vitest";
import { buildKnowledgeIndex, tokenizeKnowledge } from "../knowledge/index";
import { retrieveKnowledge } from "../knowledge/retrieval";
import {
  getKnowledgeSnapshot,
  refreshKnowledgeStore,
  resetKnowledgeStoreForTests,
  subscribeKnowledge,
} from "../knowledge/store";
import { resetKnowledgeIndexForTests } from "../knowledge/index";
import { setKnowledgeContractEnabled } from "../knowledge/flag";
import type { KnowledgeEntry } from "../knowledge/contract";

function entry(over: Partial<KnowledgeEntry> & { id: string; title: string }): KnowledgeEntry {
  return {
    sourceId: "kb",
    sourceKey: over.id,
    kind: "note",
    blocks: [],
    text: "",
    tags: [],
    references: [],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function seedKnowledge() {
  localStorage.setItem(
    "kimo_kb_entries",
    JSON.stringify([
      { id: "k1", name: "React 部署要点", content: "部署 React 应用 #前端", createdAt: 1 },
    ]),
  );
  localStorage.setItem(
    "kimo_study_v1",
    JSON.stringify([
      {
        id: "sub1",
        name: "前端",
        nodes: [
          { id: "n1", title: "React 性能", content: "性能优化 #React", updatedAt: 2 },
        ],
      },
    ]),
  );
  localStorage.setItem(
    "kimo_study_cards_v1",
    JSON.stringify([
      {
        id: "c1",
        subjectId: "sub1",
        nodeId: "n1",
        front: "React 是什么",
        back: "一个 UI 库",
        due: 1,
        interval: 0,
        ease: 2.3,
        reps: 0,
        lapses: 0,
        createdAt: 3,
        state: "new",
      },
    ]),
  );
  localStorage.setItem(
    "kimo_memory_items_v1",
    JSON.stringify([
      {
        id: "m1",
        subject: "like",
        text: "喜欢 React",
        kind: "preference",
        sourceMessageId: "msg1",
        createdAt: 4,
        updatedAt: 4,
        status: "active",
      },
    ]),
  );
}

function storageSnapshot(): string {
  const pairs: [string, string | null][] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key) pairs.push([key, localStorage.getItem(key)]);
  }
  return JSON.stringify(pairs.sort((a, b) => a[0].localeCompare(b[0])));
}

beforeEach(() => {
  localStorage.clear();
  resetKnowledgeStoreForTests();
  resetKnowledgeIndexForTests();
  setKnowledgeContractEnabled(false);
});

describe("knowledge index · 分词与排序", () => {
  it("CJK 取 bigram，拉丁词小写并去重", () => {
    expect(tokenizeKnowledge("React 机器学习")).toEqual(
      expect.arrayContaining(["react", "机器", "器学", "学习"]),
    );
    expect(tokenizeKnowledge("   ")).toEqual([]);
  });

  it("标题命中排在正文命中之前", () => {
    const index = buildKnowledgeIndex([
      entry({ id: "kb:a", title: "React 入门", text: "无关内容" }),
      entry({
        id: "kb:b",
        title: "笔记",
        text: "React 与其他很多词 " + "补充内容".repeat(30),
      }),
    ]);
    const hits = index.search("React");
    expect(hits.map((h) => h.id)).toEqual(["kb:a", "kb:b"]);
    expect(hits[0].why).toContain("title");
  });

  it("标签权重高于正文，双链/正文均参与", () => {
    const index = buildKnowledgeIndex([
      entry({ id: "kb:tag", title: "条目 A", text: "正文", tags: ["react"] }),
      entry({ id: "kb:body", title: "条目 B", text: "正文 react 结尾" }),
    ]);
    const hits = index.search("react");
    expect(hits[0].id).toBe("kb:tag");
    expect(hits[0].why).toContain("tag");
  });

  it("同分时按 updatedAt 倒序，再按 id 稳定排序", () => {
    const index = buildKnowledgeIndex([
      entry({ id: "kb:old", title: "React", updatedAt: 1 }),
      entry({ id: "kb:new", title: "React", updatedAt: 2 }),
    ]);
    expect(index.search("react").map((h) => h.id)).toEqual(["kb:new", "kb:old"]);
  });

  it("空查询返回空结果，片段包含查询词", () => {
    const index = buildKnowledgeIndex([
      entry({ id: "kb:a", title: "React", text: "前置内容 React 后置内容" }),
    ]);
    expect(index.search("  ")).toEqual([]);
    expect(index.search("react")[0].snippet).toContain("React");
  });
});

describe("knowledge index · 过滤", () => {
  const entries = [
    entry({ id: "kb:a", title: "React 笔记", sourceId: "kb", tags: ["前端"] }),
    entry({
      id: "study:sub1:n1",
      title: "React 知识点",
      sourceId: "study",
      kind: "concept",
      collectionId: "study:sub1",
      tags: ["前端", "性能"],
    }),
    entry({
      id: "srs:c1",
      title: "React 卡片",
      sourceId: "srs",
      kind: "card",
      tags: ["前端"],
    }),
    entry({ id: "memory:m1", title: "React 偏好", sourceId: "memory", kind: "memory" }),
  ];
  const index = buildKnowledgeIndex(entries);

  it("按 sourceId 过滤", () => {
    expect(index.search("react", { sourceIds: ["srs"] }).map((h) => h.id)).toEqual([
      "srs:c1",
    ]);
    expect(
      index.search("react", { sourceIds: ["study", "memory"] }).map((h) => h.id).sort(),
    ).toEqual(["memory:m1", "study:sub1:n1"]);
  });

  it("按 kind / tag / collection 过滤", () => {
    expect(index.search("react", { kinds: ["card"] }).map((h) => h.id)).toEqual([
      "srs:c1",
    ]);
    expect(
      index.search("react", { tags: ["前端", "性能"] }).map((h) => h.id),
    ).toEqual(["study:sub1:n1"]);
    expect(
      index.search("react", { collectionId: "study:sub1" }).map((h) => h.id),
    ).toEqual(["study:sub1:n1"]);
  });
});

describe("knowledge store", () => {
  it("快照引用稳定，refresh 递增 rev 并通知订阅者", () => {
    seedKnowledge();
    const s1 = getKnowledgeSnapshot();
    expect(getKnowledgeSnapshot()).toBe(s1);
    let calls = 0;
    const off = subscribeKnowledge(() => {
      calls += 1;
    });
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([{ id: "k2", name: "新条目", content: "x", createdAt: 5 }]),
    );
    const s2 = refreshKnowledgeStore();
    expect(s2.rev).toBeGreaterThan(s1.rev);
    expect(s2.view.counts.kb).toBe(1);
    expect(calls).toBe(1);
    off();
    refreshKnowledgeStore();
    expect(calls).toBe(1);
  });
});

describe("retrieveKnowledge", () => {
  it("开关默认关闭：返回 enabled=false 且不读数据", () => {
    seedKnowledge();
    const bundle = retrieveKnowledge({ query: "React" });
    expect(bundle.enabled).toBe(false);
    expect(bundle.reason).toBe("off");
    expect(bundle.items).toEqual([]);
  });

  it("开启后跨来源召回，并按 sourceId 过滤", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const all = retrieveKnowledge({ query: "React", mode: "deep" });
    expect(all.enabled).toBe(true);
    expect(all.items.map((h) => h.sourceId).sort()).toEqual([
      "kb",
      "memory",
      "srs",
      "study",
    ]);
    expect(all.citations).toHaveLength(all.items.length);

    const onlyCards = retrieveKnowledge({
      query: "React",
      sourceIds: ["srs"],
      mode: "deep",
    });
    expect(onlyCards.items.map((h) => h.id)).toEqual(["srs:c1"]);

    const none = retrieveKnowledge({ query: "React", sourceIds: ["kb"], kinds: ["card"] });
    expect(none.items).toEqual([]);
    expect(none.reason).toBe("none");
  });

  it("显式 id 置顶；fast 模式限制 topK 与预算", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({
      query: "React",
      mode: "fast",
      explicitIds: ["memory:m1"],
    });
    expect(bundle.items[0].id).toBe("memory:m1");
    expect(bundle.items[0].why).toContain("explicit");
    expect(bundle.items.length).toBeLessThanOrEqual(2);
    expect(bundle.chars).toBeLessThanOrEqual(1200);
  });

  it("开关回滚：关闭后立即回到 disabled，且检索不改动存储", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const before = storageSnapshot();
    expect(retrieveKnowledge({ query: "React" }).items.length).toBeGreaterThan(0);
    expect(storageSnapshot()).toBe(before);
    setKnowledgeContractEnabled(false);
    const afterDisable = storageSnapshot();
    const off = retrieveKnowledge({ query: "React" });
    expect(off.enabled).toBe(false);
    expect(off.items).toEqual([]);
    expect(storageSnapshot()).toBe(afterDisable);
  });

  it("空数据时返回 none 而不是报错", () => {
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({ query: "不存在" });
    expect(bundle.enabled).toBe(true);
    expect(bundle.reason).toBe("none");
    expect(bundle.items).toEqual([]);
  });
});
