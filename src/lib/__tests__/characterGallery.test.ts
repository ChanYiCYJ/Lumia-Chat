import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_FAVORITES_KEY,
  CHARACTER_GALLERY_SCHEMA_VERSION,
  CHARACTER_RECENT_KEY,
  RECENT_CHARACTER_LIMIT,
  buildCharacterGallery,
  filterCharacterGallery,
  loadFavoriteCharacters,
  loadRecentCharacters,
  recordRecentCharacter,
  toggleFavoriteCharacter,
} from "../character/gallery";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";

const ROSTER = [
  { model: "001_casual", name: "户山 香澄", band: "Poppin'Party" },
  { model: "021_casual", name: "凑 友希那", band: "Roselia" },
] as const;

function makeCharacter(options: {
  id: string;
  name: string;
  model: string;
  avatarUrl?: string;
  source?: CharacterRecord["identity"]["source"];
}): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: options.id,
      name: options.name,
      source: options.source ?? "official",
      version: "1.0.0",
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
    profile: options.avatarUrl ? { avatarUrl: options.avatarUrl } : {},
    persona: {},
    knowledge: {},
    appearance: {
      models: [
        {
          modelId: options.model,
          source: { type: "bestdori", modelName: options.model },
        },
      ],
    },
    voice: {},
    relationships: {},
    metadata: { revision: 1, origin: { provider: "lumia" } },
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("buildCharacterGallery", () => {
  it("合并真实名册、自定义模型与 Character Engine 记录", () => {
    const entries = buildCharacterGallery({
      roster: ROSTER,
      customModels: [
        { model: "001_casual", name: "重复的官方模型" },
        { model: "026_casual", name: "自定义角色" },
      ],
      characters: [
        makeCharacter({
          id: "official-001",
          name: "户山 香澄",
          model: "001_casual",
          avatarUrl: "/assets/kasumi.png",
        }),
      ],
    });

    expect(entries.map((entry) => entry.model)).toEqual([
      "001_casual",
      "021_casual",
      "026_casual",
    ]);
    expect(entries[0]).toMatchObject({
      name: "户山 香澄",
      band: "Poppin'Party",
      source: "official",
      characterId: "official-001",
      avatarUrl: "/assets/kasumi.png",
    });
    expect(entries[1]).toMatchObject({
      name: "凑 友希那",
      band: "Roselia",
      source: "official",
      characterId: "official-021",
    });
    expect(entries[1].avatarUrl).toBeUndefined();
    expect(entries[2]).toMatchObject({
      name: "自定义角色",
      band: "自定义",
      source: "custom",
    });
  });

  it("没有头像资源时保持缺省，不伪造 URL", () => {
    const entries = buildCharacterGallery({ roster: ROSTER });
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.avatarUrl === undefined)).toBe(true);
  });

  it("补进 Studio 角色自带的模型，且不重复名册/自定义条目", () => {
    const studioCharacter = makeCharacter({
      id: "mine-1",
      name: "Studio 角色",
      model: "900_custom",
      source: "custom",
    });
    const entries = buildCharacterGallery({
      roster: ROSTER,
      customModels: [{ model: "026_casual", name: "自定义角色" }],
      characters: [
        studioCharacter,
        makeCharacter({ id: "official-021", name: "凑 友希那", model: "021_casual" }),
      ],
    });
    expect(entries.map((entry) => entry.model)).toEqual([
      "001_casual",
      "021_casual",
      "026_casual",
      "900_custom",
    ]);
    expect(entries[3]).toMatchObject({
      name: "Studio 角色",
      band: "我的角色",
      source: "custom",
      characterId: "mine-1",
    });
  });
});

