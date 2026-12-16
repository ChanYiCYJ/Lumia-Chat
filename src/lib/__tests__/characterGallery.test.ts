import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_GALLERY_PREFS_KEY,
  buildCharacterCategories,
  characterAvatarUrl,
  characterModelName,
  characterPortraitUrl,
  ensureOfficialRoster,
  importCharacterModel,
  isCharacterFavorite,
  loadGalleryPrefs,
  recordCharacterRecent,
  resolveCharacterModel,
  selectCharacters,
  toggleCharacterFavorite,
} from "../character/gallery";
import { invokeCharacterTool } from "../character/agent/tools";
import { resolveActiveCharacterId } from "../character/runtime";
import {
  loadCharacterSessionState,
  saveCharacterSessionState,
} from "../character/session";
import {
  loadCharacterCollection,
  loadCharacterState,
  saveCharacterCollection,
  saveCharacterState,
  saveGlobalCharacterSelection,
} from "../character/store";
import { CHARACTER_SCHEMA_VERSION, type CharacterRecord } from "../character/types";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

beforeEach(() => {
  localStorage.clear();
});

function roster(): readonly CharacterRecord[] {
  return ensureOfficialRoster(NOW)?.characters ?? [];
}

describe("ensureOfficialRoster", () => {
  it("新用户时把官方名册写入统一角色库，带真实 bestdori 模型与作品", () => {
    const characters = roster();
    expect(characters).toHaveLength(25);
    const kasumi = characters.find((item) => item.identity.characterId === "official-001");
    expect(kasumi?.identity.name).toBe("户山 香澄");
    expect(kasumi?.profile.series).toBe("Poppin'Party");
    expect(resolveCharacterModel(kasumi!)?.source).toEqual({
      type: "bestdori",
      modelName: "001_casual",
    });
    expect(loadCharacterCollection()?.characters).toHaveLength(25);
  });

  it("已有角色集合时只补缺失官方角色，不覆盖已有角色", () => {
    const existing = roster().slice(0, 1);
    saveCharacterCollection({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters: existing,
      updatedAt: new Date(NOW).toISOString(),
    });
    const merged = ensureOfficialRoster(NOW + 1)?.characters ?? [];
    expect(merged).toHaveLength(25);
    expect(merged.filter((item) => item.identity.characterId === "official-001")).toHaveLength(1);
  });
});

describe("真实头像 / 立绘", () => {
  it("官方角色使用 bestdori 卡图与透明立绘，资源 URL 走同源反代", () => {
    const kasumi = roster().find((item) => item.identity.characterId === "official-001")!;
    expect(characterAvatarUrl(kasumi)).toBe(
      "/api/live2d/asset/jp/characters/resourceset/res001001_rip/card_normal.png",
    );
    expect(characterPortraitUrl(kasumi)).toBe(
      "/api/live2d/asset/jp/characters/resourceset/res001001_rip/trim_normal.png",
    );
  });

  it("没有真实资源的第三方角色返回 null（由 UI 显示中性占位）", () => {
    const third = importCharacterModel({
      model:
        "https://raw.githubusercontent.com/guansss/pixi-live2d-display/master/test/assets/shizuku/shizuku.model.json",
      now: NOW,
    });
    expect(third).not.toBeNull();
    expect(characterAvatarUrl(third!.character)).toBeNull();
    expect(characterPortraitUrl(third!.character)).toBeNull();
  });
});

describe("importCharacterModel", () => {
  it("bestdori 自定义编号新增独立角色", () => {
    const outcome = importCharacterModel({ model: "026_casual", name: "测试角色", now: NOW });
    expect(outcome?.character.identity.characterId).toBe("custom-026");
    expect(outcome?.character.identity.name).toBe("测试角色");
    expect(characterModelName(outcome!.character)).toBe("026_casual");
    expect(loadCharacterCollection()?.characters.some((item) => item.identity.characterId === "custom-026")).toBe(
      true,
    );
  });

  it("官方编号的新模型并入官方角色并成为默认外观", () => {
    const outcome = importCharacterModel({ model: "001_summer", now: NOW });
    expect(outcome?.character.identity.characterId).toBe("official-001");
    expect(outcome?.character.appearance.models).toHaveLength(2);
    expect(characterModelName(outcome!.character)).toBe("001_summer");
  });

  it("重复导入同一模型不重复挂载", () => {
    const first = importCharacterModel({ model: "026_summer", now: NOW });
    const again = importCharacterModel({ model: "026_summer", now: NOW + 10 });
    expect(again?.character.identity.characterId).toBe(first?.character.identity.characterId);
    expect(again?.character.appearance.models).toHaveLength(1);
    expect(again?.changed).toBe(false);
  });

  it("无来源的裸名字不写入", () => {
    expect(importCharacterModel({ model: "not-a-model", now: NOW })).toBeNull();
  });
});

