import { beforeEach, describe, expect, it } from "vitest";
import {
  bindChatCharacter,
  rebindChatCharacter,
  resolveChatCharacter,
} from "../character/chatBinding";
import { loadCharacterSessionState } from "../character/session";
import { saveCharacterCollection } from "../character/store";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";

const NOW = "2026-12-19T00:00:00.000Z";

function character(
  id: string,
  name: string,
  modelName: string,
  version = "1.2.0",
): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name,
      source: "official",
      version,
      createdAt: NOW,
      updatedAt: NOW,
    },
    profile: {},
    persona: {},
    knowledge: {},
    appearance: {
      models: [
        {
          modelId: `${id}-m1`,
          source: { type: "bestdori", modelName },
          default: true,
        },
      ],
      defaultModelId: `${id}-m1`,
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
    updatedAt: NOW,
  });
}

describe("chatBinding · 会话角色身份", () => {
  beforeEach(() => {
    localStorage.clear();
    seed([
      character("official-001", "香澄", "001_casual"),
      character("official-002", "多惠", "002_casual"),
    ]);
  });

  it("未绑定时用当前界面角色兜底，并标记 bound=false", () => {
    const binding = resolveChatCharacter("s-new", "001_casual");
    expect(binding).toMatchObject({
      characterId: "001_casual",
      model: "001_casual",
      bound: false,
    });
    expect(binding?.name).toBeTruthy();
  });

  it("绑定后解析到真实角色 ID 与人格版本", () => {
    const bound = bindChatCharacter("s1", "001_casual");
    expect(bound?.bound).toBe(true);
    expect(bound?.characterId).toBe("official-001");
    expect(bound?.personaVersion).toBe("1.2.0");
    // 已绑定不被覆盖
    const again = bindChatCharacter("s1", "002_casual");
    expect(again?.characterId).toBe("official-001");
  });

  it("会话之间彻底隔离：A 的绑定不会出现在 B", () => {
    bindChatCharacter("sA", "001_casual");
    bindChatCharacter("sB", "002_casual");
    expect(resolveChatCharacter("sA", "")?.characterId).toBe("official-001");
    expect(resolveChatCharacter("sB", "")?.characterId).toBe("official-002");
    expect(loadCharacterSessionState("sC")).toBeNull();
    // 未绑定会话只用自己的兜底角色
    expect(resolveChatCharacter("sC", "002_casual")?.characterId).toBe(
      "002_casual",
    );
  });

  it("用户切换角色（界面模型变化）时覆盖绑定并保留上一个角色", () => {
    bindChatCharacter("s1", "001_casual");
    const next = rebindChatCharacter("s1", "002_casual");
    expect(next).toMatchObject({
      characterId: "official-002",
      name: "多惠",
      model: "002_casual",
      hasModel: true,
      bound: true,
    });
    expect(loadCharacterSessionState("s1")).toMatchObject({
      activeCharacterId: "official-002",
      previousCharacterId: "official-001",
    });
    // 重复同步同一个模型不应反复改写 previous
    rebindChatCharacter("s1", "002_casual");
    expect(loadCharacterSessionState("s1")?.previousCharacterId).toBe(
      "official-001",
    );
  });

  it("未知界面模型也能安全兜底（不抛错、不编造角色）", () => {
    const binding = resolveChatCharacter("sX", "999_casual");
    expect(binding?.name).toBe("999_casual");
    expect(binding?.bound).toBe(false);
    expect(resolveChatCharacter("sX", "")).toBeNull();
  });
});
