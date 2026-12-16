import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_RUNTIME_SCHEMA_VERSION,
  CharacterRuntimePortError,
  clearCharacterRuntimeState,
  createDefaultCharacterRuntimePorts,
  loadCharacterRuntimeState,
  recoverCharacterSession,
  resetCharacterRuntimeTransactionForTests,
  runCharacterSwitchTransaction,
  saveCharacterRuntimeState,
  syncRuntimeRelationshipMemory,
  type CharacterRuntimePorts,
  type CharacterRuntimeState,
  type CharacterSwitchRequest,
} from "../character/runtime";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";
import { saveCharacterCollection } from "../character/store";
import { saveCharacterMemory } from "../character/memory";
import {
  loadCharacterSessionState,
  saveCharacterSessionState,
} from "../character/session";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

function character(
  id: string,
  name: string,
  modelCount = 1,
  version = "2.0.0",
): CharacterRecord {
  const models = Array.from({ length: modelCount }, (_, index) => ({
    modelId: `${id}-model-${index}`,
    label: `模型 ${index + 1}`,
    source: { type: "local" as const, path: `/models/${id}-${index}` },
    default: index === 0,
  }));
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name,
      source: "official",
      version,
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
    profile: { series: "测试系列" },
    persona: { personality: `${name}的性格`, tone: "自然" },
    knowledge: {},
    appearance: {
      models,
      ...(models.length > 0 ? { defaultModelId: models[0].modelId } : {}),
    },
    voice: {},
    relationships: {},
    metadata: { revision: 1, origin: { provider: "lumia" } },
  };
}

function seed(characters: readonly CharacterRecord[]): void {
  saveCharacterCollection({
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters,
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
}

function ports(
  resolver: (request: CharacterSwitchRequest) => CharacterRecord,
  overrides: Partial<CharacterRuntimePorts> = {},
): CharacterRuntimePorts {
  return {
    resolveCharacter: (request) => resolver(request),
    validateProfile: () => {},
    buildPersona: (target) => ({ personaVersion: target.identity.version }),
    prepareModel: (target) => ({
      status: "ready",
      modelId: target.appearance.models[0]?.modelId || `${target.identity.characterId}-model`,
    }),
    updateLive2D: () => {},
    ...overrides,
  };
}

function resolveById(characters: readonly CharacterRecord[]) {
  return (request: CharacterSwitchRequest): CharacterRecord => {
    const found = characters.find(
      (item) => item.identity.characterId === request.characterId,
    );
    if (!found) throw new CharacterRuntimePortError("NOT_FOUND", "未找到角色");
    return found;
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

beforeEach(() => {
  localStorage.clear();
  resetCharacterRuntimeTransactionForTests();
});

describe("Session Runtime · 会话隔离与恢复", () => {
  it("多会话各自保存 active/previous/personaVersion，历史会话回到原角色", async () => {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    seed([a, b]);
    const first = ports(resolveById([a, b]));

    const s1 = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: first, now: NOW },
    );
    const s2 = await runCharacterSwitchTransaction(
      { sessionId: "s2", characterId: "b" },
      { ports: first, now: NOW },
    );

    expect(s1.ok).toBe(true);
    expect(s2.ok).toBe(true);
    expect(loadCharacterRuntimeState("s1")).toMatchObject({
      activeCharacterId: "a",
      previousCharacterId: "",
      personaVersion: "2.0.0",
      modelLoadingStatus: "ready",
      runtimeStatus: "ready",
    });
    expect(loadCharacterRuntimeState("s2")).toMatchObject({
      activeCharacterId: "b",
      previousCharacterId: "",
      personaVersion: "2.0.0",
    });

    const r1 = recoverCharacterSession("s1", NOW);
    const r2 = recoverCharacterSession("s2", NOW);
    expect(r1.status).toBe("restored");
    expect(r1.state?.activeCharacterId).toBe("a");
    expect(r2.status).toBe("restored");
    expect(r2.state?.activeCharacterId).toBe("b");
  });

  it("切换只更新 runtime/legacy，不清空历史消息、知识库、学习库、Anki", async () => {
    const a = character("a", "香澄");
    seed([a]);
    const sentinels: Record<string, string> = {
      kimo_chat_sessions_page_1: JSON.stringify([{ id: "msg-1", content: "历史消息" }]),
      kimo_kb_entries: JSON.stringify([{ id: "kb-1", title: "知识库" }]),
      kimo_study_state: JSON.stringify({ streak: 3 }),
      kimo_study_cards: JSON.stringify([{ id: "card-1" }]),
      kimo_anki_cards: JSON.stringify([{ id: "anki-1" }]),
    };
    for (const [key, value] of Object.entries(sentinels)) localStorage.setItem(key, value);

    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: ports(resolveById([a])), now: NOW },
    );
    expect(result.ok).toBe(true);
    for (const [key, value] of Object.entries(sentinels)) {
      expect(localStorage.getItem(key)).toBe(value);
    }
  });

  it("角色被删除：有 previous 回到 previous（degraded），都没有则 failed", async () => {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    seed([a, b]);
    const p = ports(resolveById([a, b]));

    const first = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: p, now: NOW },
    );
    const second = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      { ports: p, now: NOW },
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);

    seed([a]);
    const recovered = recoverCharacterSession("s1", NOW);
    expect(recovered.status).toBe("degraded");
    expect(recovered.reason).toBe("active-character-missing");
    expect(recovered.state?.activeCharacterId).toBe("a");
    expect(recovered.state?.runtimeStatus).toBe("degraded");

    seed([]);
    const failed = recoverCharacterSession("s1", NOW);
    expect(failed.status).toBe("failed");
    expect(failed.state?.activeCharacterId).toBe("");
    expect(failed.state?.runtimeStatus).toBe("failed");
  });

  it("兼容 Phase 3 legacy 会话状态并可恢复", () => {
    const a = character("a", "香澄");
    seed([a]);
    saveCharacterSessionState({
      schemaVersion: 1,
      sessionId: "legacy",
      activeCharacterId: "a",
      previousCharacterId: "",
      personaVersion: "2.0.0",
      updatedAt: "2026-12-17T00:00:00.000Z",
      updatedBy: "agent",
    });

    const migrated = recoverCharacterSession("legacy", NOW);
    expect(migrated.status).toBe("restored");
    expect(migrated.state?.activeCharacterId).toBe("a");
    expect(migrated.state?.runtimeStatus).toBe("ready");
  });
});

