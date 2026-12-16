import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LIVE2D_CUSTOM_KEY, LIVE2D_MODEL_KEY } from "../live2d";
import { L2D_LORE_PREFIX, L2D_LORE_TO_KB_KEY, L2D_PERSONA_MODE_KEY } from "../live2dLore";
import {
  CHARACTERS_KEY,
  CHARACTER_MIGRATION_BACKUP_KEY,
  CHARACTER_MIGRATION_KEY,
  CHARACTER_STATE_KEY,
  loadCharacterCollection,
  loadCharacterState,
  loadMigrationRecord,
  migrateCharacterStore,
  readLegacySnapshot,
  rollbackCharacterMigration,
  saveCharacterCollection,
} from "../character/store";
import {
  CHARACTER_RUNTIME_KEY,
  listCharacterRuntimeStates,
  loadCharacterRuntimeState,
  resetCharacterRuntimeTransactionForTests,
  runCharacterSwitchTransaction,
  type CharacterRuntimePorts,
  type CharacterSwitchRequest,
  type CharacterSwitchResult,
} from "../character/runtime";
import { CHARACTER_SCHEMA_VERSION, type CharacterRecord } from "../character/types";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");
const SEEDED_AT = Date.parse("2026-12-01T00:00:00.000Z");

const LORE_001_KEY = `${L2D_LORE_PREFIX}001_casual`;
const IMPORTED_URL = "https://cdn.example.com/yuki/yuki.model3.json";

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
  updatedAt: SEEDED_AT,
};

/** 与角色引擎无关的既有本地数据：迁移与切换都不应触碰。 */
const SENTINEL_KEYS = {
  chat: "kimo_chat_sessions_page_1",
  kb: "kimo_kb_entries",
  study: "kimo_study_state",
  anki: "kimo_anki_cards",
} as const;

function seedLegacy(): void {
  localStorage.setItem(LORE_001_KEY, JSON.stringify(LORE_001));
  localStorage.setItem(
    LIVE2D_CUSTOM_KEY,
    JSON.stringify([
      { model: "026_casual", name: "自定义角色" },
      { model: IMPORTED_URL, name: "yuki" },
    ]),
  );
  localStorage.setItem(LIVE2D_MODEL_KEY, "026_casual");
  localStorage.setItem(L2D_PERSONA_MODE_KEY, "prompt");
  localStorage.setItem(L2D_LORE_TO_KB_KEY, "1");
}

function seedSentinels(): void {
  localStorage.setItem(SENTINEL_KEYS.chat, JSON.stringify([{ id: "m1", content: "历史消息" }]));
  localStorage.setItem(SENTINEL_KEYS.kb, JSON.stringify([{ id: "kb1", title: "知识库" }]));
  localStorage.setItem(SENTINEL_KEYS.study, JSON.stringify({ streak: 3 }));
  localStorage.setItem(SENTINEL_KEYS.anki, JSON.stringify([{ id: "a1" }]));
}

function legacyRaw(): Record<string, string | null> {
  return {
    [LORE_001_KEY]: localStorage.getItem(LORE_001_KEY),
    [LIVE2D_CUSTOM_KEY]: localStorage.getItem(LIVE2D_CUSTOM_KEY),
    [LIVE2D_MODEL_KEY]: localStorage.getItem(LIVE2D_MODEL_KEY),
    [L2D_PERSONA_MODE_KEY]: localStorage.getItem(L2D_PERSONA_MODE_KEY),
    [L2D_LORE_TO_KB_KEY]: localStorage.getItem(L2D_LORE_TO_KB_KEY),
  };
}

function sentinelRaw(): Record<string, string | null> {
  return {
    [SENTINEL_KEYS.chat]: localStorage.getItem(SENTINEL_KEYS.chat),
    [SENTINEL_KEYS.kb]: localStorage.getItem(SENTINEL_KEYS.kb),
    [SENTINEL_KEYS.study]: localStorage.getItem(SENTINEL_KEYS.study),
    [SENTINEL_KEYS.anki]: localStorage.getItem(SENTINEL_KEYS.anki),
  };
}

