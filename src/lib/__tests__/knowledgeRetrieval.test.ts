import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildKnowledgeIndex,
  clearKnowledgeIndexCache,
  getKnowledgeIndex,
  KNOWLEDGE_INDEX_CACHE_KEY,
  KNOWLEDGE_INDEX_CACHE_LIMITS,
  KNOWLEDGE_INDEX_CACHE_VERSION,
  resetKnowledgeIndexMemoryForTests,
  tokenizeKnowledge,
} from "../knowledge/index";
import { retrieveKnowledge } from "../knowledge/retrieval";
import {
  getKnowledgeSnapshot,
  refreshKnowledgeStore,
  resetKnowledgeStoreForTests,
  subscribeKnowledge,
} from "../knowledge/store";
import { resetKnowledgeIndexForTests } from "../knowledge/index";
import { setKnowledgeContractEnabled } from "../knowledge/flag";
import { resetKnowledgeDataRevisionForTests } from "../knowledge/invalidate";
import { saveKbEntry } from "../kb";
import { createSubject } from "../study";
import { addCards } from "../srs";
import { ingestUserMemory } from "../context/memory";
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
    // 索引缓存是检索自有的派生数据，不计入「用户数据未被改动」的断言
    if (key && key !== KNOWLEDGE_INDEX_CACHE_KEY) {
      pairs.push([key, localStorage.getItem(key)]);
    }
  }
  return JSON.stringify(pairs.sort((a, b) => a[0].localeCompare(b[0])));
}

beforeEach(() => {
  localStorage.clear();
  resetKnowledgeStoreForTests();
  resetKnowledgeIndexForTests();
  resetKnowledgeDataRevisionForTests();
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

describe("knowledge store · 生产增量刷新链路", () => {
  it("KB 写入后无需整页刷新，下一次检索立即命中且只增量重建", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const before = retrieveKnowledge({ query: "Zustand", mode: "deep" });
    expect(before.items).toEqual([]);

    // 生产写入入口：内部会 markKnowledgeDataChanged；这里刻意不调用 refreshKnowledgeStore
    const created = saveKbEntry("Zustand 状态管理", "Zustand 是轻量 React 状态库");

    const after = retrieveKnowledge({ query: "Zustand", mode: "deep" });
    expect(after.items.map((hit) => hit.id)).toContain(`kb:${created.id}`);
    expect(after.indexRev).toBeGreaterThan(before.indexRev);
    expect(after.stats.index?.added).toBe(1);
    expect(after.stats.index?.reused).toBe(before.stats.index?.docs ?? 0);
  });

  it("学习/卡片/记忆写入后同样自动生效", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();

    createSubject("Rust", "", [{ title: "所有权与借用" }]);
    addCards("sub1", "n1", [{ front: "Zustand 的 selector 有什么用", back: "减少重渲染" }]);
    ingestUserMemory(1, "我喜欢 Zustand 状态管理", "msg-z");

    const bundle = retrieveKnowledge({ query: "Zustand", mode: "deep" });
    const sources = new Set(bundle.items.map((hit) => hit.sourceId));
    expect(sources.has("srs")).toBe(true);
    expect(sources.has("memory")).toBe(true);
    expect(retrieveKnowledge({ query: "所有权", mode: "deep" }).items.length).toBeGreaterThan(0);
  });

  it("直接写 localStorage 不会被误判为已刷新（仍需显式 refresh）", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([{ id: "raw", name: "RawEntry", content: "raw", createdAt: 9 }]),
    );
    // 非生产写入入口：不触发变更信号，旧快照保持不变（语义可预期）
    const stale = retrieveKnowledge({ query: "RawEntry" });
    expect(stale.items).toEqual([]);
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

describe("knowledge index · 增量重建", () => {
  it("rev 变化但内容不变：全部复用，不重新分词", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    const first = getKnowledgeIndex();
    expect(first.stats.source).toBe("fresh");
    expect(first.stats.added).toBe(first.size);
    expect(first.stats.reused).toBe(0);

    refreshKnowledgeStore();
    const second = getKnowledgeIndex();
    expect(second.rev).toBeGreaterThan(first.rev);
    expect(second.stats.source).toBe("memory");
    expect(second.stats.reused).toBe(second.size);
    expect(second.stats.added + second.stats.updated + second.stats.removed).toBe(0);
    // 内容未变时不再重写缓存（避免每次 refresh 序列化整份索引）
    expect(second.stats.cache.write).toBe("unchanged");
    expect(second.search("React").map((hit) => hit.id)).toEqual(
      first.search("React").map((hit) => hit.id),
    );
  });

  it("只重算变化条目，同时处理删除与新增", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    const first = getKnowledgeIndex();
    const withVite = first.search("Vite");
    expect(withVite).toEqual([]);

    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([
        { id: "k1", name: "React 部署要点", content: "部署 React 应用 #前端 补充 Vite", createdAt: 1 },
      ]),
    );
    localStorage.setItem("kimo_memory_items_v1", JSON.stringify([]));
    refreshKnowledgeStore();

    const second = getKnowledgeIndex();
    expect(second.stats.updated).toBe(1);
    expect(second.stats.removed).toBe(1);
    expect(second.stats.reused).toBe(first.size - 2);
    expect(second.search("Vite").map((hit) => hit.id)).toEqual(["kb:k1"]);
    expect(second.get("memory:m1")).toBeUndefined();
  });

  it("旧索引实例不被就地修改（新 core 隔离）", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    const first = getKnowledgeIndex();
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([{ id: "k1", name: "改名后的条目", content: "内容", createdAt: 1 }]),
    );
    refreshKnowledgeStore();
    const second = getKnowledgeIndex();
    expect(first.get("kb:k1")?.title).toBe("React 部署要点");
    expect(second.get("kb:k1")?.title).toBe("改名后的条目");
  });
});