describe("Session Runtime · 切换事务", () => {
  it("成功路径按 REQUEST→…→GENERATE_RESPONSE 记录阶段，并写入 previous", async () => {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    seed([a, b]);
    const p = ports(resolveById([a, b]));

    const first = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: p, now: NOW },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.stages.map((stage) => stage.stage)).toEqual([
      "REQUEST",
      "RESOLVE",
      "VALIDATE_PROFILE",
      "BUILD_PERSONA",
      "PREPARE_MODEL",
      "COMMIT_SESSION_STATE",
      "UPDATE_LIVE2D",
      "GENERATE_RESPONSE",
    ]);
    expect(first.stages.at(-1)?.status).toBe("skipped");
    expect(first.state).toMatchObject({
      activeCharacterId: "a",
      previousCharacterId: "",
      runtimeStatus: "ready",
      modelLoadingStatus: "ready",
      revision: 1,
    });

    const second = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      { ports: p, now: NOW },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.state.previousCharacterId).toBe("a");
    expect(second.state.revision).toBe(2);
    expect(loadCharacterSessionState("s1")?.activeCharacterId).toBe("b");
  });

  it("模型缺失时成功降级为纯对话", async () => {
    const a = character("a", "香澄");
    seed([a]);
    const p = ports(resolveById([a]), {
      prepareModel: () => ({ status: "missing", reason: "no-model" }),
    });
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: p, now: NOW },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.runtimeStatus).toBe("degraded");
    expect(result.state.modelLoadingStatus).toBe("missing");
    expect(result.state.lastError).toBe("no-model");
    expect(result.stages.find((stage) => stage.stage === "PREPARE_MODEL")?.message).toContain(
      "降级",
    );
  });
});

