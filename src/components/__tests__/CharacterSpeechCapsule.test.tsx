// @vitest-environment jsdom
/**
 * AI 说话胶囊：流式填充、长度自适应入口、展开/复制、结束保持可见。
 * 位置与最大宽度由头部锚点父组件传入，本组件只保证内容与交互。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterSpeechCapsule } from "../CharacterSpeechCapsule";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const LONG_TEXT =
  "这是本轮 AI 的完整回复，用来验证说话胶囊在长文本下的表现：默认只展示两行，" +
  "点击展开后可以完整阅读，并且展开态仍然保留复制入口，方便把内容带到别处。" +
  "这段文字故意写得足够长，保证在无法测量布局的测试环境里也能出现展开按钮。";

describe("CharacterSpeechCapsule", () => {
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

  it("空文本不渲染，避免占位与重排", () => {
    act(() =>
      root.render(
        <CharacterSpeechCapsule text="   " maxWidth={300} />,
      ),
    );
    expect(host.innerHTML).toBe("");
  });

  it("短文本只显示正文，不出现展开/复制脚注", () => {
    act(() =>
      root.render(<CharacterSpeechCapsule text="你好呀" maxWidth={300} />),
    );
    expect(host.textContent).toBe("你好呀");
    expect(host.querySelector("button")).toBeNull();
    const capsule = host.querySelector<HTMLElement>(
      '[data-character-speech-capsule="1"]',
    );
    expect(capsule).not.toBeNull();
    // 最大宽度由头部锚点父组件按容器 75–80% 传入
    expect(capsule?.style.maxWidth).toBe("300px");
    expect(capsule?.className).toContain("w-max");
  });

  it("流式时显示光标，结束后保持可见", () => {
    act(() =>
      root.render(
        <CharacterSpeechCapsule text="正在回答" maxWidth={300} streaming />,
      ),
    );
    expect(host.textContent).toContain("正在回答");
    expect(host.textContent).toContain("▍");

    act(() =>
      root.render(
        <CharacterSpeechCapsule text="正在回答" maxWidth={300} visible />,
      ),
    );
    expect(host.textContent).toBe("正在回答");
    expect(
      host.querySelector('[data-character-speech-capsule="1"]')
        ?.getAttribute("data-visible"),
    ).toBe("1");
  });

  it("工作态淡出只改透明度，不移除内容", () => {
    act(() =>
      root.render(
        <CharacterSpeechCapsule
          text="上一轮回复"
          maxWidth={300}
          visible={false}
        />,
      ),
    );
    const capsule = host.querySelector('[data-character-speech-capsule="1"]');
    expect(capsule?.getAttribute("data-visible")).toBe("0");
    expect(host.textContent).toContain("上一轮回复");
  });

  it("长文提供展开与复制，展开后保留复制", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    act(() =>
      root.render(<CharacterSpeechCapsule text={LONG_TEXT} maxWidth={300} />),
    );

    const expand = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "展开",
    );
    expect(expand).not.toBeUndefined();
    expect(expand?.getAttribute("aria-expanded")).toBe("false");

    act(() => expand?.click());
    expect(host.textContent).toContain("收起");
    expect(
      Array.from(host.querySelectorAll("button")).some(
        (b) => b.textContent === "复制",
      ),
    ).toBe(true);

    const copy = Array.from(host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "复制回复",
    );
    await act(async () => copy?.click());
    expect(writeText).toHaveBeenCalledWith(LONG_TEXT);
    expect(host.textContent).toContain("已复制");
  });
});
