import { describe, expect, it } from "vitest";

import {
  hasLegacyCharacterData,
  migrateLegacyCharacters,
  type LegacyCharacterSnapshot,
  type OfficialRosterEntry,
} from "../character/migrate";

const ROSTER: readonly OfficialRosterEntry[] = [
  { model: "001_casual", name: "户山 香澄", band: "Poppin'Party" },
  { model: "002_casual", name: "花园 多惠", band: "Poppin'Party" },
];

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

const LORE_001 = {
  model: "001_casual",
  name: "户山 香澄",
  world: "BanG Dream! 的世界",
  personality: "元气、直率",
  tone: "明快",
  background: "Poppin'Party 主唱",
  likes: "吉他、星空",
  relations: "花园多惠是青梅竹马",
  notes: "喜欢在屋顶练习",
  searched: true,
  updatedAt: Date.parse("2026-12-01T00:00:00.000Z"),
  storageKey: "kimo_live2d_lore_001_casual",
};

function snapshot(overrides: Partial<LegacyCharacterSnapshot> = {}): LegacyCharacterSnapshot {
  return {
    lore: [],
    customModels: [],
    selectedModel: "",
    personaMode: "role",
    loreToKb: false,
    legacyKeys: [],
    ...overrides,
  };
}

describe("migrateLegacyCharacters", () => {
  it("官方角色：档案归并到 official-NNN，人格/知识/关系/默认模型齐全", () => {
    const output = migrateLegacyCharacters(snapshot({ lore: [LORE_001] }), ROSTER, NOW);
    const character = output.collection.characters.find(
      (item) => item.identity.characterId === "official-001",
    );
    expect(character).toBeDefined();
    if (!character) return;
    expect(character.identity.source).toBe("official");
    expect(character.identity.name).toBe("户山 香澄");
    expect(character.profile.series).toBe("Poppin'Party");
    expect(character.persona.world).toContain("BanG Dream");
    expect(character.persona.personality).toContain("元气");
    expect(character.persona.tone).toBe("明快");
    expect(character.knowledge.entries?.[0]?.content).toBe("喜欢在屋顶练习");
    expect(character.knowledge.verified).toBe(true);
    expect(character.relationships.note).toContain("青梅竹马");
    expect(character.relationships.items).toBeUndefined();
    expect(character.appearance.models).toHaveLength(1);
    expect(character.appearance.models[0]?.format).toBe("cubism2");
    expect(character.appearance.models[0]?.source).toEqual({
      type: "bestdori",
      modelName: "001_casual",
    });
    expect(character.appearance.defaultModelId).toBe("001_casual");
    expect(character.metadata.migratedFrom).toEqual(["kimo_live2d_lore_001_casual"]);
    expect(character.metadata.legacyModelNames).toEqual(["001_casual"]);
    expect(output.state.mode).toBe("manual");
  });

  it("自定义 bestdori 模型：不在名册 → custom-NNN，来源 bestdori", () => {
    const output = migrateLegacyCharacters(
      snapshot({
        customModels: [{ model: "026_casual", name: "自定义角色" }],
        selectedModel: "026_casual",
        legacyKeys: ["kimo_live2d_custom_models", "kimo_live2d_model"],
      }),
      ROSTER,
      NOW,
    );
    const character = output.collection.characters.find(
      (item) => item.identity.characterId === "custom-026",
    );
    expect(character).toBeDefined();
    if (!character) return;
    expect(character.identity.source).toBe("custom");
    expect(character.identity.name).toBe("自定义角色");
    expect(character.metadata.origin.provider).toBe("bestdori");
    expect(character.appearance.defaultModelId).toBe("026_casual");
    expect(output.state.activeCharacterId).toBe("custom-026");
    expect(output.state.activeModelId).toBe("026_casual");
  });

  it("bestdori 编号命中官方角色时并入官方角色（一角色多模型）", () => {
    const output = migrateLegacyCharacters(
      snapshot({
        customModels: [{ model: "001_summer", name: "香澄夏日" }],
        selectedModel: "001_summer",
      }),
      ROSTER,
      NOW,
    );
    const official = output.collection.characters.filter(
      (item) => item.identity.characterId === "official-001",
    );
    expect(official).toHaveLength(1);
    expect(official[0]?.appearance.models.map((model) => model.modelId).sort()).toEqual([
      "001_casual",
      "001_summer",
    ]);
    expect(official[0]?.appearance.defaultModelId).toBe("001_summer");
    expect(output.state.activeModelId).toBe("001_summer");
  });

  it("第三方 URL 导入：id 稳定且带哈希，来源 third-party，model3 推断 cubism3", () => {
    const url = "https://model.example.com/shizuku/shizuku.model.json";
    const model3 = "https://model.example.com/Mao/Mao.model3.json";
    const run = () =>
      migrateLegacyCharacters(
        snapshot({
          customModels: [
            { model: url, name: "shizuku" },
            { model: model3, name: "Mao" },
          ],
        }),
        [],
        NOW,
      );
    const first = run();
    const second = run();
    expect(first.collection.characters.map((item) => item.identity.characterId)).toEqual(
      second.collection.characters.map((item) => item.identity.characterId),
    );

    const imported = first.collection.characters.find((item) =>
      item.identity.characterId.startsWith("imported-shizuku-"),
    );
    expect(imported?.identity.source).toBe("imported");
    expect(imported?.metadata.origin).toEqual({ provider: "third-party", url });
    expect(imported?.appearance.models[0]?.format).toBe("cubism2");

    const mao = first.collection.characters.find((item) =>
      item.identity.characterId.startsWith("imported-mao-"),
    );
    expect(mao?.appearance.models[0]?.format).toBe("cubism3");
  });

  it("无 Live2D 角色：裸模型名不伪造模型来源，models 为空且无 defaultModelId", () => {
    const output = migrateLegacyCharacters(
      snapshot({
        lore: [
          {
            model: "shizuku",
            name: "白无垢",
            world: "未知",
            storageKey: "kimo_live2d_lore_shizuku",
          },
        ],
      }),
      ROSTER,
      NOW,
    );
    const character = output.collection.characters.find(
      (item) => item.identity.characterId === "custom-shizuku",
    );
    expect(character).toBeDefined();
    if (!character) return;
    expect(character.appearance.models).toEqual([]);
    expect(character.appearance.defaultModelId).toBeUndefined();
    expect(character.metadata.legacyModelNames).toEqual(["shizuku"]);
  });

  it("auto 选角：state.mode=auto 且不指定激活角色，但仍有默认模型", () => {
    const output = migrateLegacyCharacters(
      snapshot({ selectedModel: "auto", lore: [LORE_001] }),
      ROSTER,
      NOW,
    );
    expect(output.state.mode).toBe("auto");
    expect(output.state.activeCharacterId).toBe("");
    expect(output.state.activeModelId).toBe("");
    const character = output.collection.characters.find(
      (item) => item.identity.characterId === "official-001",
    );
    expect(character?.appearance.defaultModelId).toBe("001_casual");
  });

  it("全局偏好 personaMode / loreToKb 进入 state，且 legacyKeys 原样带回", () => {
    const keys = ["kimo_live2d_lore_001_casual", "kimo_live2d_persona_mode"];
    const output = migrateLegacyCharacters(
      snapshot({
        lore: [LORE_001],
        personaMode: "prompt",
        loreToKb: true,
        legacyKeys: keys,
      }),
      ROSTER,
      NOW,
    );
    expect(output.state.personaMode).toBe("prompt");
    expect(output.state.loreToKb).toBe(true);
    expect(output.legacyKeys).toEqual(keys);
  });

  it("内置名册在没有档案时也会生成官方角色", () => {
    const output = migrateLegacyCharacters(snapshot(), ROSTER, NOW);
    expect(output.collection.characters.map((item) => item.identity.characterId)).toEqual([
      "official-001",
      "official-002",
    ]);
    expect(output.collection.characters.every((item) => item.persona.world === undefined)).toBe(true);
  });

  it("同角色多份档案：只取第一份人格，模型全部保留", () => {
    const output = migrateLegacyCharacters(
      snapshot({
        lore: [
          LORE_001,
          { ...LORE_001, model: "001_summer", tone: "夏日限定", storageKey: "kimo_live2d_lore_001_summer" },
        ],
      }),
      ROSTER,
      NOW,
    );
    const character = output.collection.characters.find(
      (item) => item.identity.characterId === "official-001",
    );
    expect(character?.persona.tone).toBe("明快");
    expect(character?.appearance.models).toHaveLength(2);
  });
});

describe("hasLegacyCharacterData", () => {
  it("没有任何旧痕迹时返回 false", () => {
    expect(hasLegacyCharacterData(snapshot())).toBe(false);
  });

  it("有档案/自定义模型/选择/偏好任一即 true", () => {
    expect(hasLegacyCharacterData(snapshot({ lore: [LORE_001] }))).toBe(true);
    expect(
      hasLegacyCharacterData(snapshot({ customModels: [{ model: "001_casual", name: "x" }] })),
    ).toBe(true);
    expect(hasLegacyCharacterData(snapshot({ selectedModel: "auto" }))).toBe(true);
    expect(hasLegacyCharacterData(snapshot({ personaMode: "prompt" }))).toBe(true);
    expect(hasLegacyCharacterData(snapshot({ loreToKb: true }))).toBe(true);
  });
});