function findCharacter(characterId: string): CharacterRecord | undefined {
  return loadCharacterCollection()?.characters.find(
    (item) => item.identity.characterId === characterId,
  );
}

/** 可注入失败的 localStorage，用于验证迁移写失败时不丢旧数据。 */
interface FlakyStorage {
  data: Map<string, string>;
  failing: Set<string>;
  storage: Storage;
}

function installFlakyStorage(failing: readonly string[] = []): FlakyStorage {
  const state: FlakyStorage = {
    data: new Map(),
    failing: new Set(failing),
    storage: null as unknown as Storage,
  };
  state.storage = {
    get length() {
      return state.data.size;
    },
    key: (index: number) => [...state.data.keys()][index] ?? null,
    getItem: (key: string) => state.data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (state.failing.has(key)) throw new Error("QuotaExceededError");
      state.data.set(key, value);
    },
    removeItem: (key: string) => {
      state.data.delete(key);
    },
    clear: () => {
      state.data.clear();
    },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: state.storage,
  });
  return state;
}

let realLocalStorage: PropertyDescriptor | undefined;

beforeEach(() => {
  realLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  localStorage.clear();
  resetCharacterRuntimeTransactionForTests();
});

afterEach(() => {
  if (realLocalStorage) Object.defineProperty(globalThis, "localStorage", realLocalStorage);
});

describe("Phase 8 · 旧数据迁移对照", () => {
  it("旧 key → Character Engine 映射逐项可核对，旧 key 与既有业务数据零改动", () => {
    seedLegacy();
    seedSentinels();
    const legacyBefore = legacyRaw();
    const sentinelBefore = sentinelRaw();

    const outcome = migrateCharacterStore({ now: NOW });
    expect(outcome.status).toBe("migrated");
    if (outcome.status !== "migrated") return;

    // kimo_live2d_lore_001_casual → official-001：人格/知识/关系/模型
    const official = findCharacter("official-001");
    expect(official?.identity.source).toBe("official");
    expect(official?.identity.name).toBe("户山 香澄");
    expect(official?.profile.series).toBe("Poppin'Party");
    expect(official?.persona.tone).toBe("明快");
    expect(official?.knowledge.verified).toBe(true);
    expect(official?.knowledge.entries?.[0]?.content).toBe("喜欢在屋顶练习");
    expect(official?.relationships.note).toContain("青梅竹马");
    expect(official?.metadata.migratedFrom).toEqual([LORE_001_KEY]);
    expect(official?.metadata.origin.provider).toBe("lumia");

    // kimo_live2d_custom_models[026_casual] → custom-026（bestdori 来源、默认模型）
    const custom = findCharacter("custom-026");
    expect(custom?.identity.source).toBe("custom");
    expect(custom?.identity.name).toBe("自定义角色");
    expect(custom?.appearance.defaultModelId).toBe("026_casual");
    expect(custom?.appearance.models[0]?.source).toEqual({
      type: "bestdori",
      modelName: "026_casual",
    });
    expect(custom?.metadata.origin.provider).toBe("bestdori");

    // 第三方 URL 导入 → imported-<slug>-<hash>，model3.json 推断 cubism3
    const imported = loadCharacterCollection()?.characters.find((item) =>
      item.identity.characterId.startsWith("imported-yuki-"),
    );
    expect(imported?.identity.source).toBe("imported");
    expect(imported?.appearance.models[0]?.format).toBe("cubism3");
    expect(imported?.metadata.origin).toEqual({ provider: "third-party", url: IMPORTED_URL });

    // kimo_live2d_model / persona_mode / lore_to_kb → CharacterStateRecord
    expect(loadCharacterState()).toMatchObject({
      activeCharacterId: "custom-026",
      activeModelId: "026_casual",
      mode: "manual",
      personaMode: "prompt",
      loreToKb: true,
    });

    // 迁移记录与备份可核对，且旧 key / 业务数据逐字节未变
    const record = loadMigrationRecord();
    expect(record?.source).toBe("legacy-live2d");
    expect(record?.characterCount).toBe(
      loadCharacterCollection()?.characters.length ?? 0,
    );
    expect(record?.legacyKeys).toEqual(
      expect.arrayContaining([
        LORE_001_KEY,
        LIVE2D_CUSTOM_KEY,
        LIVE2D_MODEL_KEY,
        L2D_PERSONA_MODE_KEY,
        L2D_LORE_TO_KB_KEY,
      ]),
    );
    const backup = JSON.parse(
      localStorage.getItem(CHARACTER_MIGRATION_BACKUP_KEY) ?? "null",
    ) as { lore?: Record<string, string> } | null;
    expect(backup?.lore?.[LORE_001_KEY]).toBe(JSON.stringify(LORE_001));
    expect(legacyRaw()).toEqual(legacyBefore);
    expect(sentinelRaw()).toEqual(sentinelBefore);
  });

  it("force 重跑结果与首次完全一致（幂等），不会产生重复角色/模型", () => {
    seedLegacy();
    const first = migrateCharacterStore({ now: NOW });
    const second = migrateCharacterStore({ now: NOW, force: true });
    expect(first.status).toBe("migrated");
    expect(second.status).toBe("migrated");
    if (first.status !== "migrated" || second.status !== "migrated") return;

    expect(second.collection).toEqual(first.collection);
    expect(second.state).toEqual(first.state);
    const ids = second.collection.characters.map((item) => item.identity.characterId);
    expect(new Set(ids).size).toBe(ids.length);
    const modelIds = second.collection.characters.flatMap((item) =>
      item.appearance.models.map((model) => model.modelId),
    );
    expect(new Set([...ids, ...modelIds]).size).toBe(ids.length + modelIds.length);
  });
});

