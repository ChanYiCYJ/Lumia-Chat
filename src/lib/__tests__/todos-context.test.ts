import { describe, it, expect, beforeEach } from "vitest";
import {
  addTodo,
  clearDone,
  formatTodos,
  loadTodos,
  removeTodo,
  todoStats,
  toggleTodo,
} from "../todos";
import { fitMessages, estimateTokens, messagesChars } from "../contextMode";
import { createAgentTools } from "../agent/plugins";

const ctx = {
  pageId: 3,
  sessionId: "todo-s",
  mode: "auto" as const,
  webEnabled: true,
};

function tool(name: string) {
  const found = createAgentTools(ctx).find((t) => t.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

const text = (res: { content: unknown[] }) =>
  (res.content[0] as { text: string }).text;

describe("待办（rpiv-todo）", () => {
  beforeEach(() => localStorage.clear());

  it("新增 / 勾选 / 删除 / 清理已完成", () => {
    const a = addTodo("写周报", { priority: 1 });
    const b = addTodo("   ", {});
    expect(a).toBeTruthy();
    expect(b).toBeNull();
    expect(todoStats().open).toBe(1);

    toggleTodo(a!.id, true);
    expect(todoStats()).toMatchObject({ total: 1, open: 0, done: 1 });
    expect(clearDone()).toBe(1);
    expect(loadTodos()).toHaveLength(0);

    const c = addTodo("回邮件")!;
    expect(removeTodo(c.id)).toBe(true);
    expect(removeTodo(c.id)).toBe(false);
  });

  it("逾期统计与清单文本", () => {
    const now = Date.now();
    addTodo("逾期项", { due: now - 86_400_000 });
    addTodo("未来项", { due: now + 86_400_000 });
    const s = todoStats(now);
    expect(s.overdue).toBe(1);
    const t = formatTodos(loadTodos(), now);
    expect(t).toContain("已逾期");
    expect(t).toContain("逾期项");
  });

  it("插件工具：add → list → done", async () => {
    const added = await tool("todo_add").execute("1", {
      text: "整理插件文档",
      priority: 1,
    });
    expect(text(added)).toContain("剩余 1 项");
    const listed = await tool("todo_list").execute("2", {});
    expect(text(listed)).toContain("整理插件文档");
    const id = /id: (t[a-z0-9]+)/.exec(text(listed))?.[1];
    expect(id).toBeTruthy();
    const done = await tool("todo_done").execute("3", { id, done: true });
    expect(text(done)).toContain("已完成");
    expect(todoStats().open).toBe(0);
  });
});

describe("context-mode", () => {
  const msg = (role: string, content: string) => ({ role, content });

  it("预算足够时原样返回", () => {
    const list = [
      msg("system", "S"),
      msg("user", "hi"),
      msg("assistant", "yo"),
    ];
    expect(fitMessages(list, 1000)).toBe(list);
  });

  it("超预算时从早期裁剪，保留 system 与最近消息 + 摘要标记", () => {
    const list = [
      msg("system", "S"),
      msg("user", "u1" + "x".repeat(500)),
      msg("assistant", "a1" + "x".repeat(500)),
      msg("user", "u2"),
      msg("assistant", "a2"),
    ];
    const out = fitMessages(list, 700);
    expect(out.length).toBeLessThanOrEqual(list.length);
    expect(out[0].content).toBe("S");
    expect(out[1].role).toBe("system");
    expect(String(out[1].content)).toContain("上下文裁剪");
    expect(out.at(-1)?.content).toBe("a2");
    // 最早的消息被丢弃，但内容要点进入摘要（不是静默丢弃）
    expect(out.some((m) => String(m.content).startsWith("u1"))).toBe(false);
    expect(String(out[1].content)).toContain("问：u1");
  });

  it("中途注入的 system 指令（如收尾提示）一定保留", () => {
    const list = [
      msg("system", "主提示词"),
      msg("user", "u" + "x".repeat(400)),
      msg("assistant", "a" + "x".repeat(400)),
      msg("system", "【收尾】请直接给出最终回答"),
      msg("user", "当前问题"),
    ];
    const out = fitMessages(list, 500);
    const systems = out.filter((m) => m.role === "system");
    expect(systems.some((m) => m.content === "主提示词")).toBe(true);
    expect(
      systems.some((m) => String(m.content).startsWith("【收尾】")),
    ).toBe(true);
    expect(out.at(-1)?.content).toBe("当前问题");
  });

  it("toolResult 与发起它的 assistant 同生共死；孤儿 toolResult 被丢弃", () => {
    const list = [
      msg("system", "S"),
      // 早期的完整工具单元：超预算后应整体丢弃（含 toolResult）
      msg("assistant", "调用工具" + "x".repeat(400)),
      msg("toolResult", "工具结果" + "y".repeat(400)),
      // 孤儿 toolResult：没有对应 tool_call，provider 会拒绝
      msg("toolResult", "孤儿结果"),
      msg("user", "当前问题"),
    ];
    const out = fitMessages(list, 500);
    const roles = out.map((m) => m.role);
    // 最近一段保留：当前问题
    expect(out.at(-1)?.content).toBe("当前问题");
    // 没有任何 toolResult 缺少同单元的 assistant
    out.forEach((m, index) => {
      if (m.role !== "toolResult") return;
      expect(out[index - 1]?.role).toBe("assistant");
    });
    // 早期单元整体被裁 + 摘要里说明工具结果已省略
    expect(roles).not.toContain("toolResult");
    const marker = out.find(
      (m) => m.role === "system" && String(m.content).includes("上下文裁剪"),
    );
    expect(String(marker?.content)).toContain("工具结果已省略");
  });

  it("保留完整的 assistant + toolResult 单元（最近一段）", () => {
    const list = [
      msg("system", "S"),
      msg("user", "u".repeat(300)),
      msg("assistant", "调用工具"),
      msg("toolResult", "结果".repeat(100)),
    ];
    const out = fitMessages(list, 400);
    expect(out.at(-1)?.role).toBe("toolResult");
    expect(out.at(-2)?.role).toBe("assistant");
  });

  it("通过 trace 回传裁剪计数（供日志/轮次记录）", () => {
    const list = [
      msg("system", "S"),
      msg("user", "u" + "x".repeat(600)),
      msg("assistant", "a" + "x".repeat(600)),
      msg("user", "当前问题"),
    ];
    let trace: { dropped: number; truncated: boolean; kept: number } | null =
      null;
    fitMessages(list, 300, Date.now(), (result) => {
      trace = result;
    });
    expect(trace).not.toBeNull();
    expect(trace!.truncated).toBe(true);
    expect(trace!.dropped).toBe(2);
    expect(trace!.kept).toBeGreaterThanOrEqual(2);
  });

  it("token 估算与字符统计", () => {
    expect(estimateTokens("你好world")).toBe(2 + 2); // 2 CJK + ceil(5/4)
    expect(messagesChars([msg("user", "abc")])).toBe(3);
  });
});
