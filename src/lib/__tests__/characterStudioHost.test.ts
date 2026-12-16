import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";
import {
  loadCharacterCollection,
  saveCharacterCollection,
} from "../character/store";
import {
  CharacterStudioError,
  createCustomCharacter,
  exportCharacterPackage,
  updateCustomCharacter,
  type CharacterStudioContext,
} from "../character/studio";
import {
  LOCAL_STUDIO_USER_ID,
  adoptLocalCharacterOwnership,
  buildStudioExport,
  characterSourceLabel,
  groupStudioCharacters,
  localStudioContext,
  previewStudioPackage,
  readStudioCharacters,
  studioErrorMessage,
} from "../characterStudioHost";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");
const CTX: CharacterStudioContext = { userId: LOCAL_STUDIO_USER_ID, now: NOW };

function legacyCharacter(
  id: string,
  source: CharacterRecord["identity"]["source"],
  ownerId?: string,
): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name: `角色 ${id}`,
      source,
      version: "1.0.0",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    profile: {},
    persona: {},
    knowledge: {},
    appearance: {
      models: [
        {
          modelId: `${id}-m0`,
          source: { type: "bestdori", modelName: `${id}_casual` },
        },
      ],
    },
    voice: {},
    relationships: {},
    metadata: {
      revision: 1,
      origin: { provider: "lumia" },
      ...(ownerId ? { ownerId } : {}),
    },
  };
}

function seed(characters: CharacterRecord[]): void {
  saveCharacterCollection({
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters,
    updatedAt: "",
  });
}

beforeEach(() => {
  localStorage.clear();
});

describe("Character Studio 宿主 · 本地身份与分组", () => {
  it("固定本地 userId，不生成随机身份", () => {
    expect(localStudioContext().userId).toBe(LOCAL_STUDIO_USER_ID);
    expect(localStudioContext(" s1 ").sessionId).toBe("s1");
  });

  it("按自定义（含 AI）/导入/官方分组，官方只读", () => {
    const groups = groupStudioCharacters([
      legacyCharacter("custom-1", "custom", LOCAL_STUDIO_USER_ID),
      legacyCharacter("ai-1", "ai-assisted", LOCAL_STUDIO_USER_ID),
      legacyCharacter("imported-1", "imported", LOCAL_STUDIO_USER_ID),
      legacyCharacter("official-1", "official"),
    ]);
    expect(groups.map((group) => group.id)).toEqual([
      "custom",
      "imported",
      "official",
    ]);
    expect(groups[0].characters.map((item) => item.identity.characterId)).toEqual([
      "custom-1",
      "ai-1",
    ]);
    expect(groups[1].characters).toHaveLength(1);
    expect(groups[2].readOnly).toBe(true);
    expect(groups[2].characters[0].identity.characterId).toBe("official-1");
  });

  it("来源文案覆盖四种来源", () => {
    expect(characterSourceLabel("official")).toBe("官方");
    expect(characterSourceLabel("imported")).toBe("导入");
    expect(characterSourceLabel("ai-assisted")).toBe("AI 辅助");
    expect(characterSourceLabel("custom")).toBe("自定义");
  });
});

describe("Character Studio 宿主 · 旧角色归属", () => {
  it("无 ownerId 的历史自定义角色补本地归属后可编辑", async () => {
    seed([legacyCharacter("legacy-1", "custom")]);
    const adopted = adoptLocalCharacterOwnership("legacy-1");
    expect(adopted?.metadata.ownerId).toBe(LOCAL_STUDIO_USER_ID);
    expect(
      loadCharacterCollection()?.characters[0].metadata.ownerId,
    ).toBe(LOCAL_STUDIO_USER_ID);

    const updated = await updateCustomCharacter(
      "legacy-1",
      { profile: { tagline: "改过的标语" } },
      { userId: LOCAL_STUDIO_USER_ID, now: NOW },
    );
    expect(updated.character.profile.tagline).toBe("改过的标语");
  });

  it("官方角色补归属时保持不变，已有归属不覆盖", () => {
    seed([
      legacyCharacter("official-1", "official"),
      legacyCharacter("mine-1", "custom", "other-user"),
    ]);
    expect(
      adoptLocalCharacterOwnership("official-1")?.metadata.ownerId,
    ).toBeUndefined();
    expect(
      adoptLocalCharacterOwnership("mine-1")?.metadata.ownerId,
    ).toBe("other-user");
    expect(adoptLocalCharacterOwnership("missing")).toBeNull();
  });
});

describe("Character Studio 宿主 · 角色包预览与导出", () => {
  it("预览通过时给出 Schema、来源、资源清单与降级提醒", async () => {
    seed([legacyCharacter("official-1", "official")]);
    const pkg = exportCharacterPackage("official-1", CTX);
    const preview = await previewStudioPackage(JSON.stringify(pkg));
    expect(preview.ok).toBe(true);
    expect(preview.package?.format).toBe(pkg.format);
    expect(preview.checks.map((check) => check.resource.kind)).toContain("model");
    expect(preview.warnings.join(" ")).toContain("官方");
  });

  it("非法 JSON / 错误格式返回明确原因而不是抛异常", async () => {
    const broken = await previewStudioPackage("{oops");
    expect(broken.ok).toBe(false);
    expect(broken.error).toContain("JSON");

    const wrong = await previewStudioPackage(JSON.stringify({ format: "x" }));
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain("Lumia");
  });

  it("已有同 id 时提示会自动改名", async () => {
    const created = await createCustomCharacter({ name: "重名角色" }, CTX);
    const pkg = exportCharacterPackage(created.identity.characterId, CTX);
    const preview = await previewStudioPackage(JSON.stringify(pkg));
    expect(preview.warnings.join(" ")).toContain("相同角色 id");
  });

  it("导出包不含 owner，且 readStudioCharacters 读到真实集合", async () => {
    const created = await createCustomCharacter({ name: "导出角色" }, CTX);
    const pkg = buildStudioExport(created.identity.characterId);
    expect(pkg.character.metadata.ownerId).toBeUndefined();
    expect(readStudioCharacters().map((item) => item.identity.characterId)).toContain(
      created.identity.characterId,
    );
  });
});

describe("Character Studio 宿主 · 错误文案", () => {
  it("服务层错误保留原因并带上资源路径", () => {
    const error = new CharacterStudioError("RESOURCE_MISSING", "资源不存在或不可用。", {
      resource: { path: "/models/a.model3.json" },
      reason: "resource-missing",
    });
    expect(studioErrorMessage(error)).toBe(
      "资源不存在或不可用。（/models/a.model3.json · resource-missing）",
    );
    expect(studioErrorMessage(new Error("普通错误"))).toBe("普通错误");
    expect(studioErrorMessage(null)).toBe("操作失败，请稍后重试");
  });
});
