import { beforeEach, describe, expect, it } from "vitest";

import { LIVE2D_CUSTOM_KEY, LIVE2D_MODEL_KEY } from "../live2d";
import { L2D_LORE_TO_KB_KEY, L2D_PERSONA_MODE_KEY } from "../live2dLore";
import {
  CHARACTERS_KEY,
  CHARACTER_MIGRATION_BACKUP_KEY,
  CHARACTER_MIGRATION_KEY,
  CHARACTER_STATE_KEY,
  ensureCharacterGalleryStore,
  ensureCharacterStore,
  loadCharacterCollection,
  loadCharacterState,
  loadMigrationRecord,
  migrateCharacterStore,
  readLegacySnapshot,
  rollbackCharacterMigration,
  saveCharacterCollection,
  saveCharacterState,
} from "../character/store";
import { CHARACTER_SCHEMA_VERSION, type CharacterRecord } from "../character/types";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");
const LORE_KEY = "kimo_live2d_lore_001_casual";

const LORE = {
  model: "001_casual",
  name: "户山 香澄",
  world: "BanG Dream!",
  personality: "元气",
  tone: "明快",
  background: "主唱",
  likes: "吉他",
  relations: "花园多惠是青梅竹马",
  notes: "喜欢在屋顶练习",
  searched: true,
  updatedAt: NOW,
};

function seedLegacy(): void {
  localStorage.setItem(LORE_KEY, JSON.stringify(LORE));
  localStorage.setItem(LIVE2D_CUSTOM_KEY, JSON.stringify([{ model: "026_casual", name: "自定义角色" }]));
  localStorage.setItem(LIVE2D_MODEL_KEY, "026_casual");
  localStorage.setItem(L2D_PERSONA_MODE_KEY, "prompt");
  localStorage.setItem(L2D_LORE_TO_KB_KEY, "1");
}

function legacyRaw(): Record<string, string | null> {
  return {
    [LORE_KEY]: localStorage.getItem(LORE_KEY),
    [LIVE2D_CUSTOM_KEY]: localStorage.getItem(LIVE2D_CUSTOM_KEY),
    [LIVE2D_MODEL_KEY]: localStorage.getItem(LIVE2D_MODEL_KEY),
    [L2D_PERSONA_MODE_KEY]: localStorage.getItem(L2D_PERSONA_MODE_KEY),
    [L2D_LORE_TO_KB_KEY]: localStorage.getItem(L2D_LORE_TO_KB_KEY),
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("readLegacySnapshot", () => {
  it("读取旧档案/自定义模型/选择/偏好，并记录旧 key", () => {
    seedLegacy();
    const snapshot = readLegacySnapshot();
    expect(snapshot.lore).toHaveLength(1);
    expect(snapshot.lore[0]?.storageKey).toBe(LORE_KEY);
    expect(snapshot.customModels).toEqual([{ model: "026_casual", name: "自定义角色" }]);
    expect(snapshot.selectedModel).toBe("026_casual");
    expect(snapshot.personaMode).toBe("prompt");
    expect(snapshot.loreToKb).toBe(true);
    expect(snapshot.legacyKeys).toEqual(
      expect.arrayContaining([LORE_KEY, LIVE2D_CUSTOM_KEY, LIVE2D_MODEL_KEY, L2D_PERSONA_MODE_KEY, L2D_LORE_TO_KB_KEY]),
    );
  });

  it("旧 JSON 损坏时降级为空，不抛异常", () => {
    localStorage.setItem(LORE_KEY, "{bad json");
    localStorage.setItem(LIVE2D_CUSTOM_KEY, "not-an-array");
    const snapshot = readLegacySnapshot();
    expect(snapshot.lore).toEqual([]);
    expect(snapshot.customModels).toEqual([]);
  });
});

describe("migrateCharacterStore", () => {
  it("写入新 key、生成迁移记录，且旧 key 一字未改", () => {
    seedLegacy();
    const before = legacyRaw();
    const outcome = migrateCharacterStore({ now: NOW });
    expect(outcome.status).toBe("migrated");
    if (outcome.status !== "migrated") return;

    expect(localStorage.getItem(CHARACTERS_KEY)).not.toBeNull();
    expect(localStorage.getItem(CHARACTER_STATE_KEY)).not.toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_KEY)).not.toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_BACKUP_KEY)).not.toBeNull();
    expect(legacyRaw()).toEqual(before);

    expect(outcome.record.source).toBe("legacy-live2d");
    expect(outcome.record.characterCount).toBe(outcome.collection.characters.length);
    expect(outcome.record.legacyKeys).toEqual(expect.arrayContaining([LORE_KEY, LIVE2D_MODEL_KEY]));
    expect(outcome.state.personaMode).toBe("prompt");
    expect(outcome.state.loreToKb).toBe(true);
    expect(outcome.state.activeModelId).toBe("026_casual");

    const official = outcome.collection.characters.find(
      (item) => item.identity.characterId === "official-001",
    );
    expect(official?.persona.tone).toBe("明快");
    expect(loadCharacterCollection()?.characters.length).toBe(outcome.collection.characters.length);
    expect(loadCharacterState()?.activeModelId).toBe("026_casual");
  });

  it("幂等：已有迁移记录则跳过；force 可重跑", () => {
    seedLegacy();
    expect(migrateCharacterStore({ now: NOW }).status).toBe("migrated");
    expect(migrateCharacterStore({ now: NOW + 1 })).toEqual({
      status: "skipped",
      reason: "already-migrated",
    });
    expect(migrateCharacterStore({ now: NOW + 2, force: true }).status).toBe("migrated");
  });

  it("已有角色集合但没有迁移记录时跳过（避免覆盖用户数据）", () => {
    seedLegacy();
    const empty = {
      schemaVersion: CHARACTER_SCHEMA_VERSION as 1,
      characters: [] as CharacterRecord[],
      updatedAt: "",
    };
    expect(saveCharacterCollection(empty)).toBe(true);
    expect(migrateCharacterStore({ now: NOW })).toEqual({
      status: "skipped",
      reason: "store-exists",
    });
  });

  it("无旧数据时不写入任何新 key", () => {
    const outcome = migrateCharacterStore({ now: NOW });
    expect(outcome).toEqual({ status: "no-source" });
    expect(localStorage.getItem(CHARACTERS_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_KEY)).toBeNull();
  });

  it("写存储失败时返回 write-failed 且不抛异常", () => {
    const data = new Map<string, string>([
      [LORE_KEY, JSON.stringify(LORE)],
      [LIVE2D_MODEL_KEY, "001_casual"],
    ]);
    const fakeStorage = {
      get length() {
        return data.size;
      },
      key: (index: number) => [...data.keys()][index] ?? null,
      getItem: (key: string) => data.get(key) ?? null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => {
        data.clear();
      },
    };
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: fakeStorage,
    });
    try {
      expect(migrateCharacterStore({ now: NOW })).toEqual({ status: "write-failed" });
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    }
  });
});

