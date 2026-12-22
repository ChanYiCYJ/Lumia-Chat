// @vitest-environment jsdom
/**
 * Live2D 对话页胶囊 UI：
 * - 思考胶囊只读交互状态机快照，不在组件里推断关键词或时间；
 * - 头顶只有思考胶囊（语音开关胶囊已移除），说话胶囊在头部锚点下方；
 * - 胶囊挂在角色头部锚点上，不覆盖角色主体。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHARACTER_HEAD_ANCHOR,
  Live2DInteractionCapsules,
  interactionStatusLabel,
  type CapsuleSnapshot,
} from "../Live2DInteractionCapsules";
import type { CharacterInteractionState } from "../../lib/character/interaction";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function snapshot(
  state: CharacterInteractionState,
  extra: Partial<CapsuleSnapshot> = {},
): CapsuleSnapshot {
  return {
    state,
    lastToolName: null,
    active: {
      total: 0,
      webSearch: 0,
      knowledgeRetrieval: 0,
      tool: 0,
    },
    ...extra,
  };
}

describe("interactionStatusLabel：状态 → 胶囊文案", () => {
  it("覆盖全部交互状态", () => {
    expect(interactionStatusLabel(snapshot("listening"))).toBe(
      "已收到，正在准备…",
    );
    expect(interactionStatusLabel(snapshot("thinking"))).toBe("正在思考…");
    expect(interactionStatusLabel(snapshot("searching"))).toBe(
      "正在联网搜索…",
    );
    expect(interactionStatusLabel(snapshot("retrieving"))).toBe(
      "正在检索知识库…",
    );
    expect(interactionStatusLabel(snapshot("tool_executing"))).toBe(
      "正在执行工具…",
    );
    expect(interactionStatusLabel(snapshot("speaking"))).toBe("正在回复…");
    expect(interactionStatusLabel(snapshot("error"))).toBe("这次没有完成");
  });

  it("idle / success 不展示，避免成功态长期挂在角色脸上", () => {
    expect(interactionStatusLabel(snapshot("idle"))).toBeNull();
    expect(interactionStatusLabel(snapshot("success"))).toBeNull();
  });

  it("并发联网搜索时显示数量", () => {
    expect(
      interactionStatusLabel(
        snapshot("searching", {
          active: {
            total: 2,
            webSearch: 2,
            knowledgeRetrieval: 0,
            tool: 0,
          },
        }),
      ),
    ).toBe("正在联网搜索 · 2");
  });
});

describe("Live2DInteractionCapsules 渲染", () => {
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

  it("挂在角色头部锚点，idle 时不显示状态胶囊", () => {
    act(() =>
      root.render(
        <Live2DInteractionCapsules snapshot={snapshot("idle")} />,
      ),
    );

    const anchor = host.querySelector(
      `[data-character-head-anchor="${CHARACTER_HEAD_ANCHOR}"]`,
    );
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("data-head-anchor-basis")).toBe("fallback");
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).toBe("");
  });

  it("思考态显示状态胶囊，并把真实状态写进 data 属性", () => {
    act(() =>
      root.render(
        <Live2DInteractionCapsules
          snapshot={snapshot("searching", {
            active: {
              total: 1,
              webSearch: 1,
              knowledgeRetrieval: 0,
              tool: 0,
            },
          })}
        />,
      ),
    );

    const status = host.querySelector('[role="status"]');
    expect(status?.getAttribute("data-interaction-state")).toBe("searching");
    expect(status?.textContent).toBe("正在联网搜索…");
    expect(status?.getAttribute("aria-live")).toBe("polite");
  });

  it("工具执行态把工具名放在 title 里便于排查，文案保持产品语言", () => {
    act(() =>
      root.render(
        <Live2DInteractionCapsules
          snapshot={snapshot("tool_executing", {
            lastToolName: "study_quiz_generate",
            active: {
              total: 1,
              webSearch: 0,
              knowledgeRetrieval: 0,
              tool: 1,
            },
          })}
        />,
      ),
    );

    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe("正在执行工具…");
    expect(status?.getAttribute("title")).toBe("study_quiz_generate");
  });

  it("失败态用警告色文案，不显示加载圈", () => {
    act(() =>
      root.render(
        <Live2DInteractionCapsules snapshot={snapshot("error")} />,
      ),
    );

    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe("这次没有完成");
    expect(status?.querySelector(".animate-spin")).toBeNull();
  });

  it("头顶不渲染语音开关按钮，只保留状态胶囊", () => {
    act(() =>
      root.render(<Live2DInteractionCapsules snapshot={snapshot("idle")} />),
    );

    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[data-character-speech-capsule]")).toBeNull();
  });

  it("传入说话文本时在头部锚点下方渲染说话胶囊", () => {
    act(() =>
      root.render(
        <Live2DInteractionCapsules
          snapshot={snapshot("idle")}
          speechText="今天想吃点什么？"
          speechVisible
        />,
      ),
    );

    const capsule = host.querySelector("[data-character-speech-capsule]");
    expect(capsule).not.toBeNull();
    expect(capsule?.textContent).toContain("今天想吃点什么？");
  });
});
