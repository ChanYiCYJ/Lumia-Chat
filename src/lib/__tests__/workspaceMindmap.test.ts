import { describe, it, expect, beforeEach } from "vitest";
import {
  applyDelta,
  emptyMindMap,
  flattenMindMap,
  loadMindMap,
  mindmapCounts,
  removeMindMap,
  saveMindMap,
  updateNodeContent,
  upsertNode,
  nodeKey,
} from "../workspace/mindmap";
import { extractTurnDelta, isSpeculative, classifyLine } from "../workspace/mindmapExtract";
import { rebuildSessionMindmap, syncTurnToMindmap } from "../workspace/mindmapSync";
import { buildWorkspacePrompt } from "../workspace/workspaceAsk";

const PAGE = 5;

const turn1 = {
  sessionId: "s1",
  sessionTitle: "RAG 方案",
  userText: "RAG 应该怎么分块？",
  assistantText: [
    "# RAG 分块策略",
    "",
    "## 分块粒度",
    "- 按语义分块，比固定长度更稳定",
    "- 结论：先按标题切，再按 512 token 兜底",
    "",
    "## 待办",
    "- [ ] 用 20 篇样本验证召回率",
    "",
    "参考：[官方文档](https://example.com/rag)",
  ].join("\n"),
  userMessageId: "u1",
  assistantMessageId: "a1",
};

describe("会话思维导图：合并与去重", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("从一轮回复抽取主题、结论、待办、来源，并标注推测", () => {
    const delta = extractTurnDelta(turn1);
    const titles = delta.nodes.map((n) => n.title);
    expect(titles).toContain("分块粒度");
    expect(titles.some((t) => t.includes("按语义分块"))).toBe(true);
    expect(titles).toContain("用 20 篇样本验证召回率");
    expect(titles).toContain("官方文档");
    expect(delta.edges?.some((e) => e.label === "supports")).toBe(true);

    const speculative = extractTurnDelta({
      ...turn1,
      assistantText: "## 结论\n- 可能是因为分块太小，待确认",
    });
    expect(speculative.nodes.some((n) => n.status === "speculative")).toBe(true);
    expect(isSpeculative("大概是这样")).toBe(true);
    expect(classifyLine("- [ ] 下一步：补测试").kind).toBe("todo");
  });

  it("同一结论重复出现不会重复建节点，修正时原地更新并保留来源", () => {
    let doc = applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1));
    const before = doc.nodes.length;
    const node = doc.nodes.find((n) => n.title === "分块粒度")!;
    expect(node.parentId).toBe("mm_root");

    // 同一轮重复：不新增
    doc = applyDelta(doc, extractTurnDelta(turn1));
    expect(doc.nodes.length).toBe(before);

    // 结论被修正：节点数量不变，摘要更新、来源与消息引用保留
    doc = applyDelta(
      doc,
      extractTurnDelta({
        ...turn1,
        assistantMessageId: "a2",
        assistantText: "## 分块粒度\n- 按语义分块，需要先按标题切分做兜底",
      }),
    );
    const updated = doc.nodes.find((n) => nodeKey(n.title) === nodeKey("按语义分块"))!;
    expect(
      doc.nodes.filter((n) => nodeKey(n.title) === nodeKey("按语义分块")),
    ).toHaveLength(1);
    expect(updated.revision).toBeGreaterThan(0);
    expect(updated.summary).toContain("按标题切分");
    expect(updated.messageIds.length).toBeGreaterThanOrEqual(1);
  });

  it("推测节点在后续被确认后升级，已确认不会被降级", () => {
    let doc = applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1));
    doc = upsertNode(doc, {
      title: "召回率是否够用",
      kind: "conclusion",
      parentKey: "分块粒度",
      summary: "可能需要更多样本",
      status: "speculative",
      messageIds: ["a1"],
    }).doc;
    const key = nodeKey("召回率是否够用");
    const speculative = doc.nodes.find((n) => nodeKey(n.title) === key)!;
    expect(speculative.status).toBe("speculative");

    doc = upsertNode(doc, {
      title: "召回率是否够用",
      kind: "conclusion",
      summary: "20 篇样本召回率 0.92，够用",
      status: "confirmed",
      messageIds: ["a2"],
    }).doc;
    const upgraded = doc.nodes.find((n) => nodeKey(n.title) === key)!;
    expect(upgraded.id).toBe(speculative.id);
    expect(upgraded.status).toBe("confirmed");
    expect(upgraded.messageIds).toEqual(["a1", "a2"]);

    // 再传入不确定措辞：保持已确认，不降级
    doc = upsertNode(doc, {
      title: "召回率是否够用",
      kind: "conclusion",
      status: "speculative",
      messageIds: ["a3"],
    }).doc;
    expect(doc.nodes.find((n) => nodeKey(n.title) === key)!.status).toBe("confirmed");
  });

  it("按会话隔离存储，删除只影响目标会话", () => {
    saveMindMap(PAGE, applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1)));
    saveMindMap(PAGE, applyDelta(emptyMindMap("s2"), extractTurnDelta({
      ...turn1,
      sessionId: "s2",
      assistantMessageId: "b1",
      assistantText: "## 另一个主题\n- 只属于 s2",
    })));

    expect(loadMindMap(PAGE, "s1").nodes.length).toBeGreaterThan(0);
    expect(loadMindMap(PAGE, "s2").nodes.some((n) => n.title === "另一个主题")).toBe(true);
    expect(loadMindMap(PAGE, "s3").nodes).toHaveLength(0);

    removeMindMap(PAGE, "s1");
    expect(loadMindMap(PAGE, "s1").nodes).toHaveLength(0);
    expect(loadMindMap(PAGE, "s2").nodes.length).toBeGreaterThan(0);
  });

  it("折叠后子节点不再出现在可视行里", () => {
    let doc = applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1));
    const topic = doc.nodes.find((n) => n.title === "分块粒度")!;
    doc = { ...doc, nodes: doc.nodes.map((n) => (n.id === topic.id ? { ...n, collapsed: true } : n)) };
    const rows = flattenMindMap(doc);
    expect(rows.some((r) => r.node.id === topic.id)).toBe(true);
    expect(
      rows.some((r) => r.node.parentId === topic.id && r.depth > 1),
    ).toBe(false);
  });

  it("手动改名不会与既有节点重名，改名后标记 edited", () => {
    let doc = applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1));
    const a = doc.nodes.find((n) => n.title === "分块粒度")!;
    const b = doc.nodes.find((n) => n.title === "待办" || n.kind === "todo");
    if (b) {
      const same = updateNodeContent(doc, a.id, { title: b.title });
      expect(same.nodes.find((n) => n.id === a.id)!.title).toBe("分块粒度");
    }
    doc = updateNodeContent(doc, a.id, { title: "分块策略（自改）" });
    expect(doc.nodes.find((n) => n.id === a.id)!.title).toBe("分块策略（自改）");
    expect(doc.nodes.find((n) => n.id === a.id)!.edited).toBe(true);
  });

  it("upsert 保留父节点位置，不在数量上限后继续膨胀", () => {
    let doc = emptyMindMap("s1");
    for (let i = 0; i < 130; i += 1) {
      doc = upsertNode(doc, { title: `结论 ${i}`, kind: "conclusion" }).doc;
    }
    expect(doc.nodes.length).toBeLessThanOrEqual(120);
  });
});

