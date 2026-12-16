import { describe, it, expect } from "vitest";
import { buildKbIndex } from "../kb/index";
import type { KbEntryRecord } from "../kb/types";

const mk = (
  id: string,
  name: string,
  content: string,
  extra: Partial<KbEntryRecord> = {},
): KbEntryRecord => ({ id, name, content, createdAt: 1, ...extra });

describe("kb/index · buildKbIndex", () => {
  const entries = [
    mk("a", "React 要点", "# React\n[[部署说明]] #前端", { order: 0 }),
    mk("b", "部署说明", "# 部署\n[[React 要点]] #运维", {
      parentId: "a",
      order: 0,
    }),
    mk("c", "孤立页", "没有任何链接 #前端", { order: 1 }),
  ];
  const index = buildKbIndex(entries);

  it("treeRows 与 byId 保持一致（子页嵌套）", () => {
    expect(index.treeRows.map((r) => [r.entry.id, r.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 0],
    ]);
    expect(index.byId.get("b")?.name).toBe("部署说明");
  });

  it("childrenOf 返回同父已排序兄弟", () => {
    expect(index.childrenOf("a").map((e) => e.id)).toEqual(["b"]);
    expect(index.childrenOf("").map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("tags 聚合计数", () => {
    expect(index.tags).toEqual([
      { tag: "前端", count: 2 },
      { tag: "运维", count: 1 },
    ]);
  });

  it("linksOf 给出出链/反链/死链", () => {
    const a = index.linksOf("a");
    expect(a?.outgoing.map((l) => l.id)).toEqual(["b"]);
    expect(a?.backlinks.map((l) => l.id)).toEqual(["b"]);
    expect(a?.dead).toEqual([]);
    expect(index.linksOf("missing")).toBeNull();
  });

  it("search 标题命中优先，并返回片段", () => {
    const hits = index.search("React");
    expect(hits[0].entry.id).toBe("a");
    // 标题 +2、正文 +1：a 两处都命中
    expect(hits[0].score).toBe(3);
    expect(index.search("")).toEqual([]);
  });

  it("recent 按更新时间倒序", () => {
    const list = [
      mk("x", "旧", "a", { createdAt: 1 }),
      mk("y", "新", "b", { createdAt: 2, notionSyncedAt: 10 }),
    ];
    expect(buildKbIndex(list).recent(1).map((e) => e.id)).toEqual(["y"]);
  });
});
