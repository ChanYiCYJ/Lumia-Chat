import { describe, it, expect } from "vitest";
import { contentHash, decideMerge } from "../kb/conflicts";
import type { MergeInput, MergeRemote } from "../kb/conflicts";
import type { KbEntryRecord } from "../kb/types";

const base = (over: Partial<KbEntryRecord> = {}): KbEntryRecord => ({
  id: "e1",
  name: "标题",
  content: "# 标题\n正文",
  createdAt: 1,
  notionId: "n1",
  notionSyncedAt: 100,
  notionRemoteEditedAt: 100,
  notionSyncedHash: contentHash("# 标题\n正文"),
  ...over,
});

const remote = (over: Partial<MergeRemote> = {}): MergeRemote => ({
  id: "n1",
  title: "标题",
  lastEdited: 100,
  content: "# 标题\n正文",
  ...over,
});

const conflictKinds = (input: MergeInput): string[] => {
  const d = decideMerge(input);
  return d.type === "conflict" ? d.kinds : [];
};

describe("kb/conflicts · 单边变更自动同步", () => {
  it("仅本地改 → push-local", () => {
    const d = decideMerge({
      local: base({ localUpdatedAt: 200, content: "# 标题\n本地改" }),
      remote: remote(),
    });
    expect(d).toEqual({ type: "push-local" });
  });

  it("仅远端改 → fast-forward-local", () => {
    const d = decideMerge({
      local: base({ localUpdatedAt: 50 }),
      remote: remote({ lastEdited: 200, content: "# 标题\n远端改" }),
    });
    expect(d).toEqual({ type: "fast-forward-local" });
  });

  it("本地新增（无 notionId）→ create-remote", () => {
    const d = decideMerge({
      local: base({ notionId: undefined, notionSyncedAt: undefined }),
    });
    expect(d).toEqual({ type: "create-remote" });
  });

  it("远端新增 → import-remote", () => {
    expect(decideMerge({ remote: remote() })).toEqual({ type: "import-remote" });
  });

  it("无本地无远端 → in-sync", () => {
    expect(decideMerge({})).toEqual({ type: "in-sync" });
  });
});

describe("kb/conflicts · 双边变更逐条冲突", () => {
  it("双边改正文 → conflict content", () => {
    expect(
      conflictKinds({
        local: base({ localUpdatedAt: 200, content: "# 标题\n本地" }),
        remote: remote({ lastEdited: 200, content: "# 标题\n远端" }),
      }),
    ).toEqual(["content"]);
  });

  it("双边只改标题且 titleLocked → conflict title", () => {
    expect(
      conflictKinds({
        local: base({
          localUpdatedAt: 200,
          name: "本地标题",
          titleLocked: true,
          content: "# 本地标题\n本地",
        }),
        remote: remote({ lastEdited: 200, title: "远端标题" }),
      }),
    ).toEqual(["title"]);
  });

  it("双边改正文 + 标题 → 同时报告 content/title", () => {
    expect(
      conflictKinds({
        local: base({ localUpdatedAt: 200, name: "本地", content: "本地正文" }),
        remote: remote({ lastEdited: 200, title: "远端", content: "远端正文" }),
      }),
    ).toEqual(["content", "title"]);
  });

  it("内容指纹相同（时间戳不同）→ in-sync，不误报", () => {
    const content = "# 标题\n正文";
    expect(
      decideMerge({
        local: base({
          localUpdatedAt: 200,
          content,
          notionSyncedHash: contentHash(content),
        }),
        remote: remote({ lastEdited: 200, content }),
      }),
    ).toEqual({ type: "in-sync" });
  });

  it("旧数据无同步基线：内容不同保守冲突", () => {
    expect(
      conflictKinds({
        local: base({
          notionSyncedAt: undefined,
          notionRemoteEditedAt: undefined,
          notionSyncedHash: undefined,
          content: "本地",
        }),
        remote: remote({ content: "远端" }),
      }),
    ).toEqual(["content"]);
  });
});

describe("kb/conflicts · 删除与同名", () => {
  it("远端删除 + 本地已改 → conflict remote-deleted", () => {
    expect(
      conflictKinds({
        local: base({ localUpdatedAt: 200, content: "本地改" }),
      }),
    ).toEqual(["remote-deleted"]);
  });

  it("远端删除 + 本地未改 → delete-local", () => {
    expect(
      decideMerge({
        local: base({ localUpdatedAt: 50 }),
      }),
    ).toEqual({ type: "delete-local" });
  });

  it("本地墓碑 + 远端未改 → delete-remote", () => {
    expect(
      decideMerge({
        localTombstone: { deletedAt: 200 },
        remote: remote({ lastEdited: 100 }),
      }),
    ).toEqual({ type: "delete-remote" });
  });

  it("本地墓碑 + 远端已改 → conflict local-deleted", () => {
    expect(
      conflictKinds({
        localTombstone: { deletedAt: 100 },
        remote: remote({ lastEdited: 200 }),
      }),
    ).toEqual(["local-deleted"]);
  });

  it("本地未同步但远端同名 → conflict title（不自动关联）", () => {
    expect(
      conflictKinds({
        local: base({ notionId: undefined, notionSyncedAt: undefined }),
        remote: remote(),
      }),
    ).toEqual(["title"]);
  });
});