describe("ensureCharacterStore", () => {
  it("无旧数据时返回 null 且不产生写入", () => {
    expect(ensureCharacterStore()).toBeNull();
    expect(localStorage.getItem(CHARACTERS_KEY)).toBeNull();
  });

  it("有旧数据时自动迁移一次，之后幂等返回 null", () => {
    seedLegacy();
    const first = ensureCharacterStore({ now: NOW });
    expect(first?.status).toBe("migrated");
    expect(ensureCharacterStore({ now: NOW + 1 })).toBeNull();
  });
});

describe("load / save", () => {
  it("损坏或版本不符的角色集合返回 null", () => {
    localStorage.setItem(CHARACTERS_KEY, "{bad");
    expect(loadCharacterCollection()).toBeNull();
    localStorage.setItem(
      CHARACTERS_KEY,
      JSON.stringify({ schemaVersion: 99, characters: [], updatedAt: "" }),
    );
    expect(loadCharacterCollection()).toBeNull();
    localStorage.setItem(
      CHARACTERS_KEY,
      JSON.stringify({ schemaVersion: CHARACTER_SCHEMA_VERSION, characters: "nope" }),
    );
    expect(loadCharacterCollection()).toBeNull();
  });

  it("读取时按 characterId 去重并丢弃畸形成员", () => {
    const character = {
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      identity: {
        characterId: "official-001",
        name: "户山 香澄",
        source: "official",
        version: "1.0.0",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      profile: {},
      persona: {},
      knowledge: {},
      appearance: { models: [] },
      voice: {},
      relationships: {},
      metadata: { revision: 1, origin: { provider: "lumia" } },
    };
    localStorage.setItem(
      CHARACTERS_KEY,
      JSON.stringify({
        schemaVersion: CHARACTER_SCHEMA_VERSION,
        characters: [character, character, { schemaVersion: 1, identity: {} }],
        updatedAt: "2026-12-17T00:00:00.000Z",
      }),
    );
    const loaded = loadCharacterCollection();
    expect(loaded?.characters).toHaveLength(1);
    expect(loaded?.updatedAt).toBe("2026-12-17T00:00:00.000Z");
  });

  it("state 读写往返一致，非法 mode 返回 null", () => {
    const state = {
      schemaVersion: CHARACTER_SCHEMA_VERSION as 1,
      activeCharacterId: "official-001",
      activeModelId: "001_casual",
      mode: "manual" as const,
      personaMode: "role" as const,
      loreToKb: false,
      updatedAt: "2026-12-17T00:00:00.000Z",
    };
    expect(saveCharacterState(state)).toBe(true);
    expect(loadCharacterState()).toEqual(state);

    localStorage.setItem(
      CHARACTER_STATE_KEY,
      JSON.stringify({ ...state, mode: "invalid" }),
    );
    expect(loadCharacterState()).toBeNull();
  });

  it("迁移记录字段缺失时给出安全默认值", () => {
    localStorage.setItem(
      CHARACTER_MIGRATION_KEY,
      JSON.stringify({ schemaVersion: CHARACTER_SCHEMA_VERSION, source: "legacy-live2d" }),
    );
    const record = loadMigrationRecord();
    expect(record?.characterCount).toBe(0);
    expect(record?.legacyKeys).toEqual([]);
  });
});

describe("ensureCharacterGalleryStore", () => {
  function recordWithModels(
    models: readonly string[],
    description = "",
  ): CharacterRecord {
    return {
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      identity: {
        characterId: "official-001",
        name: "户山 香澄",
        source: "official",
        version: "1.0.0",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      profile: description ? { description } : {},
      persona: {},
      knowledge: {},
      appearance: {
        models: models.map((model) => ({
          modelId: model,
          source: { type: "bestdori" as const, modelName: model },
        })),
        defaultModelId: models[0],
      },
      voice: {},
      relationships: {},
      metadata: { revision: 1, origin: { provider: "lumia" } },
    };
  }

  it("新用户打开角色页时补齐官方名册", () => {
    const collection = ensureCharacterGalleryStore({ now: NOW });
    expect(collection?.characters).toHaveLength(25);
    const kasumi = collection?.characters.find(
      (character) => character.identity.characterId === "official-001",
    );
    expect(kasumi?.identity.name).toBe("户山 香澄");
    expect(kasumi?.appearance.models[0]?.modelId).toBe("001_casual");
    expect(loadCharacterCollection()?.characters).toHaveLength(25);
  });

  it("幂等：完整集合不会重复写入", () => {
    ensureCharacterGalleryStore({ now: NOW });
    const raw = localStorage.getItem(CHARACTERS_KEY);
    ensureCharacterGalleryStore({ now: NOW + 1 });
    expect(localStorage.getItem(CHARACTERS_KEY)).toBe(raw);
  });

  it("保留已有资料，只补缺失模型", () => {
    saveCharacterCollection({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters: [recordWithModels(["001_casual"], "已有介绍")],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    localStorage.setItem(
      LIVE2D_CUSTOM_KEY,
      JSON.stringify([{ model: "001_summer", name: "夏日香澄" }]),
    );

    const collection = ensureCharacterGalleryStore({ now: NOW });
    const kasumi = collection?.characters.find(
      (character) => character.identity.characterId === "official-001",
    );
    expect(kasumi?.profile.description).toBe("已有介绍");
    expect(kasumi?.appearance.models.map((model) => model.modelId)).toEqual([
      "001_casual",
      "001_summer",
    ]);
  });

  it("自定义模型生成可被事务解析的记录", () => {
    localStorage.setItem(
      LIVE2D_CUSTOM_KEY,
      JSON.stringify([{ model: "026_casual", name: "自定义角色" }]),
    );
    const collection = ensureCharacterGalleryStore({ now: NOW });
    const custom = collection?.characters.find(
      (character) => character.identity.characterId === "custom-026",
    );
    expect(custom?.identity.name).toBe("自定义角色");
    expect(custom?.appearance.models[0]?.modelId).toBe("026_casual");
  });
});

describe("rollbackCharacterMigration", () => {
  it("删除新 key、保留旧 key，旧版可立即恢复", () => {
    seedLegacy();
    const before = legacyRaw();
    migrateCharacterStore({ now: NOW });
    expect(rollbackCharacterMigration()).toBe(true);

    expect(localStorage.getItem(CHARACTERS_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_STATE_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_BACKUP_KEY)).toBeNull();
    expect(legacyRaw()).toEqual(before);
    expect(loadCharacterCollection()).toBeNull();
  });

  it("没有新 key 时返回 false", () => {
    expect(rollbackCharacterMigration()).toBe(false);
  });
});
