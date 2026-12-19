import { describe, expect, it } from "vitest";
import {
  buildChatContext,
  CHAT_CONTEXT_BUDGET,
  normalizeChatMessages,
  type ContextMessageLike,
} from "../context/messages";

const msg = (
  role: "user" | "assistant",
  content: string,
  extra: Partial<ContextMessageLike> = {},
): ContextMessageLike => ({ role, content, ...extra });

describe("normalizeChatMessages", () => {
  it("丢弃失败消息与空消息，并合并连续同角色", () => {
    const out = normalizeChatMessages([
      msg("user", "你好"),
      msg("assistant", "在的"),
      { role: "assistant", content: "错误：请求失败", error: true },
      msg("user", "刚才那个问题再问一次"),
      msg("assistant", "   "),
    ]);
    expect(out).toHaveLength(3);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("上一轮失败后用户重新输入 → 连续 user 合并为一条，顺序不变", () => {
    const out = normalizeChatMessages([
      msg("user", "帮我查 A"),
      msg("user", "帮我查 B"),
      msg("assistant", "好的"),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].content).toBe("帮我查 A\n\n帮我查 B");
    expect(out[1].role).toBe("assistant");
  });
});

describe("buildChatContext", () => {
  it("短会话原样保留，不产生摘要", () => {
    const history = [msg("user", "嗨"), msg("assistant", "在的")];
    const { messages, summary, trace } = buildChatContext(history);
    expect(messages).toEqual(history);
    expect(summary).toBe("");
    expect(trace.truncated).toBe(false);
    expect(trace.endsWithUser).toBe(false);
  });

  it("按条数预算保留最近消息，旧消息进入摘要且不重叠", () => {
    const history = Array.from({ length: 20 }, (_, i) =>
      msg(i % 2 === 0 ? "user" : "assistant", `第${i}条`),
    );
    const { messages, summary, trace } = buildChatContext(history, {
      maxMessages: 6,
    });
    expect(messages).toHaveLength(6);
    expect(messages[messages.length - 1].content).toBe("第19条");
    expect(trace.truncated).toBe(true);
    expect(trace.dropped).toBe(14);
    expect(trace.droppedRoles).toHaveLength(14);
    // 摘要只覆盖被裁掉的 14 条，不重复保留窗口内的内容
    expect(summary).toContain("第0条");
    expect(summary).not.toContain("第19条");
  });

  it("字符预算极小时仍保留「上一条助手消息 + 当前问题」，并标记 overBudget", () => {
    const history = [
      msg("user", "模拟Gal"),
      msg("assistant", "场景……\nA. 看星星\nB. 弹吉他\nC. 沉默\nD. 离开"),
      msg("user", "D"),
    ];
    const { messages, trace } = buildChatContext(history, {
      maxChars: 1,
    });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("assistant");
    expect(messages[0].content).toContain("D. 离开");
    expect(messages[1]).toEqual({ role: "user", content: "D" });
    expect(trace.overBudget).toBe(true);
    expect(trace.endsWithUser).toBe(true);
  });

  it("摘要确定可复现：同一份快照两次构建结果一致（刷新/重试不漂移）", () => {
    const history = Array.from({ length: 40 }, (_, i) =>
      msg(i % 2 === 0 ? "user" : "assistant", `第${i}条内容`.repeat(20)),
    );
    const a = buildChatContext(history, CHAT_CONTEXT_BUDGET.fallback);
    const b = buildChatContext(history, CHAT_CONTEXT_BUDGET.fallback);
    expect(a.summary).toBe(b.summary);
    expect(a.messages).toEqual(b.messages);
  });

  it("摘要优先保留离当前问题更近的内容，并说明省略了多少条", () => {
    const history = [
      ...Array.from({ length: 30 }, (_, i) =>
        msg(i % 2 === 0 ? "user" : "assistant", `早期第${i}条`.repeat(30)),
      ),
      msg("user", "当前问题"),
    ];
    const { summary } = buildChatContext(history, {
      maxMessages: 2,
      maxSummaryChars: 200,
    });
    // 最近的早期内容（第28条）优先保留，更早的以计数说明
    expect(summary).toContain("早期第28条");
    expect(summary).toMatch(/未展开/);
  });

  it("只使用传入的消息快照：其他会话的内容不会出现", () => {
    const sessionA = [msg("user", "会话A的问题"), msg("assistant", "会话A的回答")];
    const sessionB = [msg("user", "会话B的问题")];
    const a = buildChatContext(sessionA);
    const b = buildChatContext(sessionB);
    expect(a.summary).toBe("");
    expect(b.summary).toBe("");
    expect(JSON.stringify(b)).not.toContain("会话A");
  });
});
