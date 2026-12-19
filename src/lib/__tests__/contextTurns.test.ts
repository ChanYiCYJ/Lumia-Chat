// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearTurns,
  completeTurn,
  createTurn,
  loadRecentTurns,
  newId,
} from "../context/turns";

beforeEach(() => {
  localStorage.clear();
});

describe("newId", () => {
  it("同毫秒内多次生成不重复，且带前缀", () => {
    const ids = Array.from({ length: 500 }, () => newId("msg"));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("msg_"))).toBe(true);
  });
});

describe("turn 记录", () => {
  it("创建时立即落盘，结束时补齐助手消息与 runId", () => {
    const turn = createTurn(1, { userMessageId: "msg_u1" });
    expect(turn.turnId).toMatch(/^turn_/);
    const [stored] = loadRecentTurns(1);
    expect(stored.turnId).toBe(turn.turnId);
    expect(stored.userMessageId).toBe("msg_u1");
    expect(stored.endedAt).toBeUndefined();

    const done = completeTurn(turn, {
      assistantMessageId: "msg_a1",
      runId: "run_1",
      contextTrace: { kept: 6, droppedRoles: ["user"] },
    });
    expect(done.endedAt).toBeTypeOf("number");

    const [after] = loadRecentTurns(1);
    expect(after.assistantMessageId).toBe("msg_a1");
    expect(after.runId).toBe("run_1");
    expect(after.contextTrace?.kept).toBe(6);
  });

  it("按发生顺序返回，且同一 turnId 不重复追加", () => {
    const first = createTurn(1, { userMessageId: "u1" });
    const second = createTurn(1, { userMessageId: "u2" });
    completeTurn(first, { assistantMessageId: "a1" });
    completeTurn(second, { assistantMessageId: "a2" });
    const turns = loadRecentTurns(1);
    expect(turns).toHaveLength(2);
    expect(turns.map((turn) => turn.turnId)).toEqual([
      first.turnId,
      second.turnId,
    ]);
  });

  it("会话之间互不影响", () => {
    createTurn(1, { userMessageId: "u1" });
    expect(loadRecentTurns(2)).toEqual([]);
  });

  it("同一页面下的不同 session 分桶，轮次不串", () => {
    const a = createTurn(1, { userMessageId: "ua", sessionId: "sA" });
    const b = createTurn(1, { userMessageId: "ub", sessionId: "sB" });
    completeTurn(a, { assistantMessageId: "aa" });
    completeTurn(b, { assistantMessageId: "ab" });
    const turnsA = loadRecentTurns(1, 20, "sA");
    const turnsB = loadRecentTurns(1, 20, "sB");
    expect(turnsA.map((turn) => turn.userMessageId)).toEqual(["ua"]);
    expect(turnsB.map((turn) => turn.userMessageId)).toEqual(["ub"]);
    // 未指定 session 的旧 key 不受影响
    expect(loadRecentTurns(1)).toEqual([]);
    clearTurns(1, "sA");
    expect(loadRecentTurns(1, 20, "sA")).toEqual([]);
    expect(loadRecentTurns(1, 20, "sB")).toHaveLength(1);
  });

  it("日志有上限，只保留最近 50 轮", () => {
    for (let i = 0; i < 60; i += 1) {
      createTurn(1, { userMessageId: `u${i}` });
    }
    const turns = loadRecentTurns(1, 100);
    expect(turns).toHaveLength(50);
    expect(turns[turns.length - 1].userMessageId).toBe("u59");
  });

  it("clearTurns 清空当前会话日志", () => {
    createTurn(1, { userMessageId: "u1" });
    clearTurns(1);
    expect(loadRecentTurns(1)).toEqual([]);
  });
});
