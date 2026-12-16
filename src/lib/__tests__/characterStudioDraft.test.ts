import { describe, expect, it } from "vitest";

import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";
import {
  draftFromCharacter,
  draftToCreateInput,
  draftToUpdateInput,
  emptyStudioDraft,
  splitLines,
  splitTokens,
  validateStudioDraft,
} from "../characterStudioDraft";

function fullCharacter(): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: "c-1",
      name: "星野 遥",
      aliases: ["小遥", "Haruka"],
      source: "custom",
      version: "1.2.0",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    },
    profile: {
      tagline: "舞台上的光",
      description: "温柔但认真",
      series: "星光计划",
      gender: "female",
      age: "17",
      birthday: "05-01",
      height: "158cm",
      tags: ["元气", "知性"],
      avatarUrl: "/assets/a.png",
      portraitUrl: "/assets/p.png",
    },
    persona: {
      systemPrompt: "保持角色口吻",
      world: "近未来舞台",
      personality: "外柔内刚",
      tone: "轻快",
      background: "从小练习钢琴",
      likes: "音乐、甜点",
      firstPerson: "我",
      catchphrases: ["交给我吧", "再来一次"],
      rules: ["不谈政治", "不剧透"],
    },
    knowledge: {
      entries: [
        { id: "kb-1", title: "口头禅", content: "交给我吧", tags: ["语气"] },
      ],
      allowWebLookup: true,
    },
    appearance: {
      models: [
        {
          modelId: "m-1",
          label: "校服",
          source: { type: "bestdori", modelName: "026_casual" },
        },
        {
          modelId: "m-2",
          label: "演出服",
          source: { type: "local", path: "/models/haruka.model3.json" },
          default: true,
        },
      ],
      defaultModelId: "m-2",
      themeColor: "#8ab4a0",
      backgroundUrl: "/assets/bg.png",
    },
    voice: {
      enabled: true,
      ttsSource: "backend",
      voiceId: "voice-1",
      volume: "medium",
      volumeLevel: 0.8,
      speed: 1.1,
      timbreMap: { happy: "voice-happy" },
      emotionMotions: { happy: "exp_happy", sad: "motion:sad" },
    },
    relationships: {},
    metadata: { revision: 3, origin: { provider: "user" } },
  };
}

describe("Character Studio 草稿", () => {
  it("空草稿必须填名称", () => {
    const draft = emptyStudioDraft();
    expect(validateStudioDraft(draft)).toContain("名称");
    expect(validateStudioDraft({ ...draft, name: "新角色" })).toBeNull();
  });

  it("从角色记录完整回填字段", () => {
    const draft = draftFromCharacter(fullCharacter());
    expect(draft.name).toBe("星野 遥");
    expect(draft.aliases).toBe("小遥、Haruka");
    expect(draft.tags).toBe("元气、知性");
    expect(draft.models).toHaveLength(2);
    expect(draft.models[1]).toMatchObject({
      sourceType: "local",
      sourceValue: "/models/haruka.model3.json",
      isDefault: true,
    });
    expect(draft.knowledge[0]).toMatchObject({
      id: "kb-1",
      title: "口头禅",
      tags: "语气",
    });
    expect(draft.catchphrases).toBe("交给我吧\n再来一次");
    expect(draft.emotions.happy.expression).toBe("exp_happy");
    expect(draft.emotions.sad.expression).toBe("motion:sad");
    expect(draft.voice.speed).toBe("1.1");
    expect(draft.allowWebLookup).toBe(true);
  });

  it("草稿转创建输入：空字段不写入、多模型与默认模型保留", () => {
    const draft = draftFromCharacter(fullCharacter());
    const input = draftToCreateInput(draft);
    expect(input.name).toBe("星野 遥");
    expect(input.aliases).toEqual(["小遥", "Haruka"]);
    expect(input.profile?.tags).toEqual(["元气", "知性"]);
    expect(input.persona?.rules).toEqual(["不谈政治", "不剧透"]);
    expect(input.appearance?.models).toHaveLength(2);
    expect(input.appearance?.defaultModelId).toBe("m-2");
    expect(input.voice?.emotionMotions).toEqual({
      happy: "exp_happy",
      sad: "motion:sad",
    });
    expect(input.voice?.speed).toBe(1.1);
    expect(input.knowledge?.allowWebLookup).toBe(true);
    expect(input.relationships).toBeUndefined();
  });

  it("清空可选字段后不会残留旧值", () => {
    const draft = draftFromCharacter(fullCharacter());
    const cleared = {
      ...draft,
      tagline: "",
      tags: "",
      age: "",
      models: [],
      knowledge: [],
      catchphrases: "",
      emotions: Object.fromEntries(
        Object.keys(draft.emotions).map((key) => [
          key,
          { expression: "" },
        ]),
      ) as typeof draft.emotions,
      voice: { ...draft.voice, speed: "", voiceId: "", ttsSource: "" as const },
    };
    const input = draftToCreateInput(cleared);
    expect(input.profile?.tagline).toBeUndefined();
    expect(input.profile?.tags).toBeUndefined();
    expect(input.appearance?.models).toEqual([]);
    expect(input.appearance?.defaultModelId).toBeUndefined();
    expect(input.knowledge?.entries).toBeUndefined();
    expect(input.persona?.catchphrases).toBeUndefined();
    expect(input.voice?.emotionMotions).toBeUndefined();
    expect(input.voice?.speed).toBeUndefined();
    expect(input.voice?.ttsSource).toBeUndefined();
  });

  it("更新输入带 revision 与改动说明，并保留表单未覆盖的字段", () => {
    const draft = draftFromCharacter(fullCharacter());
    const input = draftToUpdateInput(draft, fullCharacter(), " 调音 ");
    expect(input.expectedRevision).toBe(3);
    expect(input.changeNote).toBe("调音");
    expect(input.identity?.name).toBe("星野 遥");
    expect(input.appearance?.themeColor).toBe("#8ab4a0");
    expect(input.voice?.timbreMap).toEqual({ happy: "voice-happy" });
    expect(input.voice?.volumeLevel).toBe(0.8);
  });

  it("校验重复模型 id、缺来源与知识条目缺字段", () => {
    const draft = draftFromCharacter(fullCharacter());
    const duplicated = {
      ...draft,
      models: [
        { ...draft.models[0], modelId: "same" },
        { ...draft.models[1], modelId: "same" },
      ],
    };
    expect(validateStudioDraft(duplicated)).toContain("重复");

    const noSource = {
      ...draft,
      models: [{ ...draft.models[0], sourceValue: "" }],
    };
    expect(validateStudioDraft(noSource)).toContain("模型来源");

    const badBestdori = {
      ...draft,
      models: [{ ...draft.models[0], sourceValue: "026 casual" }],
    };
    expect(validateStudioDraft(badBestdori)).toContain("Bestdori");

    const badKnowledge = {
      ...draft,
      knowledge: [{ id: "k", title: "", content: "只有内容", tags: "" }],
    };
    expect(validateStudioDraft(badKnowledge)).toContain("标题");

    const badSpeed = {
      ...draft,
      voice: { ...draft.voice, speed: "快" },
    };
    expect(validateStudioDraft(badSpeed)).toContain("语速");
  });

  it("标签与多行文本拆分", () => {
    expect(splitTokens("元气, 知性、安静\n温柔")).toEqual([
      "元气",
      "知性",
      "安静",
      "温柔",
    ]);
    expect(splitLines("第一句\n\n 第二句 ")).toEqual(["第一句", "第二句"]);
  });
});
