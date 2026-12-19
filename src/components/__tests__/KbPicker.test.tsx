// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KbPicker } from "../KbPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

vi.mock("../../lib/kb", () => ({
  loadKbEntries: () => [
    { id: "a", name: "React 笔记", content: "组件与状态", createdAt: 1 },
    { id: "b", name: "英语单词", content: " vocabulary ", createdAt: 2 },
  ],
  buildKbTreeRows: (entries: { id: string; name: string }[]) =>
    entries.map((entry) => ({ entry, depth: 0 })),
}));

function mockViewport(mobile: boolean): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: mobile ? 390 : 1280,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 767px)" ? mobile : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

function buttonWithText(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button as HTMLButtonElement;
}

describe("KbPicker 响应式面板", () => {
  let host: HTMLDivElement;
  let root: Root;
  let anchor: HTMLButtonElement;
  let anchorRef: React.RefObject<HTMLButtonElement | null>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    anchor = document.createElement("button");
    document.body.appendChild(anchor);
    anchorRef = { current: anchor };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
    document.body.style.overflow = "";
    vi.restoreAllMocks();
  });

  it("手机使用底部抽屉，搜索与多选正常，底栏固定且锁定背景滚动", () => {
    mockViewport(true);
    const onToggle = vi.fn();
    act(() => {
      root.render(
        <KbPicker
          selected={["a"]}
          onToggle={onToggle}
          anchorRef={anchorRef}
          onClose={() => {}}
        />,
      );
    });

    const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
    // 圆角走 Tone 的 xl 档（移动端 Sheet），不再写死像素值
    expect(dialog.className).toContain("rounded-t-[var(--tone-radius-xl)]");
    expect(dialog.style.maxHeight).toBe("560px");
    expect(dialog.textContent).toContain("已选 1");
    expect(document.body.style.overflow).toBe("hidden");
    expect(buttonWithText("React 笔记").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(document.querySelector(".overscroll-contain")).not.toBeNull();
    expect(buttonWithText("完成")).toBeTruthy();

    act(() => buttonWithText("英语单词").click());
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "b",
        title: "英语单词",
        content: " vocabulary ",
      }),
    );

    const input = document.querySelector<HTMLInputElement>(
      "input[aria-label='搜索知识库条目']",
    )!;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setValue.call(input, "不存在");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("未找到匹配条目");
  });

  it("桌面保留锚定浮层并限制最大高度，不锁定页面滚动", () => {
    mockViewport(false);
    anchor.getBoundingClientRect = () =>
      ({
        left: 40,
        top: 600,
        right: 76,
        bottom: 636,
        width: 36,
        height: 36,
        x: 40,
        y: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    act(() => {
      root.render(
        <KbPicker
          selected={[]}
          onToggle={() => {}}
          anchorRef={anchorRef}
          onClose={() => {}}
        />,
      );
    });

    const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
    expect(dialog.className).toContain("rounded-card");
    expect(dialog.style.left).toBe("40px");
    expect(dialog.style.maxHeight).toBe("520px");
    expect(document.body.style.overflow).not.toBe("hidden");
    expect(dialog.textContent).toContain("尚未选择条目");
    expect(document.querySelector(".overscroll-contain")).not.toBeNull();
  });
});
