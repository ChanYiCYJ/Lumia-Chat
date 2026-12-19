// @vitest-environment jsdom
/**
 * 聊天页紧凑角色卡片与头像占位回归：
 * - 无头像/非法头像时必须走同一套剪影占位，不退回名字首字；
 * - 卡片必须显示真实角色名与状态，点击只触发一次打开选择面板。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterAvatar } from "../CharacterAvatar";
import { Live2DCharacterCard } from "../Live2DCharacterCard";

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

describe("Live2DCharacterCard", () => {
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

  it("显示角色名与状态，点击打开角色选择", () => {
    const onOpen = vi.fn();
    act(() =>
      root.render(
        <Live2DCharacterCard
          name="爱丽丝"
          model="alice"
          statusLabel="使用中"
          statusTone="accent"
          onOpen={onOpen}
        />,
      ),
    );

    expect(host.textContent).toContain("爱丽丝");
    expect(host.textContent).toContain("使用中");
    act(() => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="live2d-character-card"]')
        ?.click();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("缺少头像时卡片内部使用占位而不是破图", () => {
    act(() =>
      root.render(
        <Live2DCharacterCard
          name="爱丽丝"
          model="alice"
          statusLabel="使用中"
          statusTone="accent"
          onOpen={() => {}}
        />,
      ),
    );

    expect(
      host.querySelector('[data-character-avatar="placeholder"]'),
    ).not.toBeNull();
    expect(host.querySelector("img")).toBeNull();
  });

  it("没有 detail 时 title 由角色名与状态组成", () => {
    act(() =>
      root.render(
        <Live2DCharacterCard
          name="爱丽丝"
          model="alice"
          statusLabel="使用中"
          statusTone="accent"
          onOpen={() => {}}
        />,
      ),
    );

    expect(
      host
        .querySelector('[data-testid="live2d-character-card"]')
        ?.getAttribute("title"),
    ).toBe("爱丽丝 · 使用中 · 点击切换角色");
  });

  it("有 detail 时用失败原因作为 title，并保留 warning 状态色", () => {
    act(() =>
      root.render(
        <Live2DCharacterCard
          name="爱丽丝"
          model="alice"
          statusLabel="角色预览不可用"
          statusTone="warning"
          detail="模型资源加载失败"
          onOpen={() => {}}
        />,
      ),
    );

    const card = host.querySelector('[data-testid="live2d-character-card"]');
    expect(card?.getAttribute("title")).toBe("模型资源加载失败");
    const status = host.querySelector(".text-warning-strong");
    expect(status?.textContent).toBe("角色预览不可用");
  });
});