describe("自动更新会话导图", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("流式完成后写入当前会话，同一轮重复触发被跳过", () => {
    const first = syncTurnToMindmap(PAGE, turn1);
    expect(first.ok).toBe(true);
    expect(first.skipped).toBeUndefined();
    expect(loadMindMap(PAGE, "s1").nodes.length).toBeGreaterThan(0);

    const second = syncTurnToMindmap(PAGE, turn1);
    expect(second.ok).toBe(true);
    expect(second.skipped).toBe(true);
    expect(loadMindMap(PAGE, "s1").nodes.length).toBe(first.doc!.nodes.length);
  });

  it("空回复/缺 id 直接跳过，不抛错也不创建空导图", () => {
    expect(syncTurnToMindmap(PAGE, { ...turn1, assistantText: "" }).ok).toBe(true);
    expect(loadMindMap(PAGE, "s1").nodes).toHaveLength(0);
    expect(() =>
      syncTurnToMindmap(PAGE, { ...turn1, sessionId: "", assistantMessageId: "" }),
    ).not.toThrow();
  });

  it("重建按会话消息重放，并保留用户手动编辑的节点", () => {
    saveMindMap(
      PAGE,
      applyDelta(emptyMindMap("s1"), extractTurnDelta(turn1)),
    );
    const doc = loadMindMap(PAGE, "s1");
    const edited = doc.nodes.find((n) => n.kind === "conclusion")!;
    saveMindMap(PAGE, updateNodeContent(doc, edited.id, { title: "我自己的结论" }));

    const result = rebuildSessionMindmap(PAGE, {
      sessionId: "s1",
      sessionTitle: "RAG 方案",
      messages: [
        { role: "user", content: turn1.userText, id: "u1" },
        { role: "assistant", content: turn1.assistantText, id: "a1" },
      ],
    });
    expect(result.ok).toBe(true);
    const titles = result.doc!.nodes.map((n) => n.title);
    expect(titles).toContain("我自己的结论");
    expect(titles).toContain("分块粒度");
    expect(mindmapCounts(result.doc!).conclusions).toBeGreaterThan(0);
  });

  it("会话不串：s2 的自动更新不会出现在 s1", () => {
    syncTurnToMindmap(PAGE, turn1);
    syncTurnToMindmap(PAGE, {
      ...turn1,
      sessionId: "s2",
      assistantMessageId: "a9",
      assistantText: "## 另一个话题\n- 只属于 s2 的结论",
    });
    expect(
      loadMindMap(PAGE, "s1").nodes.some((n) => n.title === "另一个话题"),
    ).toBe(false);
    expect(
      loadMindMap(PAGE, "s2").nodes.some((n) => n.title === "另一个话题"),
    ).toBe(true);
  });
});

describe("工作区 AI 指令", () => {
  it("按意图拼装指令，并带上选中条目的上下文", () => {
    const prompt = buildWorkspacePrompt("RAG", "find");
    expect(prompt).toContain("查找");
    expect(prompt).toContain("RAG");
    const withCtx = buildWorkspacePrompt("这篇", "summarize", {
      key: "material:k1",
      kind: "material",
      subtype: "local",
      title: "RAG 笔记",
      summary: "",
      tags: [],
      createdAt: 1,
      updatedAt: 1,
      ref: { type: "kb", id: "k1" },
    });
    expect(withCtx).toContain("资料《RAG 笔记》");
    expect(buildWorkspacePrompt("   ", "find")).toBe("");
  });
});
