// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildChoiceInstruction,
  clearPendingChoice,
  contentFingerprint,
  isPendingChoiceApplicable,
  loadPendingChoice,
  parseChoicesFromText,
  resolveChoiceInput,
  savePendingChoice,
  type PendingChoice,
} from "../context/interaction";

const GAL_REPLY = `夜色落进天文社的活动室，她把吉他靠在窗边，转头看你。

A. 一起去看星星吧
B、你吉他练得怎么样了
C）什么也不说
D：假装没听见，转身就走`;

function pendingOf(text = GAL_REPLY, conversationId = 1): PendingChoice {
  return {
    conversationId,
    sourceMessageId: contentFingerprint(text),
    sourceSnippet: text.slice(-400),
    options: parseChoicesFromText(text),
    createdAt: Date.now(),
    status: "pending",
    selectedOptionId: null,
  };
}

describe("parseChoicesFromText", () => {
  it("解析中英文标点与加粗写法的连续选项", () => {
    expect(parseChoicesFromText(GAL_REPLY)).toEqual([
      { id: "A", label: "一起去看星星吧" },
      { id: "B", label: "你吉他练得怎么样了" },
      { id: "C", label: "什么也不说" },
      { id: "D", label: "假装没听见，转身就走" },
    ]);
    expect(
      parseChoicesFromText("- **A.** 去天台\n- **B.** 留在教室"),
    ).toHaveLength(2);
  });

  it("不把正文里的零散编号误判为选项", () => {
    expect(parseChoicesFromText("第一步。\nA. 只有一个选项")).toEqual([]);
    expect(parseChoicesFromText("B. 从 B 开始\nC. 再到 C")).toEqual([]);
    expect(parseChoicesFromText("")).toEqual([]);
  });
});

describe("resolveChoiceInput", () => {
  it("把单独的 D 解析为上一轮的 D 选项", () => {
    const pending = pendingOf();
    expect(resolveChoiceInput("D", pending)?.id).toBe("D");
    expect(resolveChoiceInput("d", pending)?.id).toBe("D");
    expect(resolveChoiceInput("选 D", pending)?.id).toBe("D");
    expect(resolveChoiceInput("D.", pending)?.id).toBe("D");
  });

  it("支持完整选项文本与内容前缀", () => {
    const pending = pendingOf();
    expect(resolveChoiceInput("一起去看星星吧", pending)?.id).toBe("A");
    expect(
      resolveChoiceInput("假装没听见，转身就走", pending)?.id,
    ).toBe("D");
    expect(resolveChoiceInput("D 假装没听见", pending)?.id).toBe("D");
  });

  it("无待选项或存在歧义时不臆测", () => {
    expect(resolveChoiceInput("D", null)).toBeNull();
    expect(resolveChoiceInput("我们聊点别的", pendingOf())).toBeNull();
    expect(resolveChoiceInput("Z", pendingOf())).toBeNull();
  });
});

describe("待选项持久化与隔离", () => {
  beforeEach(() => {
    clearPendingChoice(1);
    clearPendingChoice(2);
  });

  it("按会话隔离，切换会话不会读到其他会话的选项", () => {
    savePendingChoice(1, pendingOf(GAL_REPLY, 1));
    expect(loadPendingChoice(1)?.options).toHaveLength(4);
    expect(loadPendingChoice(2)).toBeNull();
  });

  it("来源消息已不在历史中时判定为不适用", () => {
    const pending = pendingOf();
    expect(
      isPendingChoiceApplicable(pending, [
        { role: "assistant", content: GAL_REPLY },
        { role: "user", content: "D" },
      ]),
    ).toBe(true);
    expect(
      isPendingChoiceApplicable(pending, [
        { role: "assistant", content: "完全不同的一轮回复" },
      ]),
    ).toBe(false);
  });

  it("过期状态不会继续生效", () => {
    const stale = { ...pendingOf(), createdAt: Date.now() - 7 * 60 * 60 * 1000 };
    savePendingChoice(1, stale);
    expect(loadPendingChoice(1)).toBeNull();
  });
});

describe("buildChoiceInstruction", () => {
  it("把选项原文与用户选择明确写进本轮系统说明", () => {
    const pending = pendingOf();
    const selected = resolveChoiceInput("D", pending)!;
    const note = buildChoiceInstruction(pending, selected);
    expect(note).toContain("D. 假装没听见，转身就走");
    expect(note).toContain("用户本轮输入「D」");
    expect(note).toContain("不要询问用户是什么意思");
  });
});
