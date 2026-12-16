// @vitest-environment jsdom
/**
 * 思考状态行回归：只允许出现「正在思考…」/「已思考 N 秒」，
 * 绝不把模型原始 reasoning（OOC）渲染进 DOM，也不提供展开入口。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThinkingBlock } from "../ThinkingBlock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("ThinkingBlock 只显示思考状态", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("流式中只显示「正在思考…」，没有展开按钮与正文容器", () => {
    act(() => root.render(<ThinkingBlock streaming />));

    expect(host.textContent).toBe("正在思考…");
    expect(host.querySelector('[data-state="streaming"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    // 思考现在只是状态文字：不允许任何可点击的展开/收起入口
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[aria-expanded]")).toBeNull();
    expect(host.querySelector("p")).toBeNull();
  });

  it("结束后只显示「已思考 N 秒」，不带字数与展开入口", () => {
    act(() => root.render(<ThinkingBlock durationMs={12_300} />));

    expect(host.textContent).toBe("已思考 12 秒");
    expect(host.textContent).not.toContain("字");
    expect(host.querySelector('[data-state="done"]')).not.toBeNull();
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[aria-expanded]")).toBeNull();
  });

  it("不足一秒按 1 秒显示，避免出现「已思考 0 秒」", () => {
    act(() => root.render(<ThinkingBlock durationMs={300} />));
    expect(host.textContent).toBe("已思考 1 秒");
  });

  it("既不在流式中也没有耗时时不渲染任何内容", () => {
    act(() => root.render(<ThinkingBlock />));
    expect(host.innerHTML).toBe("");
  });

  it("即使调用方误传原始思考文本，也不会出现在 DOM 中", () => {
    const raw = "SECRET_RAW_REASONING_不应出现";
    const stale = { text: raw } as unknown as { streaming?: boolean };
    act(() =>
      root.render(<ThinkingBlock streaming durationMs={4_000} {...stale} />),
    );

    expect(host.textContent).toContain("正在思考…");
    expect(host.textContent).not.toContain("SECRET_RAW_REASONING");
    expect(host.innerHTML).not.toContain("SECRET_RAW_REASONING");
  });
});