describe("knowledge index · 持久化缓存", () => {
  it("写入独立 key，跨会话命中且结果一致", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    const first = getKnowledgeIndex();
    expect(first.stats.cache.write).toBe("written");
    const raw = localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw as string).v).toBe(KNOWLEDGE_INDEX_CACHE_VERSION);
    const before = first.search("React").map((hit) => hit.id);

    resetKnowledgeIndexMemoryForTests();
    const restored = getKnowledgeIndex();
    expect(restored.stats.source).toBe("cache");
    expect(restored.stats.cache.read).toBe("hit");
    expect(restored.stats.reused).toBe(restored.size);
    expect(restored.search("React").map((hit) => hit.id)).toEqual(before);
  });

  it("版本不匹配或 JSON 损坏时失效并重建", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    getKnowledgeIndex();
    const raw = JSON.parse(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY) as string);

    localStorage.setItem(
      KNOWLEDGE_INDEX_CACHE_KEY,
      JSON.stringify({ ...raw, v: KNOWLEDGE_INDEX_CACHE_VERSION - 1 }),
    );
    resetKnowledgeIndexMemoryForTests();
    const afterVersion = getKnowledgeIndex();
    expect(afterVersion.stats.cache.read).toBe("version");
    expect(afterVersion.size).toBe(5);
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeTruthy();

    localStorage.setItem(KNOWLEDGE_INDEX_CACHE_KEY, "{ not json");
    resetKnowledgeIndexMemoryForTests();
    const afterCorrupt = getKnowledgeIndex();
    expect(afterCorrupt.stats.cache.read).toBe("corrupt");
    expect(afterCorrupt.size).toBe(5);
  });

  it("条目内容变化后缓存失效（stale），不返回旧内容", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    getKnowledgeIndex();
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify([{ id: "k1", name: "新标题", content: "新内容 React", createdAt: 1 }]),
    );
    refreshKnowledgeStore();
    resetKnowledgeIndexMemoryForTests();
    const idx = getKnowledgeIndex();
    expect(idx.stats.cache.read).toBe("miss");
    expect(idx.stats.added).toBe(idx.size);
    expect(idx.search("新标题").map((hit) => hit.id)).toEqual(["kb:k1"]);
  });

  it("条目数超过容量上限：不读写缓存", () => {
    const total = KNOWLEDGE_INDEX_CACHE_LIMITS.maxDocs + 1;
    const entries = Array.from({ length: total }, (_, index) => ({
      id: `e${index}`,
      name: `条目${index}`,
      content: "内容",
      createdAt: 1,
    }));
    localStorage.setItem("kimo_kb_entries", JSON.stringify(entries));
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const idx = getKnowledgeIndex();
    expect(idx.size).toBe(total);
    expect(idx.stats.cache.read).toBe("oversized");
    expect(idx.stats.cache.write).toBe("oversized");
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeNull();
  });

  it("写入失败（配额满）时降级为不缓存，不影响检索", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    const idx = getKnowledgeIndex();
    spy.mockRestore();
    expect(idx.stats.cache.write).toBe("unavailable");
    expect(idx.size).toBe(5);
    expect(idx.search("React").length).toBeGreaterThan(0);
  });

  it("clearKnowledgeIndexCache 只删派生缓存，不碰用户数据", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    getKnowledgeIndex();
    const userData = storageSnapshot();
    clearKnowledgeIndexCache();
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeNull();
    expect(storageSnapshot()).toBe(userData);

    // 缓存被外部清空后，下次刷新应重新写回
    refreshKnowledgeStore();
    const rebuilt = getKnowledgeIndex();
    expect(rebuilt.stats.cache.write).toBe("written");
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeTruthy();
  });

  it("检索只写索引缓存，不写用户数据 key", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const userData = storageSnapshot();
    retrieveKnowledge({ query: "React" });
    expect(storageSnapshot()).toBe(userData);
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeTruthy();
  });
});

