import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ThoughtCapsule, SpeechCapsule } from "../character/CharacterCapsules";
import type { HeadAnchor } from "../../lib/live2dAnchor";

const anchor: HeadAnchor = {
  xPx: 260,
  yPx: 180,
  xRatio: 0.66,
  yRatio: 0.21,
  placement: "right",
  maxWidthPx: 110,
  fallback: false,
};

describe("ThoughtCapsule 状态文案", () => {
  const cases = [
    ["listening", "聆听中"],
    ["thinking", "思考中"],
    ["searching", "搜索中"],
    ["retrieving", "查阅知识"],
    ["tool_executing", "执行中"],
    ["success", "完成"],
  ] as const;

  for (const [state, label] of cases) {
    it(`${state} → ${label}`, () => {
      const html = renderToStaticMarkup(
        <ThoughtCapsule state={state} anchor={anchor} />,
      );
      expect(html).toContain(label);
      expect(html).toContain('role="status"');
    });
  }

  it("思考类状态显示三圆点动画", () => {
    const html = renderToStaticMarkup(
      <ThoughtCapsule state="thinking" anchor={anchor} />,
    );
    expect((html.match(/typing-dot/g) || []).length).toBe(3);
  });

  it("失败且没有错误消息时不显示加载胶囊", () => {
    const html = renderToStaticMarkup(
      <ThoughtCapsule state="error" anchor={anchor} />,
    );
    expect(html).toBe("");
  });

  it("失败有文案时显示错误与重试，不显示圆点", () => {
    const html = renderToStaticMarkup(
      <ThoughtCapsule
        state="error"
        anchor={anchor}
        errorMessage="模型鉴权失败"
        onRetry={() => {}}
      />,
    );
    expect(html).toContain("模型鉴权失败");
    expect(html).toContain("重试");
    expect(html).not.toContain("typing-dot");
  });

  it("speaking 由语音胶囊承载，思考胶囊不重复显示", () => {
    const html = renderToStaticMarkup(
      <ThoughtCapsule state="speaking" anchor={anchor} />,
    );
    expect(html).toBe("");
  });
});

describe("SpeechCapsule", () => {
  it("清理表情/动作标记后显示正文", () => {
    const html = renderToStaticMarkup(
      <SpeechCapsule
        role="assistant"
        content={"你好呀[表情:开心]\n[MOTION:smile01]"}
      />,
    );
    expect(html).toContain("你好呀");
    expect(html).not.toContain("[表情:");
    expect(html).not.toContain("[MOTION:");
  });

  it("流式时不显示复制/朗读操作，错误态提供重试", () => {
    const streaming = renderToStaticMarkup(
      <SpeechCapsule role="assistant" content="正在生成" streaming />,
    );
    expect(streaming).not.toContain("复制回复");

    const error = renderToStaticMarkup(
      <SpeechCapsule
        role="assistant"
        content="网络连接中断"
        error
        errorKind="network"
        onRetry={() => {}}
      />,
    );
    expect(error).toContain("网络连接中断");
    expect(error).toContain("重试");
    expect(error).toContain('role="alert"');
  });
});