describe("收藏 / 最近使用", () => {
  it("收藏可切换并持久化；损坏数据降级为空", () => {
    const first = toggleCharacterFavorite("official-002");
    expect(isCharacterFavorite(first, "official-002")).toBe(true);
    const second = toggleCharacterFavorite("official-002");
    expect(isCharacterFavorite(second, "official-002")).toBe(false);

    localStorage.setItem(CHARACTER_GALLERY_PREFS_KEY, "{bad json");
    expect(loadGalleryPrefs()).toEqual({ schemaVersion: 1, favorites: [], recent: [] });
  });

  it("最近使用去重、最新在前并限制 12 条", () => {
    for (let index = 0; index < 15; index += 1) {
      recordCharacterRecent(`official-${String(index + 1).padStart(3, "0")}`, NOW + index);
    }
    const prefs = recordCharacterRecent("official-001", NOW + 100);
    expect(prefs.recent).toHaveLength(12);
    expect(prefs.recent[0]?.id).toBe("official-001");
    expect(prefs.recent.filter((item) => item.id === "official-001")).toHaveLength(1);
  });
});

describe("分类与搜索", () => {
  it("按名字/作品搜索，最近使用按时间排序", () => {
    const characters = roster();
    const prefs = {
      schemaVersion: 1 as const,
      favorites: ["official-002"],
      recent: [
        { id: "official-003", ts: 2 },
        { id: "official-001", ts: 1 },
      ],
    };
    const byName = selectCharacters(characters, prefs, { kind: "all" }, "香澄", "");
    expect(byName.map((item) => item.identity.characterId)).toEqual(["official-001"]);

    const recent = selectCharacters(characters, prefs, { kind: "recent" }, "", "");
    expect(recent.map((item) => item.identity.characterId)).toEqual([
      "official-003",
      "official-001",
    ]);

    const favorites = selectCharacters(characters, prefs, { kind: "favorites" }, "", "");
    expect(favorites.map((item) => item.identity.characterId)).toEqual(["official-002"]);
  });

  it("分类带作品计数，当前角色在全部列表中置顶", () => {
    const characters = roster();
    const categories = buildCharacterCategories(characters, {
      schemaVersion: 1,
      favorites: [],
      recent: [],
    });
    expect(categories.find((item) => item.key === "series:Poppin'Party")?.count).toBe(5);
    expect(categories.find((item) => item.key === "custom")?.count).toBe(0);

    const sorted = selectCharacters(
      characters,
      { schemaVersion: 1, favorites: [], recent: [] },
      { kind: "all" },
      "",
      "official-011",
    );
    expect(sorted[0]?.identity.characterId).toBe("official-011");
  });
});

describe("switch_character 真实工具路径", () => {
  it("成功切换写入会话状态，返回 activeCharacterId", async () => {
    roster();
    const result = await invokeCharacterTool(
      "switch_character",
      { characterId: "official-002" },
      { pageId: 1, sessionId: "session-a", permission: "write" },
    );
    expect(result.ok).toBe(true);
    expect(result.details["activeCharacterId"]).toBe("official-002");
    expect(loadCharacterSessionState("session-a")?.activeCharacterId).toBe("official-002");
  });

  it("目标不存在时失败且不改变会话角色", async () => {
    roster();
    const result = await invokeCharacterTool(
      "switch_character",
      { characterId: "official-999" },
      { pageId: 1, sessionId: "session-b", permission: "write" },
    );
    expect(result.ok).toBe(false);
    expect(result.text).toContain("NOT_FOUND");
    expect(loadCharacterSessionState("session-b")).toBeNull();
  });
});

describe("saveGlobalCharacterSelection", () => {
  it("切换成功后同步全局角色/模型，但保留人格模式与知识库开关", () => {
    saveCharacterState({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      activeCharacterId: "official-001",
      activeModelId: "001_casual",
      mode: "auto",
      personaMode: "prompt",
      loreToKb: true,
      updatedAt: new Date(NOW).toISOString(),
    });
    expect(
      saveGlobalCharacterSelection({ characterId: "official-002", modelId: "002_casual", now: NOW }),
    ).toBe(true);
    expect(loadCharacterState()).toMatchObject({
      activeCharacterId: "official-002",
      activeModelId: "002_casual",
      mode: "manual",
      personaMode: "prompt",
      loreToKb: true,
    });
  });
});

describe("resolveActiveCharacterId", () => {
  it("模型可反查时以实际加载模型为准；纯文字角色回退会话", () => {
    const characters = roster();
    saveCharacterState({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      activeCharacterId: "official-001",
      activeModelId: "001_casual",
      mode: "manual",
      personaMode: "role",
      loreToKb: false,
      updatedAt: new Date(NOW).toISOString(),
    });
    expect(resolveActiveCharacterId(characters, "unknown", "011_casual")).toBe("official-011");

    // 纯文字角色：没有模型，应由会话状态决定
    const base = characters[0]!;
    const textOnly: CharacterRecord = {
      ...base,
      identity: { ...base.identity, characterId: "custom-text", name: "文字角色" },
      appearance: { models: [] },
    };
    const withText = [...characters, textOnly];
    saveCharacterSessionState({
      schemaVersion: 1,
      sessionId: "session-text",
      activeCharacterId: "custom-text",
      previousCharacterId: "",
      personaVersion: "1.0.0",
      updatedAt: new Date(NOW).toISOString(),
      updatedBy: "user",
    });
    expect(resolveActiveCharacterId(withText, "session-text", "001_casual")).toBe("custom-text");
  });
});
