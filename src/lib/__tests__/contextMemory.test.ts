// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildMemorySection,
  clearMemory,
  extractMemoryDrafts,
  ingestUserMemory,
  listMemory,
  selectRelevantMemory,
} from "../context/memory";

beforeEach(() => {
  localStorage.clear();
  clearMemory();
});

describe("extractMemoryDrafts", () => {
  it("抽取姓名、城市、偏好与目标", () => {
    expect(extractMemoryDrafts("我叫林知夏").map((d) => d.subject)).toContain(
      "name",
    );
    expect(extractMemoryDrafts("我住在杭州").map((d) => d.subject)).toContain(
      "city",
    );
    const prefer = extractMemoryDrafts("我喜欢喝冰美式");
    expect(prefer.find((d) => d.subject === "like")?.text).toBe("喝冰美式");
    expect(prefer.find((d) => d.subject === "like")?.kind).toBe("preference");
    const goal = extractMemoryDrafts("我打算明年考研");
    expect(goal.find((d) => d.subject === "goal")?.kind).toBe("goal");
  });

  it("问句与过长文本不写入任何记忆", () => {
    expect(extractMemoryDrafts("我叫什么名字？")).toEqual([]);
    expect(extractMemoryDrafts("我喜欢什么")).toEqual([]);
    expect(extractMemoryDrafts("我".repeat(201))).toEqual([]);
  });
});

describe("ingestUserMemory", () => {
  it("写入用户级记忆并带来源消息", () => {
    expect(
      ingestUserMemory(1, "我叫林知夏，我住在杭州", "msg_1"),
    ).toBeGreaterThan(0);
    const items = listMemory();
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.scope === "user")).toBe(true);
    expect(items.every((item) => item.sourceMessageId === "msg_1")).toBe(true);
    expect(items.every((item) => item.status === "active")).toBe(true);
  });

  it("用户纠正后旧记忆失效，只保留最新一条 active", () => {
    ingestUserMemory(1, "我叫小明", "msg_1");
    ingestUserMemory(1, "我叫小刚", "msg_2");
    const names = listMemory().filter((item) => item.subject === "name");
    expect(names).toHaveLength(2);
    expect(names.filter((item) => item.status === "active")).toHaveLength(1);
    expect(names.find((item) => item.status === "active")?.text).toBe("小刚");
  });

  it("重复陈述同一事实不产生重复条目", () => {
    ingestUserMemory(1, "我叫小明", "msg_1");
    ingestUserMemory(1, "我叫小明", "msg_2");
    expect(listMemory()).toHaveLength(1);
  });
});

describe("selectRelevantMemory", () => {
  it("按相关性挑选，超预算截断", () => {
    ingestUserMemory(1, "我叫林知夏", "msg_1");
    ingestUserMemory(1, "我喜欢喝冰美式", "msg_2");
    const picked = selectRelevantMemory("冰美式好喝吗", 1, { limit: 1 });
    expect(picked).toHaveLength(1);
    expect(picked[0].item.subject).toBe("like");
  });

  it("姓名/城市作为稳定身份信息始终弱相关保留", () => {
    ingestUserMemory(1, "我叫林知夏", "msg_1");
    const picked = selectRelevantMemory("今天讲个故事", 1);
    expect(picked.map((entry) => entry.item.subject)).toContain("name");
  });

  it("会话级记忆不跨会话泄露", () => {
    ingestUserMemory(1, "我叫林知夏", "msg_1");
    // 直接写入一条会话 2 的会话级记忆（现有提取只产生用户级）
    localStorage.setItem(
      "kimo_memory_items_v1",
      JSON.stringify([
        ...listMemory(),
        {
          id: "m_conv2",
          scope: "conversation",
          conversationId: 2,
          subject: "note:only-two",
          text: "只有会话二知道的秘密",
          kind: "fact",
          confidence: 0.9,
          sourceMessageId: "msg_x",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          status: "active",
        },
      ]),
    );
    const inOne = selectRelevantMemory("秘密", 1);
    expect(inOne.map((entry) => entry.item.id)).not.toContain("m_conv2");
    const inTwo = selectRelevantMemory("秘密", 2);
    expect(inTwo.map((entry) => entry.item.id)).toContain("m_conv2");
  });

  it("已失效记忆不参与检索", () => {
    ingestUserMemory(1, "我叫小明", "msg_1");
    ingestUserMemory(1, "我叫小刚", "msg_2");
    const picked = selectRelevantMemory("小明", 1);
    expect(picked.map((entry) => entry.item.text)).not.toContain("小明");
  });
});

describe("buildMemorySection", () => {
  it("输出用户记忆段（不注入内部来源 ID）", () => {
    expect(buildMemorySection([])).toBe("");
    ingestUserMemory(1, "我叫林知夏", "msg_1");
    const section = buildMemorySection(selectRelevantMemory("故事", 1));
    expect(section).toContain("[fact] 林知夏");
    expect(section).not.toContain("msg_1");
  });
});