describe("Phase 8 · 回滚与失败保护", () => {
  it("回滚删除新 key、保留旧 key；再次迁移得到相同角色 id", () => {
    seedLegacy();
    const legacyBefore = legacyRaw();
    expect(migrateCharacterStore({ now: NOW }).status).toBe("migrated");
    const idsBefore = loadCharacterCollection()?.characters.map(
      (item) => item.identity.characterId,
    );

    expect(rollbackCharacterMigration()).toBe(true);
    expect(localStorage.getItem(CHARACTERS_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_STATE_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_KEY)).toBeNull();
    expect(localStorage.getItem(CHARACTER_MIGRATION_BACKUP_KEY)).toBeNull();
    expect(legacyRaw()).toEqual(legacyBefore);
    expect(readLegacySnapshot().lore).toHaveLength(1);

    expect(migrateCharacterStore({ now: NOW + 1000 }).status).toBe("migrated");
    expect(
      loadCharacterCollection()?.characters.map((item) => item.identity.characterId),
    ).toEqual(idsBefore);
  });

  it("部分写入失败（state 写失败）返回 write-failed：旧数据完好，回滚后重试成功", () => {
    const flaky = installFlakyStorage([CHARACTER_STATE_KEY]);
    flaky.storage.setItem(LORE_001_KEY, JSON.stringify(LORE_001));
    flaky.storage.setItem(LIVE2D_MODEL_KEY, "001_casual");

    expect(migrateCharacterStore({ now: NOW })).toEqual({ status: "write-failed" });
    // 旧 key 未丢；集合可能已写入，但没有迁移记录，不会被误判为已完成
    expect(flaky.storage.getItem(LORE_001_KEY)).toBe(JSON.stringify(LORE_001));
    expect(flaky.storage.getItem(LIVE2D_MODEL_KEY)).toBe("001_casual");
    expect(flaky.storage.getItem(CHARACTER_MIGRATION_KEY)).toBeNull();

    // 失败后可回滚干净，再放开配额重试
    expect(rollbackCharacterMigration()).toBe(true);
    expect(flaky.storage.getItem(CHARACTERS_KEY)).toBeNull();
    flaky.failing.clear();
    expect(migrateCharacterStore({ now: NOW }).status).toBe("migrated");
    expect(flaky.storage.getItem(LORE_001_KEY)).toBe(JSON.stringify(LORE_001));
    expect(loadCharacterCollection()?.characters.length).toBeGreaterThan(0);
  });

  it("旧数据损坏或存储不可读时降级为空快照，迁移不抛异常且不写新 key", () => {
    localStorage.setItem(LORE_001_KEY, "{bad json");
    localStorage.setItem(LIVE2D_CUSTOM_KEY, "not-an-array");
    const snapshot = readLegacySnapshot();
    expect(snapshot.lore).toEqual([]);
    expect(snapshot.customModels).toEqual([]);
    expect(migrateCharacterStore({ now: NOW })).toEqual({ status: "no-source" });
    expect(localStorage.getItem(CHARACTERS_KEY)).toBeNull();
  });
});

