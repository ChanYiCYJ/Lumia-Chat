import { describe, it, expect, beforeEach } from "vitest";
import {
  flushKbDraft,
  getKbSnapshot,
  loadKbEntries,
  mutateKbEntries,
  resetKbEntriesCache,
  setKbDraft,
  subscribeKb,
  writeKbEntries,
} from "../kb/entriesStore";
import type { KbEntryRecord } from "../kb/types";

const mk = (id: string, name = id, content = `# ${name}`): KbEntryRecord => ({
  id,
  name,
  content,
  createdAt: 1,
});

beforeEach(() => {
  localStorage.clear();
  resetKbEntriesCache();
});

describe("kb/entriesStore · 快照与修订号", () => {
  it("同一版本返回同一引用；写入后快照失效", () => {
    writeKbEntries([mk("a")]);
    const s1 = getKbSnapshot();
    expect(getKbSnapshot()).toBe(s1);
    writeKbEntries([mk("a"), mk("b")]);
    const s2 = getKbSnapshot();
    expect(s2).not.toBe(s1);
    expect(s2.entries).toHaveLength(2);
    expect(s2.rev).toBeGreaterThan(s1.rev);
  });

  it("写入订阅者收到通知（延后一拍）", async () => {
    let calls = 0;
    const off = subscribeKb(() => {
      calls += 1;
    });
    writeKbEntries([mk("a")]);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(1);
    off();
    writeKbEntries([mk("b")]);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(1);
  });

  it("沿用 kimo_kb_entries 格式，并写修订号", () => {
    writeKbEntries([mk("a")]);
    expect(JSON.parse(localStorage.getItem("kimo_kb_entries") || "[]")).toHaveLength(1);
    expect(Number(localStorage.getItem("kimo_kb_entries_rev"))).toBeGreaterThan(0);
  });
});

describe("kb/entriesStore · mutateKbEntries", () => {
  it("正常读改写并返回新数组", () => {
    writeKbEntries([mk("a")]);
    const out = mutateKbEntries((entries) => [...entries, mk("b")]);
    expect(out?.map((e) => e.id)).toEqual(["a", "b"]);
    expect(loadKbEntries()).toHaveLength(2);
  });

  it("mutator 返回 null 表示放弃，不写入", () => {
    writeKbEntries([mk("a")]);
    const before = localStorage.getItem("kimo_kb_entries");
    const out = mutateKbEntries(() => null);
    expect(out).toBeNull();
    expect(localStorage.getItem("kimo_kb_entries")).toBe(before);
  });

  it("发现修订号被他人改动时重读重算", () => {
    writeKbEntries([mk("a")]);
    let calls = 0;
    const out = mutateKbEntries((entries) => {
      calls += 1;
      if (calls === 1) {
        // 模拟另一个标签页在本轮检查前写入
        writeKbEntries([...entries, mk("other")]);
        return [...entries, mk("mine")];
      }
      return [...entries, mk("mine")];
    });
    expect(calls).toBe(2);
    expect(out?.map((e) => e.id).sort()).toEqual(["a", "mine", "other"]);
  });
});

describe("kb/entriesStore · 编辑器草稿", () => {
  it("草稿只存内存，flush 后写入条目内容与标题", () => {
    writeKbEntries([mk("a", "旧标题", "旧内容")]);
    setKbDraft("a", "新内容", "新标题");
    expect(loadKbEntries()[0].content).toBe("旧内容");
    const out = flushKbDraft("a");
    expect(out?.[0].content).toBe("新内容");
    expect(out?.[0].name).toBe("新标题");
    expect(loadKbEntries()[0].name).toBe("新标题");
  });

  it("批量 flush 只写一次修订号", () => {
    writeKbEntries([mk("a"), mk("b")]);
    const revBefore = Number(localStorage.getItem("kimo_kb_entries_rev"));
    setKbDraft("a", "A2");
    setKbDraft("b", "B2");
    flushKbDraft();
    const revAfter = Number(localStorage.getItem("kimo_kb_entries_rev"));
    expect(revAfter).toBe(revBefore + 1);
    expect(loadKbEntries().map((e) => e.content)).toEqual(["A2", "B2"]);
  });

  it("无草稿时 flush 不写库", () => {
    writeKbEntries([mk("a")]);
    const before = localStorage.getItem("kimo_kb_entries");
    expect(flushKbDraft()).toBeNull();
    expect(localStorage.getItem("kimo_kb_entries")).toBe(before);
  });
});