describe("filterCharacterGallery", () => {
  const entries = buildCharacterGallery({
    roster: ROSTER,
    customModels: [{ model: "026_casual", name: "自定义角色" }],
  });

  it("按名称、作品与模型名搜索", () => {
    expect(filterCharacterGallery(entries, { query: "友希" })).toHaveLength(1);
    expect(filterCharacterGallery(entries, { query: "roselia" })).toHaveLength(1);
    expect(filterCharacterGallery(entries, { query: "026_casual" })).toHaveLength(1);
    expect(filterCharacterGallery(entries, { query: "不存在" })).toEqual([]);
  });

  it("按作品筛选", () => {
    expect(filterCharacterGallery(entries, { band: "Roselia" })).toHaveLength(1);
    expect(filterCharacterGallery(entries, { band: "自定义" })).toHaveLength(1);
    expect(filterCharacterGallery(entries, { band: "all" })).toHaveLength(3);
  });
});

describe("收藏", () => {
  it("写入带版本的新 key，并支持切换/取消", () => {
    expect(loadFavoriteCharacters()).toEqual([]);

    expect(toggleFavoriteCharacter("001_casual")).toEqual(["001_casual"]);
    const stored = JSON.parse(
      localStorage.getItem(CHARACTER_FAVORITES_KEY) || "{}",
    ) as { schemaVersion?: number; models?: string[] };
    expect(stored.schemaVersion).toBe(CHARACTER_GALLERY_SCHEMA_VERSION);
    expect(stored.models).toEqual(["001_casual"]);

    expect(toggleFavoriteCharacter("021_casual")).toEqual([
      "021_casual",
      "001_casual",
    ]);
    expect(toggleFavoriteCharacter("001_casual")).toEqual(["021_casual"]);
  });

  it("损坏、版本不符与重复项都安全降级", () => {
    localStorage.setItem(CHARACTER_FAVORITES_KEY, "{oops");
    expect(loadFavoriteCharacters()).toEqual([]);

    localStorage.setItem(
      CHARACTER_FAVORITES_KEY,
      JSON.stringify({ schemaVersion: 99, models: ["001_casual"] }),
    );
    expect(loadFavoriteCharacters()).toEqual([]);

    localStorage.setItem(
      CHARACTER_FAVORITES_KEY,
      JSON.stringify({
        schemaVersion: CHARACTER_GALLERY_SCHEMA_VERSION,
        models: ["001_casual", "", "001_casual", 42],
      }),
    );
    expect(loadFavoriteCharacters()).toEqual(["001_casual"]);
  });
});

describe("最近使用", () => {
  it("去重后置顶并限制条数", () => {
    recordRecentCharacter("001_casual", 1_000);
    recordRecentCharacter("021_casual", 2_000);
    expect(loadRecentCharacters()).toEqual([
      { model: "021_casual", usedAt: 2_000 },
      { model: "001_casual", usedAt: 1_000 },
    ]);

    recordRecentCharacter("001_casual", 3_000);
    expect(loadRecentCharacters()).toEqual([
      { model: "001_casual", usedAt: 3_000 },
      { model: "021_casual", usedAt: 2_000 },
    ]);

    for (let index = 0; index < RECENT_CHARACTER_LIMIT + 4; index += 1) {
      recordRecentCharacter(`model-${index}`, 10_000 + index);
    }
    const recent = loadRecentCharacters();
    expect(recent).toHaveLength(RECENT_CHARACTER_LIMIT);
    expect(recent[0].model).toBe(`model-${RECENT_CHARACTER_LIMIT + 3}`);
  });

  it("损坏与版本不符时返回空列表", () => {
    localStorage.setItem(CHARACTER_RECENT_KEY, "not-json");
    expect(loadRecentCharacters()).toEqual([]);

    localStorage.setItem(
      CHARACTER_RECENT_KEY,
      JSON.stringify({
        schemaVersion: 99,
        entries: [{ model: "001_casual", usedAt: 1 }],
      }),
    );
    expect(loadRecentCharacters()).toEqual([]);

    localStorage.setItem(
      CHARACTER_RECENT_KEY,
      JSON.stringify({
        schemaVersion: CHARACTER_GALLERY_SCHEMA_VERSION,
        entries: [
          { model: "001_casual", usedAt: 2 },
          { model: "001_casual", usedAt: 1 },
          { model: "", usedAt: 3 },
          { model: "021_casual", usedAt: "bad" },
        ],
      }),
    );
    expect(loadRecentCharacters()).toEqual([
      { model: "001_casual", usedAt: 2 },
    ]);
  });
});