interface InstrumentedPorts {
  readonly ports: CharacterRuntimePorts;
  readonly prepared: string[];
  readonly updated: string[];
  readonly rolledBack: string[];
}

function instrumentedPorts(characters: readonly CharacterRecord[]): InstrumentedPorts {
  const prepared: string[] = [];
  const updated: string[] = [];
  const rolledBack: string[] = [];
  const byId = new Map(characters.map((item) => [item.identity.characterId, item]));
  return {
    prepared,
    updated,
    rolledBack,
    ports: {
      resolveCharacter: (request: CharacterSwitchRequest) => {
        const found = request.characterId ? byId.get(request.characterId) : undefined;
        if (!found) throw new Error("未找到角色");
        return found;
      },
      validateProfile: () => {},
      buildPersona: (target) => ({ personaVersion: target.identity.version }),
      prepareModel: (target) => {
        prepared.push(target.identity.characterId);
        return {
          status: "ready",
          modelId: target.appearance.models[0]?.modelId ?? "",
        };
      },
      updateLive2D: (target) => {
        updated.push(target.identity.characterId);
      },
      rollbackModel: (previous) => {
        rolledBack.push(previous?.identity.characterId ?? "");
      },
    },
  };
}

function characterAt(index: number): CharacterRecord {
  const id = `c${index}`;
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name: `角色${index}`,
      source: "official",
      version: "2.0.0",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    profile: {},
    persona: {},
    knowledge: {},
    appearance: {
      models: [
        {
          modelId: `${id}-model`,
          source: { type: "bestdori", modelName: `${String(index).padStart(3, "0")}_casual` },
          default: true,
        },
      ],
      defaultModelId: `${id}-model`,
    },
    voice: {},
    relationships: {},
    metadata: { revision: 1, origin: { provider: "lumia" } },
  };
}