describe("retrieveKnowledge · 显式 id 与过滤", () => {
  it("显式 id 同样受 tag / collection / sourceId 过滤", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();

    const noTag = retrieveKnowledge({ query: "", explicitIds: ["memory:m1"], tags: ["不存在"] });
    expect(noTag.items).toEqual([]);
    expect(noTag.reason).toBe("none");

    const badSource = retrieveKnowledge({
      query: "",
      sourceIds: ["kb"],
      explicitIds: ["srs:c1"],
    });
    expect(badSource.items).toEqual([]);

    const byTag = retrieveKnowledge({
      query: "",
      explicitIds: ["study:sub1:n1", "srs:c1"],
      tags: ["react"],
    });
    expect(byTag.items.map((hit) => hit.id)).toEqual(["study:sub1:n1"]);
  });

  it("重复与未知显式 id 去重且不报错", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({
      query: "",
      explicitIds: ["memory:m1", "memory:m1", "kb:missing"],
    });
    expect(bundle.items.map((hit) => hit.id)).toEqual(["memory:m1"]);
    expect(bundle.stats.hitReasons.explicit).toBe(1);
    expect(bundle.stats.truncation.matched).toBe(1);
    expect(bundle.stats.truncation.candidates).toBe(1);
  });

  it("显式 id 置顶且不受搜索评分影响", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({
      query: "React",
      mode: "deep",
      explicitIds: ["memory:m1"],
    });
    expect(bundle.items[0].id).toBe("memory:m1");
    expect(bundle.items[0].score).toBe(0);
    expect(bundle.reason).toBe("explicit");
    expect(bundle.items.slice(1).every((hit) => !hit.why.includes("explicit"))).toBe(true);
    expect(bundle.items.slice(1).every((hit) => hit.matchedTokens > 0)).toBe(true);
  });
});

describe("retrieveKnowledge · 预算与裁剪统计", () => {
  it("字符预算不足时按分数装入并记录丢弃原因", () => {
    const body = "性能优化 ".repeat(400);
    const longTitle = "标题".repeat(150);
    localStorage.setItem(
      "kimo_kb_entries",
      JSON.stringify(
        Array.from({ length: 6 }, (_, index) => ({
          id: `p${index}`,
          name: `性能优化${index}${longTitle}`,
          content: body,
          createdAt: index + 1,
        })),
      ),
    );
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();

    const bundle = retrieveKnowledge({ query: "性能优化", mode: "fast", limit: 8 });
    expect(bundle.items.length).toBe(2);
    expect(bundle.chars).toBeLessThanOrEqual(1200);
    expect(bundle.truncated).toBe(true);
    expect(bundle.stats.truncation.droppedByBudget).toBeGreaterThan(0);
    expect(bundle.stats.truncation.usedChars).toBe(bundle.chars);
    expect(bundle.stats.truncation.returned).toBe(bundle.items.length);
    // 片段本身短于 maxItemChars，因此只有预算裁剪，没有单条裁剪
    expect(bundle.stats.truncation.trimmedItems).toBe(0);
  });

  it("topK 截断单独计数", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({ query: "React", mode: "auto", limit: 1 });
    expect(bundle.items).toHaveLength(1);
    expect(bundle.stats.truncation.matched).toBeGreaterThan(1);
    expect(bundle.stats.truncation.droppedByLimit).toBe(
      bundle.stats.truncation.matched - 1,
    );
    expect(bundle.truncated).toBe(true);
  });

  it("limit 上限为 50，模式预算不被绕过", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({ query: "React", mode: "fast", limit: 999 });
    expect(bundle.items.length).toBeLessThanOrEqual(50);
    expect(bundle.chars).toBeLessThanOrEqual(1200);
  });
});

describe("retrieveKnowledge · 埋点", () => {
  it("返回延迟、命中原因与索引统计", () => {
    seedKnowledge();
    setKnowledgeContractEnabled(true);
    refreshKnowledgeStore();
    const bundle = retrieveKnowledge({ query: "React 性能", mode: "deep" });

    expect(typeof bundle.latencyMs).toBe("number");
    expect(bundle.latencyMs).toBeGreaterThanOrEqual(0);
    expect(bundle.stats.latencyMs).toBe(bundle.latencyMs);
    expect(bundle.stats.searchMs).toBeGreaterThanOrEqual(0);
    expect(bundle.stats.queryTokens).toBeGreaterThan(0);
    expect(bundle.stats.index?.rev).toBe(bundle.indexRev);
    expect(bundle.stats.index?.docs).toBeGreaterThan(0);
    expect(bundle.stats.index?.buildMs).toBeGreaterThanOrEqual(0);
    expect(bundle.stats.truncation.returned).toBe(bundle.items.length);
    expect(bundle.stats.truncation.matched).toBeGreaterThanOrEqual(bundle.items.length);

    const reasons = bundle.stats.hitReasons;
    expect(reasons.explicit + reasons.title + reasons.tag + reasons.body).toBeGreaterThan(0);
    const hit = bundle.items.find((item) => item.id === "study:sub1:n1");
    expect(hit?.why).toContain("title");
    expect(hit?.matchedTokens).toBeGreaterThan(0);
  });

  it("关闭开关时不建索引、不写缓存、不返回内容", () => {
    seedKnowledge();
    const bundle = retrieveKnowledge({ query: "React" });
    expect(bundle.enabled).toBe(false);
    expect(bundle.reason).toBe("off");
    expect(bundle.stats.index).toBeNull();
    expect(bundle.stats.truncation.returned).toBe(0);
    expect(localStorage.getItem(KNOWLEDGE_INDEX_CACHE_KEY)).toBeNull();
  });
});