describe("Session Runtime · 失败矩阵与回滚", () => {
  async function seedActiveA() {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    seed([a, b]);
    const p = ports(resolveById([a, b]));
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: p, now: NOW },
    );
    expect(result.ok).toBe(true);
    return { a, b, p };
  }

  it("人格构建失败：不提交，原角色保持", async () => {
    const { b, p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          buildPersona: () => {
            throw new Error("persona build failed");
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({
      ok: false,
      code: "PERSONA_BUILD_FAILED",
      stage: "BUILD_PERSONA",
    });
    if (result.ok) return;
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
    expect(result.rollback.stateRestored).toBe(false);
  });

  it("模型加载失败 / 资源失败：不提交，原角色保持", async () => {
    const { b, p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          prepareModel: () => {
            throw new Error("model load failed");
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({
      ok: false,
      code: "MODEL_LOAD_FAILED",
      stage: "PREPARE_MODEL",
    });
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");

    const failed = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          prepareModel: () => ({ status: "failed", reason: "resource unavailable" }),
        },
        now: NOW,
      },
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.code).toBe("MODEL_LOAD_FAILED");
  });

  it("网络异常在 RESOLVE 阶段返回 NETWORK_ERROR", async () => {
    const { p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => {
            throw new Error("network timeout while fetching character");
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({ ok: false, code: "NETWORK_ERROR", stage: "RESOLVE" });
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
  });

  it("UPDATE_LIVE2D 失败：回滚到原角色并调用模型回滚端口", async () => {
    const { b, p } = await seedActiveA();
    let rolledBack = false;
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          updateLive2D: () => {
            throw new Error("live2d update failed");
          },
          rollbackModel: () => {
            rolledBack = true;
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({
      ok: false,
      code: "LIVE2D_UPDATE_FAILED",
      stage: "UPDATE_LIVE2D",
    });
    if (result.ok) return;
    expect(result.rollback.stateRestored).toBe(true);
    expect(result.rollback.modelRolledBack).toBe(true);
    expect(rolledBack).toBe(true);
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
  });

  it("GENERATE_RESPONSE 失败：提交后仍回滚", async () => {
    const { b, p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          generateResponse: () => {
            throw new Error("response generation failed");
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({
      ok: false,
      code: "RESPONSE_FAILED",
      stage: "GENERATE_RESPONSE",
    });
    if (result.ok) return;
    expect(result.rollback.stateRestored).toBe(true);
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
  });

  it("目标角色在切换过程中被删除：COMMIT 前失败，原角色保持", async () => {
    const { a, b, p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          prepareModel: () => {
            // 模拟加载期间角色库被修改
            seed([a]);
            return { status: "ready", modelId: "b-model" };
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({ ok: false, code: "CHARACTER_DELETED" });
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
  });

  it("PROFILE_INVALID 在提交前失败", async () => {
    const { b, p } = await seedActiveA();
    const result = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...p,
          resolveCharacter: () => b,
          validateProfile: () => {
            throw new CharacterRuntimePortError("PROFILE_INVALID", "资料不完整");
          },
        },
        now: NOW,
      },
    );
    expect(result).toMatchObject({ ok: false, code: "PROFILE_INVALID", stage: "VALIDATE_PROFILE" });
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
  });
});

describe("Session Runtime · 竞态与并行", () => {
  it("连续快速切换：旧事务 SUPERSEDED，不覆盖新事务", async () => {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    const c = character("c", "里美");
    seed([a, b, c]);
    const base = ports(resolveById([a, b, c]));
    await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: base, now: NOW },
    );

    const gate = deferred<{ status: "ready"; modelId: string }>();
    const reachedPrepare = deferred<void>();
    const first = runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "b" },
      {
        ports: {
          ...base,
          resolveCharacter: () => b,
          prepareModel: () => {
            reachedPrepare.resolve();
            return gate.promise;
          },
        },
        now: NOW,
      },
    );
    await reachedPrepare.promise;

    const second = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "c" },
      { ports: { ...base, resolveCharacter: () => c }, now: NOW },
    );
    expect(second.ok).toBe(true);
    gate.resolve({ status: "ready", modelId: "b-model" });
    const firstResult = await first;

    expect(firstResult).toMatchObject({ ok: false, code: "SUPERSEDED" });
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("c");
  });

  it("多会话并行切换互不影响", async () => {
    const a = character("a", "香澄");
    const b = character("b", "多惠");
    seed([a, b]);
    const base = ports(resolveById([a, b]));
    const [s1, s2] = await Promise.all([
      runCharacterSwitchTransaction(
        { sessionId: "s1", characterId: "a" },
        { ports: base, now: NOW },
      ),
      runCharacterSwitchTransaction(
        { sessionId: "s2", characterId: "b" },
        { ports: base, now: NOW },
      ),
    ]);
    expect(s1.ok).toBe(true);
    expect(s2.ok).toBe(true);
    expect(loadCharacterRuntimeState("s1")?.activeCharacterId).toBe("a");
    expect(loadCharacterRuntimeState("s2")?.activeCharacterId).toBe("b");
  });
});