describe("Phase 8 · 角色切换压力与事务收敛", () => {
  it("同一会话连续 20 次快速切换：只有最后一次收敛，其余 SUPERSEDED", async () => {
    const characters = Array.from({ length: 20 }, (_, index) => characterAt(index));
    saveCharacterCollection({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters,
      updatedAt: "2026-12-17T00:00:00.000Z",
    });
    const probe = instrumentedPorts(characters);

    const results = await Promise.all(
      characters.map((item) =>
        runCharacterSwitchTransaction(
          { sessionId: "stress", characterId: item.identity.characterId },
          { ports: probe.ports, now: NOW },
        ),
      ),
    );

    const succeeded = results.filter((result) => result.ok);
    const superseded = results.filter(
      (result) => !result.ok && result.code === "SUPERSEDED",
    );
    expect(succeeded).toHaveLength(1);
    expect(superseded).toHaveLength(19);
    for (const result of superseded) {
      expect(result.stage).toBe("COMMIT_SESSION_STATE");
      if (result.ok) continue;
      expect(result.rollback.stateRestored).toBe(false);
    }

    // 只有最后一次提交；模型资源被准备的 19 次全部回滚，只有 1 次真正更新舞台
    const state = loadCharacterRuntimeState("stress");
    expect(state).toMatchObject({
      activeCharacterId: "c19",
      activeModelId: "c19-model",
      runtimeStatus: "ready",
      modelLoadingStatus: "ready",
      revision: 1,
    });
    expect(probe.prepared).toHaveLength(20);
    expect(probe.updated).toEqual(["c19"]);
    expect(probe.rolledBack).toHaveLength(19);
    expect(listCharacterRuntimeStates()).toHaveLength(1);
  });

  it("多会话并行（4 会话 × 5 次）：各自收敛到自己的最后一次，存储条目有界", async () => {
    const characters = Array.from({ length: 5 }, (_, index) => characterAt(index));
    saveCharacterCollection({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters,
      updatedAt: "2026-12-17T00:00:00.000Z",
    });
    seedSentinels();
    const sentinelBefore = sentinelRaw();
    const probe = instrumentedPorts(characters);
    const sessions = ["s1", "s2", "s3", "s4"];

    // 交错发起，模拟多个会话同时切换
    const tasks: Promise<CharacterSwitchResult>[] = [];
    for (let round = 0; round < 5; round += 1) {
      for (const sessionId of sessions) {
        tasks.push(
          runCharacterSwitchTransaction(
            { sessionId, characterId: characters[round].identity.characterId },
            { ports: probe.ports, now: NOW + round },
          ),
        );
      }
    }
    const results = await Promise.all(tasks);

    expect(results.filter((result) => result.ok)).toHaveLength(sessions.length);
    expect(
      results.filter((result) => !result.ok && result.code === "SUPERSEDED"),
    ).toHaveLength(sessions.length * 4);

    for (const sessionId of sessions) {
      const state = loadCharacterRuntimeState(sessionId);
      expect(state?.activeCharacterId).toBe("c4");
      expect(state?.runtimeStatus).toBe("ready");
      expect(state?.modelLoadingStatus).not.toBe("loading");
    }
    expect(listCharacterRuntimeStates()).toHaveLength(sessions.length);

    // 存储条目数量不随切换次数增长：1 个 runtime 集合 + 1 个会话集合 + 4 个既有业务 key
    const keys = Object.keys(localStorage).filter((key) => !key.startsWith("kimo_character_memory"));
    expect(keys).toEqual(
      expect.arrayContaining([CHARACTER_RUNTIME_KEY, "kimo_character_session_v1"]),
    );
    expect(keys.filter((key) => key.startsWith("kimo_character_runtime")).length).toBe(1);
    expect(sentinelRaw()).toEqual(sentinelBefore);
  });

  it("20 次切换后既有业务数据（聊天/知识库/学习/Anki）逐字节未变", async () => {
    const characters = Array.from({ length: 20 }, (_, index) => characterAt(index));
    saveCharacterCollection({
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      characters,
      updatedAt: "2026-12-17T00:00:00.000Z",
    });
    seedSentinels();
    const sentinelBefore = sentinelRaw();
    const probe = instrumentedPorts(characters);

    for (const item of characters) {
      const result = await runCharacterSwitchTransaction(
        { sessionId: "regression", characterId: item.identity.characterId },
        { ports: probe.ports, now: NOW },
      );
      expect(result.ok).toBe(true);
    }

    expect(sentinelRaw()).toEqual(sentinelBefore);
    expect(loadCharacterRuntimeState("regression")?.activeCharacterId).toBe("c19");
  });
});
