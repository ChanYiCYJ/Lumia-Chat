// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  GENUI_COMPONENT_NAMES,
  genuiLibrary,
  ReviewAnkiCardAction,
  SaveAnkiCardsAction,
} from "../genui/library";

describe("生成式 UI 白名单库", () => {
  it("复用 OpenUI 官方组件能力", () => {
    for (const name of [
      "Col",
      "Row",
      "Card",
      "Chart",
      "Table",
      "Form",
      "Slider",
      "DatePicker",
      "Flashcard",
      "Markdown",
    ]) {
      expect(GENUI_COMPONENT_NAMES).toContain(name);
    }
  });

  it("移除可执行任意脚本的 HtmlView", () => {
    expect(GENUI_COMPONENT_NAMES).not.toContain("HtmlView");
  });

  it("注册 LumiaChat 专属动作", () => {
    const actions = Object.keys(genuiLibrary.actions || {});
    expect(actions).toContain(SaveAnkiCardsAction.name);
    expect(actions).toContain(ReviewAnkiCardAction.name);
    expect(actions).toContain("OpenLearningMaterial");
  });

  it("保存动作的参数校验拒绝空卡片与非法评分", () => {
    expect(
      SaveAnkiCardsAction.params.safeParse({ subject: "数据结构", cards: [] })
        .success,
    ).toBe(false);
    expect(
      SaveAnkiCardsAction.params.safeParse({
        subject: "数据结构",
        cards: [{ front: "问题", back: "答案" }],
      }).success,
    ).toBe(true);
    expect(
      ReviewAnkiCardAction.params.safeParse({ grade: "perfect" }).success,
    ).toBe(false);
    expect(ReviewAnkiCardAction.params.safeParse({ grade: "good" }).success).toBe(
      true,
    );
  });
});