describe("Session Runtime · 关系记忆与默认端口", () => {
  it("关系记忆按会话隔离并同步到 runtime 快照", async () => {
    const a = character("a", "香澄");
    seed([a]);
    const base = ports(resolveById([a]));
    await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: base, now: NOW },
    );
    await runCharacterSwitchTransaction(
      { sessionId: "s2", characterId: "a" },
      { ports: base, now: NOW },
    );

    saveCharacterMemory({
      characterId: "a",
      content: "s1 的约定",
      sessionId: "s1",
      source: "user",
      now: NOW,
    });
    saveCharacterMemory({
      characterId: "a",
      content: "s2 的约定",
      sessionId: "s2",
      source: "user",
      now: NOW,
    });
    syncRuntimeRelationshipMemory("s1", "a", NOW);
    syncRuntimeRelationshipMemory("s2", "a", NOW);

    expect(loadCharacterRuntimeState("s1")?.relationshipMemory.map((item) => item.content)).toEqual([
      "s1 的约定",
    ]);
    expect(loadCharacterRuntimeState("s2")?.relationshipMemory.map((item) => item.content)).toEqual([
      "s2 的约定",
    ]);
  });

  it("默认端口：无模型/无加载器时降级，有 loader 时 ready，loader 网络错误失败", async () => {
    const noModel = character("no-model", "无模型", 0);
    seed([noModel]);
    const missing = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "no-model" },
      { ports: createDefaultCharacterRuntimePorts(), now: NOW },
    );
    expect(missing.ok).toBe(true);
    if (missing.ok) {
      expect(missing.state.modelLoadingStatus).toBe("missing");
      expect(missing.state.runtimeStatus).toBe("degraded");
    }

    const withModel = character("with-model", "有模型", 1);
    seed([withModel]);
    const ready = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "with-model" },
      {
        ports: createDefaultCharacterRuntimePorts({
          modelLoader: () => {},
        }),
        now: NOW,
      },
    );
    expect(ready.ok).toBe(true);
    if (ready.ok) {
      expect(ready.state.modelLoadingStatus).toBe("ready");
      expect(ready.state.runtimeStatus).toBe("ready");
    }

    const network = await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "with-model" },
      {
        ports: createDefaultCharacterRuntimePorts({
          modelLoader: () => {
            throw new Error("network timeout loading model");
          },
        }),
        now: NOW,
      },
    );
    expect(network.ok).toBe(false);
    if (!network.ok) expect(network.code).toBe("NETWORK_ERROR");
  });

  it("runtime state 恢复中间态 switching，不残留错误状态", () => {
    const a = character("a", "香澄");
    seed([a]);
    const state: CharacterRuntimeState = {
      schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
      sessionId: "s1",
      activeCharacterId: "a",
      previousCharacterId: "",
      personaVersion: "2.0.0",
      activeModelId: "a-model-0",
      relationshipMemory: [],
      runtimeStatus: "switching",
      modelLoadingStatus: "loading",
      lastError: null,
      revision: 3,
      updatedAt: "2026-12-17T00:00:00.000Z",
      updatedBy: "agent",
    };
    saveCharacterRuntimeState(state);
    const recovered = recoverCharacterSession("s1", NOW);
    expect(recovered.status).toBe("restored");
    expect(recovered.repaired).toBe(true);
    expect(recovered.state?.runtimeStatus).not.toBe("switching");
    expect(recovered.state?.modelLoadingStatus).toBe("unloaded");
  });

  it("clearCharacterRuntimeState 清理 runtime 与 legacy，不影响其他会话", async () => {
    const a = character("a", "香澄");
    seed([a]);
    const base = ports(resolveById([a]));
    await runCharacterSwitchTransaction(
      { sessionId: "s1", characterId: "a" },
      { ports: base, now: NOW },
    );
    await runCharacterSwitchTransaction(
      { sessionId: "s2", characterId: "a" },
      { ports: base, now: NOW },
    );
    expect(clearCharacterRuntimeState("s1")).toBe(true);
    expect(loadCharacterRuntimeState("s1")).toBeNull();
    expect(loadCharacterRuntimeState("s2")?.activeCharacterId).toBe("a");
  });
});
