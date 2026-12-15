import { describe, expect, it } from "vitest";
import { buildRecentMessages, type ContextMessageLike } from "../context/messages";

const msg = (role: "user" | "assistant", content: string): ContextMessageLike => ({
  role,
  content,
});

describe("buildRecentMessages", () => {
  it("按条数预算保留最近消息，并标记裁剪", () => {
    const history = Array.from({ length: 20 }, (_, i) =>
      msg(i % 2 === 0 ? "user" : "assistant", `第${i}条`),
    );
    const { messages, trace } = buildRecentMessages(history, { maxMessages: 6 });
    expect(messages).toHaveLength(6);
    expect(messages[messages.length - 1].content).toBe("第19条");
    expect(trace.truncated).toBe(true);
    expect(trace.dropped).toBe(14);
  });

  it("字符预算极小时仍保留「上一条助手消息 + 本轮用户输入」", () => {
    const history = [
      msg("user", "模拟Gal"),
      msg("assistant", "场景……\nA. 看星星\nB. 弹吉他\nC. 沉默\nD. 离开"),
      msg("user", "D"),
    ];
    const { messages } = buildRecentMessages(history, {
      maxChars: 1,
      minMessages: 4,
    });
    // 预算再小也不能拆散「给出选项的助手消息 + 用户 D」
    expect(messages.length).toBeLessThanOrEqual(3);
    expect(messages[messages.length - 2].role).toBe("assistant");
    expect(messages[messages.length - 2].content).toContain("D. 离开");
    expect(messages[messages.length - 1]).toEqual({ role: "user", content: "D" });
  });

  it("失败消息不进入模型上下文", () => {
    const history = [
      msg("user", "你好"),
      { role: "assistant", content: "错误：请求失败", error: true },
    ];
    const { messages } = buildRecentMessages(history);
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toBe("你好");
  });

  it("条数上限内保持原顺序，窗口可从句中开始", () => {
    const history = [
      msg("user", "早期提问"),
      msg("assistant", "早期回答"),
      msg("user", "新提问"),
      msg("assistant", "新回答"),
    ];
    const { messages } = buildRecentMessages(history, { maxMessages: 3 });
    expect(messages.map((item) => item.content)).toEqual([
      "早期回答",
      "新提问",
      "新回答",
    ]);
  });

  it("历史较短时原样返回，不产生裁剪", () => {
    const history = [msg("user", "嗨"), msg("assistant", "在的")];
    const { messages, trace } = buildRecentMessages(history);
    expect(messages).toEqual(history);
    expect(trace.truncated).toBe(false);
  });
});
