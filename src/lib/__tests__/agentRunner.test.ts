/**
 * runAgentTurn 端到端：模型发起原生工具调用 → 工具执行（写入产物）→ 二次往返给出正文。
 * 这一层验证 pi-agent-core 的 Agent 循环与自写 streamFn 的接线（不依赖真实网络）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { runAgentTurn } from "../agent/piRunner";
import { listArtifacts } from "../artifacts";
import type { AIChatConfig } from "../types";

const cfg: AIChatConfig = {
  endpoint: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "deepseek-v4-flash",
  botName: "测试",
  systemPrompt: "你是助手",
};

function sse(chunks: string[]): Response {
  const body =
    chunks.map((c) => `data: ${c}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("runAgentTurn 工具循环", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("工具调用 → 写入产物 → 二次往返返回正文", async () => {
    const fetchMock = vi
      .fn()
      // 第一轮：模型要求写产物
      .mockResolvedValueOnce(
        sse([
          '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"write_artifact","arguments":"{\\"kind\\":\\"note\\",\\"title\\":\\"周报\\","}}]}}]}',
          '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"content\\":\\"# 周报\\\\n本周完成 A、B\\"}"}}]}}]}',
          '{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        ]),
      )
      // 第二轮：模型基于工具结果给出正文
      .mockResolvedValueOnce(
        sse([
          '{"choices":[{"delta":{"content":"已经"}}]}',
          '{"choices":[{"delta":{"content":"写好了。"}}]}',
          '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const onToolStart = vi.fn();
    const onToolEnd = vi.fn();
    const onArtifact = vi.fn();
    const onAgentStart = vi.fn();
    const onTurnStart = vi.fn();
    const onAssistantMessageStart = vi.fn();
    const onThinkingStart = vi.fn();
    const onStreamStart = vi.fn();
    const tokens: string[] = [];

    const res = await runAgentTurn({
      cfg,
      systemPrompt: "你是助手",
      history: [],
      userText: "帮我写一份周报",
      signal: new AbortController().signal,
      toolContext: {
        pageId: 9,
        sessionId: "s-run",
      },
      onToken: (text) => tokens.push(text),
      onAgentStart,
      onTurnStart,
      onAssistantMessageStart,
      onThinkingStart,
      onStreamStart,
      onToolStart,
      onToolEnd,
      onArtifact,
    });

    // 两次模型往返
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 生命周期信号：agent/turn/message 开始不再依赖首个正文增量
    expect(onAgentStart).toHaveBeenCalledTimes(1);
    expect(onTurnStart.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(onAssistantMessageStart).toHaveBeenCalledTimes(2);
    // 第一轮只有 tool_calls，没有正文；第二轮才有 text_start
    expect(onThinkingStart).not.toHaveBeenCalled();
    expect(onStreamStart).toHaveBeenCalledTimes(1);
    // 工具事件
    expect(onToolStart).toHaveBeenCalledTimes(1);
    expect(onToolStart.mock.calls[0][0].toolName).toBe("write_artifact");
    expect(onToolEnd).toHaveBeenCalledTimes(1);
    expect(onToolEnd.mock.calls[0][0].isError).toBe(false);
    // 产物落库 + 回调
    expect(onArtifact).toHaveBeenCalledTimes(1);
    const artifacts = listArtifacts(9, "s-run");
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].title).toBe("周报");
    expect(artifacts[0].content).toContain("本周完成");
    // 最终正文与结果
    expect(res.content).toContain("已经写好了");
    expect(res.toolsUnsupported).toBe(false);
    expect(res.aborted).toBe(false);
    expect(res.turns).toBeGreaterThanOrEqual(2);
    expect(res.toolCalls).toBe(1);
    expect(tokens.length).toBeGreaterThan(0);
  });

  it("转发 agent/turn/message/thinking_start/text_start 生命周期", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        sse([
          '{"choices":[{"delta":{"reasoning_content":"先想一下"}}]}',
          '{"choices":[{"delta":{"content":"答案"}}]}',
          '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
        ]),
      ),
    );

    const order: string[] = [];
    await runAgentTurn({
      cfg,
      systemPrompt: "你是助手",
      history: [],
      userText: "你好",
      signal: new AbortController().signal,
      toolContext: { pageId: 9, sessionId: "s-start" },
      onAgentStart: () => order.push("agent_start"),
      onTurnStart: () => order.push("turn_start"),
      onAssistantMessageStart: () => order.push("message_start"),
      onThinkingStart: () => order.push("thinking_start"),
      onThinking: () => order.push("thinking_delta"),
      onStreamStart: () => order.push("text_start"),
      onToken: () => order.push("text_delta"),
    });

    expect(order[0]).toBe("agent_start");
    expect(order).toContain("turn_start");
    expect(order).toContain("message_start");
    expect(order.indexOf("thinking_start")).toBeGreaterThan(-1);
    expect(order.indexOf("thinking_start")).toBeLessThan(
      order.indexOf("thinking_delta"),
    );
    expect(order.indexOf("text_start")).toBeGreaterThan(-1);
    expect(order.indexOf("text_start")).toBeLessThan(
      order.indexOf("text_delta"),
    );
  });

  it("模型不支持 tools 时回传 toolsUnsupported 供调用方回退", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "tools are not supported" }), {
            status: 400,
          }),
      ),
    );

    const res = await runAgentTurn({
      cfg,
      systemPrompt: "你是助手",
      history: [],
      userText: "你好",
      signal: new AbortController().signal,
      toolContext: {
        pageId: 9,
        sessionId: "s-run",
      },
    });

    expect(res.toolsUnsupported).toBe(true);
    expect(res.content).toBe("");
    expect(listArtifacts(9, "s-run")).toHaveLength(0);
  });

  it("启动前已 abort 时直接返回 aborted", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    const res = await runAgentTurn({
      cfg,
      systemPrompt: "你是助手",
      history: [],
      userText: "你好",
      signal: controller.signal,
      toolContext: {
        pageId: 9,
        sessionId: "s-run",
      },
    });

    expect(res.aborted).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("超长历史裁剪时保留 system 指令与当前问题，并回传上下文 trace", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse([
        '{"choices":[{"delta":{"content":"好"}}]}',
        '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const history = Array.from({ length: 20 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `第${i}段历史` + "x".repeat(2_000),
    }));

    const res = await runAgentTurn({
      cfg,
      systemPrompt: "你是助手，必须遵守系统指令",
      history,
      userText: "现在这个问题最重要",
      signal: new AbortController().signal,
      toolContext: { pageId: 9, sessionId: "s-run" },
      contextMaxChars: 3_000,
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as { body: string }).body,
    ) as {
      messages: { role: string; content: string | { text?: string }[] }[];
    };
    const textOf = (value: string | { text?: string }[]) =>
      typeof value === "string"
        ? value
        : value.map((part) => part.text || "").join("");
    // 系统指令（含裁剪摘要）仍在最前面
    expect(body.messages[0].role).toBe("system");
    const systemText = textOf(body.messages[0].content);
    expect(systemText).toContain("你是助手");
    expect(systemText).toContain("上下文裁剪");
    // 当前问题一定保留
    const last = body.messages[body.messages.length - 1];
    expect(last.role).toBe("user");
    const lastText = textOf(last.content);
    expect(lastText).toContain("现在这个问题最重要");
    // 早期原文不再整段出现（被摘要替代，不是静默丢弃）
    expect(lastText.length).toBeLessThan(2_000);
    // trace 可观测
    expect(res.contextTrace.requests).toBeGreaterThanOrEqual(1);
    expect(res.contextTrace.truncated).toBe(true);
    expect(res.contextTrace.droppedMessages).toBeGreaterThan(0);
  });

  it("连续同角色历史会被合并，避免 provider 拒绝非交替 transcript", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sse([
        '{"choices":[{"delta":{"content":"在"}}]}',
        '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runAgentTurn({
      cfg,
      systemPrompt: "你是助手",
      history: [
        { role: "user", content: "上一轮失败的问题" },
        // 失败后用户重新输入：历史里出现连续 user
        { role: "user", content: "重新问一次" },
        { role: "assistant", content: "上一次的回答" },
      ],
      userText: "当前问题",
      signal: new AbortController().signal,
      toolContext: { pageId: 9, sessionId: "s-run" },
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as { body: string }).body,
    ) as {
      messages: { role: string; content: string | { text?: string }[] }[];
    };
    const roles = body.messages.map((m) => m.role);
    for (let i = 1; i < roles.length; i += 1) {
      if (roles[i] === "user") expect(roles[i - 1]).not.toBe("user");
    }
    const merged = body.messages.some((m) =>
      (typeof m.content === "string"
        ? m.content
        : m.content.map((part) => part.text || "").join("")
      ).includes("重新问一次"),
    );
    expect(merged).toBe(true);
  });
});
