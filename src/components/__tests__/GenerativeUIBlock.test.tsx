// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenerativeUIBlock } from "../GenerativeUIBlock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const PROGRAM = `root = Card([
  Title("学习计划"),
  Text("今天复习链表"),
  Button("打开资料", @OpenLearningMaterial("数据结构"))
])`;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // jsdom 未实现 ResizeObserver：OpenUI 的响应式组件需要它
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
  }
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount(onAction = vi.fn()) {
  await act(async () => {
    root.render(
      <GenerativeUIBlock
        code={PROGRAM}
        conversationId={1}
        messageKey="m1-0"
        onAction={onAction}
      />,
    );
  });
  // Renderer 内部解析是同步的，但组件可能延后一帧挂载
  await act(async () => {
    await Promise.resolve();
  });
  return onAction;
}

describe("GenerativeUIBlock", () => {
  it("用白名单组件渲染出真实界面，而不是展示代码", async () => {
    await mount();
    expect(container.textContent).toContain("学习计划");
    expect(container.textContent).toContain("今天复习链表");
    expect(container.textContent).not.toContain("root = Card");
    expect(container.querySelector("[data-genui-message='m1-0']")).toBeTruthy();
  });

  it("按钮动作回传给 AIChat（真实动作名与参数）", async () => {
    const onAction = await mount();
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("打开资料"),
    );
    expect(button).toBeTruthy();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    const event = onAction.mock.calls[0][0];
    expect(event.type).toBe("OpenLearningMaterial");
    expect(event.params).toMatchObject({ subject: "数据结构" });
  });

  it("图表与表格组件能真实渲染结构化数据", async () => {
    await act(async () => {
      root.render(
        <GenerativeUIBlock
          code={`root = Col([
  Title("成绩"),
  Table(["科目", "分数"], [["数学", 90], ["英语", 85]]),
  Chart("bar", [{"x": "数学", "y": 90}, {"x": "英语", "y": 85}], "x", ["y"])
])`}
          conversationId={1}
          messageKey="table-0"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toContain("科目");
    expect(container.textContent).toContain("数学");
    expect(container.textContent).toContain("90");
    expect(container.querySelector("svg")).toBeTruthy();
  });

  it("损坏的程序降级为提示，不抛出、不影响页面", async () => {
    await act(async () => {
      root.render(
        <GenerativeUIBlock
          code="root = NotAComponent([)"
          conversationId={1}
          messageKey="bad-0"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent || "").not.toContain("NotAComponent([)]");
  });
});
