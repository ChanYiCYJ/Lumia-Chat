import { describe, expect, it } from "vitest";
import {
  buildCharacterBindingSection,
  OUTPUT_HYGIENE_TEXT,
  personaSection,
} from "../skills/personaSkill";

describe("personaSkill · 角色身份绑定与输出边界", () => {
  it("显式注入会话角色标识与名称，并禁止在回复中出现内部信息", () => {
    const text = buildCharacterBindingSection({
      characterId: "official-001",
      characterName: "香澄",
      characterVersion: "1.2.0",
    });
    expect(text).toContain("香澄");
    expect(text).toContain("official-001");
    expect(text).toContain("仅用于系统定位");
    expect(text).toContain("不得出现在回复里");
    expect(text).toContain("不要把自己当成用户");
  });

  it("没有角色绑定时不产生空段", () => {
    expect(buildCharacterBindingSection({})).toBe("");
    expect(buildCharacterBindingSection({ characterName: "  " })).toBe("");
  });

  it("回复规范始终注入：不猜、不编造、不冒充已修复系统", () => {
    const section = personaSection({ systemPrompt: "你是助手" });
    expect(section.text).toContain(OUTPUT_HYGIENE_TEXT.trim());
    expect(section.text).toContain("不要编造");
    expect(section.text).toContain("声称自己已经修复");
    expect(section.text).toContain("你是助手");
  });

  it("role 模式：绑定段在人格设定之前（身份优先）", () => {
    const section = personaSection({
      characterId: "official-002",
      characterName: "多惠",
      lorePrompt: "你正在扮演「多惠」。",
    });
    const bindingAt = section.text.indexOf("当前角色绑定");
    const loreAt = section.text.indexOf("你正在扮演");
    expect(bindingAt).toBeGreaterThan(-1);
    expect(loreAt).toBeGreaterThan(bindingAt);
  });
});
