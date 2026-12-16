import { describe, expect, it } from "vitest";
import {
  describeChatError,
  pickStatus,
  stripTechnical,
} from "../chatError";

describe("pickStatus", () => {
  it("识别 HTTP 前缀、status 前缀与裸状态码", () => {
    expect(pickStatus("HTTP 401: Unauthorized")).toBe(401);
    expect(pickStatus("status: 429 too many")).toBe(429);
    expect(pickStatus("upstream returned 503")).toBe(503);
  });
  it("没有状态码时返回 undefined", () => {
    expect(pickStatus("Failed to fetch")).toBeUndefined();
  });
});

describe("stripTechnical", () => {
  it("抹掉 JSON、request_id 与 URL", () => {
    const raw =
      'HTTP 400: {"error":{"message":"bad"},"request_id":"req_123"} https://api.x.com/v1/chat 其余说明';
    const out = stripTechnical(raw);
    expect(out).not.toContain("{");
    expect(out).not.toContain("req_123");
    expect(out).not.toContain("https://");
    expect(out).toContain("其余说明");
  });
});

describe("describeChatError", () => {
  it("401/403 归为鉴权，文案不含原文 JSON", () => {
    const info = describeChatError(
      new Error('HTTP 401: {"error":{"message":"invalid api key"},"request_id":"r1"}'),
    );
    expect(info.kind).toBe("auth");
    expect(info.title).toContain("鉴权失败");
    expect(info.title).not.toContain("request_id");
  });

  it("429 归为额度", () => {
    expect(describeChatError(new Error("HTTP 429 rate limit")).kind).toBe("quota");
  });

  it("网络异常归为网络中断", () => {
    expect(describeChatError(new Error("TypeError: Failed to fetch")).kind).toBe(
      "network",
    );
  });

  it("5xx 归为服务端问题并带状态码", () => {
    const info = describeChatError(new Error("HTTP 502 Bad Gateway"));
    expect(info.kind).toBe("server");
    expect(info.title).toContain("502");
  });

  it("其它错误也绝不把 JSON 上屏", () => {
    const info = describeChatError('weird {"a":1} failure');
    expect(info.kind).toBe("other");
    expect(info.title).not.toContain("{");
  });

  it("空错误有兜底文案", () => {
    expect(describeChatError(undefined).title).toBe("本次回复没有生成");
  });
});
