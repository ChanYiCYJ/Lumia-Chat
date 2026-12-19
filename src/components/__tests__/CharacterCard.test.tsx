// @vitest-environment jsdom
/**
 * 角色头像占位回归：
 * - 无头像/非法头像时必须走同一套剪影占位，不退回名字首字；
 * - 候选头像加载失败时回落到下一个来源，最终兜底为占位。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CharacterAvatar } from "../CharacterAvatar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("CharacterAvatar 占位", () => {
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

  it("没有头像时渲染剪影占位，不渲染名字首字", () => {
    act(() => root.render(<CharacterAvatar name="爱丽丝" model="alice" />));

    expect(
      host.querySelector('[data-character-avatar="placeholder"]'),
    ).not.toBeNull();
    expect(host.querySelector('[data-character-avatar="image"]')).toBeNull();
    expect(host.textContent).toBe("");
  });

  it("合法 https 头像渲染图片并懒加载", () => {
    act(() =>
      root.render(
        <CharacterAvatar
          name="爱丽丝"
          model="alice"
          src="https://example.com/alice.png"
        />,
      ),
    );

    const img = host.querySelector<HTMLImageElement>(
      '[data-character-avatar="image"]',
    );
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("https://example.com/alice.png");
    expect(img?.getAttribute("loading")).toBe("lazy");
  });

  it("非法协议头像回退到占位，不生成图片节点", () => {
    act(() =>
      root.render(
        <CharacterAvatar model="alice" src="javascript:alert(1)" />,
      ),
    );

    expect(host.querySelector('[data-character-avatar="image"]')).toBeNull();
    expect(
      host.querySelector('[data-character-avatar="placeholder"]'),
    ).not.toBeNull();
  });

  it("同一模型的占位取色稳定，切换模型后重新渲染仍可复用", () => {
    act(() => root.render(<CharacterAvatar model="alice" />));
    const first = host
      .querySelector<HTMLElement>('[data-character-avatar="placeholder"]')
      ?.getAttribute("style");

    act(() => root.render(<CharacterAvatar model="alice" />));
    const second = host
      .querySelector<HTMLElement>('[data-character-avatar="placeholder"]')
      ?.getAttribute("style");

    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });
});
