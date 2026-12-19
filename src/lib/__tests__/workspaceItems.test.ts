import { describe, it, expect, beforeEach } from "vitest";
import {
  buildWorkspaceItems,
  filterWorkspaceItems,
  workspaceCounts,
  workspaceTags,
  loadWorkspaceItems,
  notifyWorkspaceChanged,
  subscribeWorkspace,
} from "../workspace/items";
import type { KbEntryRecord } from "../kb";
import type { StudySubject } from "../study";
import type { Artifact } from "../artifacts";
import { upsertArtifact } from "../artifacts";
import { writeKbEntries } from "../kb";
import { saveSubjects } from "../study";

const PAGE = 3;

function kbEntry(partial: Partial<KbEntryRecord> & { id: string }): KbEntryRecord {
  return {
    name: "条目",
    content: "",
    createdAt: 1,
    ...partial,
  };
}

function subject(partial: Partial<StudySubject> & { id: string }): StudySubject {
  return {
    name: "科目",
    goal: "",
    nodes: [],
    createdAt: 1,
    ...partial,
  };
}

function artifact(partial: Partial<Artifact> & { id: string }): Artifact {
  return {
    sessionId: "s1",
    kind: "article",
    title: "产物",
    content: "正文",
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  };
}

describe("统一工作区索引", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("把资料、学习、产物聚合成统一列表，并保留各自属性", () => {
    const items = buildWorkspaceItems({
      kbEntries: [
        kbEntry({ id: "k1", name: "RAG 笔记", content: "检索增强生成要点", notionId: "n1" }),
      ],
      subjects: [
        subject({
          id: "sub1",
          name: "FSRS",
          goal: "掌握间隔重复",
          nodes: [
            { id: "n1", title: "记忆曲线", type: "concept", status: "done", deps: [], content: "" },
            { id: "n2", title: "参数拟合", type: "concept", status: "todo", deps: [], content: "" },
          ],
        }),
      ],
      artifactsBySession: { s1: [artifact({ id: "a1", title: "周报", kind: "doc" })] },
      sessionTitles: { s1: "写周报" },
    });

    expect(items.map((i) => i.kind).sort()).toEqual(["artifact", "material", "study"]);
    const material = items.find((i) => i.kind === "material")!;
    expect(material.tags).toContain("Notion");
    expect(material.ref).toEqual({ type: "kb", id: "k1" });

    const study = items.find((i) => i.kind === "study")!;
    expect(study.progress).toEqual({ done: 1, total: 2, pct: 50 });
    expect(study.ref).toEqual({ type: "study", id: "sub1" });

    const produced = items.find((i) => i.kind === "artifact")!;
    expect(produced.tags).toContain("文档");
    expect(produced.sessionTitle).toBe("写周报");
    expect(produced.ref).toEqual({ type: "artifact", id: "a1", sessionId: "s1" });
  });

  it("按关键词、分类、标签筛选且互不影响计数", () => {
    const items = buildWorkspaceItems({
      kbEntries: [
        kbEntry({ id: "k1", name: "RAG 笔记", content: "检索增强" }),
        kbEntry({ id: "k2", name: "微积分", content: "导数" }),
      ],
      subjects: [subject({ id: "sub1", name: "FSRS", goal: "间隔重复" })],
      artifactsBySession: { s1: [artifact({ id: "a1", title: "RAG 周报" })] },
    });

    expect(workspaceCounts(items)).toEqual({
      all: 4,
      material: 2,
      study: 1,
      artifact: 1,
    });
    const rag = filterWorkspaceItems(items, { query: "rag", kind: "all" });
    expect(new Set(rag.map((i) => i.title))).toEqual(
      new Set(["RAG 笔记", "RAG 周报"]),
    );
    const onlyMaterial = filterWorkspaceItems(items, { query: "", kind: "material" });
    expect(onlyMaterial).toHaveLength(2);
    const tag = workspaceTags(items).find((t) => t.tag === "本地");
    expect(tag?.count).toBe(2);
    expect(
      filterWorkspaceItems(items, { query: "", kind: "all", tag: "本地" }),
    ).toHaveLength(2);
  });

  it("从 localStorage 读取真实存储，读取后产物按会话标题标注", () => {
    writeKbEntries([kbEntry({ id: "k1", name: "本地资料", content: "内容" })]);
    saveSubjects([subject({ id: "sub1", name: "线性代数" })]);
    upsertArtifact(PAGE, {
      sessionId: "s9",
      kind: "note",
      title: "会议纪要",
      content: "结论",
    });
    localStorage.setItem(
      `kimo_chat_sessions_${PAGE}`,
      JSON.stringify([{ id: "s9", title: "周会" }]),
    );

    const { items, error } = loadWorkspaceItems(PAGE);
    expect(error).toBeUndefined();
    expect(items).toHaveLength(3);
    expect(items.find((i) => i.title === "会议纪要")?.sessionTitle).toBe("周会");
  });

  it("订阅工作区变更：主动通知与知识库写入都会刷新", () => {
    let calls = 0;
    const off = subscribeWorkspace(() => {
      calls += 1;
    });
    notifyWorkspaceChanged();
    window.dispatchEvent(new CustomEvent("kimo:kb:entries-changed"));
    expect(calls).toBe(2);
    off();
    notifyWorkspaceChanged();
    expect(calls).toBe(2);
  });
});
