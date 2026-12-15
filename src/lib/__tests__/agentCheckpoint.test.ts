// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildResumeNote,
  clearCheckpoint,
  finishCheckpoint,
  loadCheckpoint,
  markStaleAsInterrupted,
  recordCheckpointStep,
  startCheckpoint,
} from "../agent/checkpoint";

beforeEach(() => {
  localStorage.clear();
  clearCheckpoint("s1");
  clearCheckpoint("s2");
});

describe("Agent checkpoint", () => {
  it("开始运行生成 runId 与 running 状态", () => {
    const cp = startCheckpoint({
      conversationId: 1,
      sessionId: "s1",
      goal: "整理知识库并写入产物",
      turnId: "turn_1",
    });
    expect(cp.runId).toMatch(/^run_/);
    expect(cp.status).toBe("running");
    expect(cp.turnId).toBe("turn_1");
    expect(loadCheckpoint("s1")?.runId).toBe(cp.runId);
  });

  it("工具步骤按顺序记录，正常完成后不再注入恢复说明", () => {
    startCheckpoint({
      conversationId: 1,
      sessionId: "s1",
      goal: "调研 DeepSeek 定价",
    });
    recordCheckpointStep("s1", {
      toolName: "web_search",
      isError: false,
      summary: "执行完成",
    });
    recordCheckpointStep("s1", {
      toolName: "kb_save",
      isError: false,
      summary: "执行完成",
    });
    const done = finishCheckpoint("s1", "completed", "已完成调研");
    expect(done?.steps).toHaveLength(2);
    expect(done?.status).toBe("completed");
    expect(buildResumeNote(done)).toBe("");
  });

  it("中断后恢复说明包含目标与已执行步骤，并提示避免重复写操作", () => {
    startCheckpoint({
      conversationId: 1,
      sessionId: "s1",
      goal: "整理本周学习计划",
    });
    recordCheckpointStep("s1", {
      toolName: "web_search",
      isError: false,
      summary: "执行完成",
    });
    recordCheckpointStep("s1", {
      toolName: "write_artifact",
      isError: false,
      summary: "执行完成",
    });
    recordCheckpointStep("s1", {
      toolName: "anki_add_cards",
      isError: true,
      summary: "执行失败",
    });
    const cp = finishCheckpoint("s1", "interrupted");
    const note = buildResumeNote(cp);
    expect(note).toContain("整理本周学习计划");
    expect(note).toContain("web_search");
    expect(note).toContain("anki_add_cards");
    expect(note).toContain("已完成 2 步");
    expect(note).toContain("失败 1 步");
    expect(note).toContain("不要重复执行已成功的写操作");
  });

  it("没有执行过工具的中断不注入恢复说明", () => {
    startCheckpoint({ conversationId: 1, sessionId: "s1", goal: "随便聊聊" });
    const cp = finishCheckpoint("s1", "interrupted");
    expect(buildResumeNote(cp)).toBe("");
  });

  it("长时间 running 视为异常退出，标记为 interrupted", () => {
    const cp = startCheckpoint({
      conversationId: 1,
      sessionId: "s1",
      goal: "长任务",
    });
    localStorage.setItem(
      "kimo_agent_checkpoint_s1",
      JSON.stringify({ ...cp, updatedAt: Date.now() - 30 * 60 * 1000 }),
    );
    const stale = markStaleAsInterrupted("s1");
    expect(stale?.status).toBe("interrupted");
    expect(loadCheckpoint("s1")?.status).toBe("interrupted");
  });

  it("未超时的 running 不会被误标为中断", () => {
    startCheckpoint({ conversationId: 1, sessionId: "s1", goal: "进行中" });
    const cp = markStaleAsInterrupted("s1");
    expect(cp?.status).toBe("running");
  });

  it("checkpoint 按会话隔离", () => {
    startCheckpoint({ conversationId: 1, sessionId: "s1", goal: "会话一" });
    expect(loadCheckpoint("s2")).toBeNull();
    recordCheckpointStep("s2", {
      toolName: "web_search",
      isError: false,
      summary: "执行完成",
    });
    expect(loadCheckpoint("s2")).toBeNull();
    expect(loadCheckpoint("s1")?.steps).toHaveLength(0);
  });

  it("步骤记录有上限，只保留最近 30 步", () => {
    startCheckpoint({ conversationId: 1, sessionId: "s1", goal: "长链路" });
    for (let i = 0; i < 40; i += 1) {
      recordCheckpointStep("s1", {
        toolName: `tool_${i}`,
        isError: false,
        summary: "执行完成",
      });
    }
    const cp = loadCheckpoint("s1");
    expect(cp?.steps.length).toBe(30);
    expect(cp?.steps[29]?.toolName).toBe("tool_39");
  });
});
