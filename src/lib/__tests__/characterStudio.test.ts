import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_PACKAGE_FORMAT,
  CHARACTER_PACKAGE_VERSION,
  CharacterStudioError,
  bindCharacterAsset,
  bindCharacterModel,
  checkCharacterResources,
  confirmAiCharacterDraft,
  copyCharacter,
  createAiCharacterDraft,
  createCustomCharacter,
  deleteCustomCharacter,
  exportCharacterPackage,
  getStudioCharacter,
  importCharacterPackage,
  listCharacterVersions,
  listStudioCharacters,
  parseCharacterPackage,
  rollbackCharacter,
  unbindCharacterModel,
  updateCustomCharacter,
  type CharacterStudioContext,
} from "../character/studio";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";
import {
  loadCharacterCollection,
  saveCharacterCollection,
} from "../character/store";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

const U1: CharacterStudioContext = {
  userId: "user-1",
  sessionId: "session-1",
  now: NOW,
};
const U2: CharacterStudioContext = {
  userId: "user-2",
  sessionId: "session-2",
  now: NOW,
};

function model(modelId: string, path = `/models/${modelId}`) {
  return {
    modelId,
    label: modelId,
    source: { type: "local" as const, path },
    default: modelId.endsWith("-0"),
  };
}

function officialCharacter(
  id = "official-1",
  name = "官方角色",
  models = 1,
): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name,
      source: "official",
      version: "1.0.0",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    profile: { tagline: "官方" },
    persona: { personality: "官方人格" },
    knowledge: { entries: [] },
    appearance: {
      models: Array.from({ length: models }, (_, index) => model(`${id}-model-${index}`)),
    },
    voice: {},
    relationships: {},
    metadata: { revision: 1, origin: { provider: "lumia" } },
  };
}

function seedOfficial(character = officialCharacter()): void {
  saveCharacterCollection({
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters: [character],
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error("expected CharacterStudioError");
  } catch (error) {
    expect(error).toBeInstanceOf(CharacterStudioError);
    expect((error as CharacterStudioError).code).toBe(code);
  }
}

async function expectCodeAsync(
  fn: () => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await fn();
    throw new Error("expected CharacterStudioError");
  } catch (error) {
    expect(error).toBeInstanceOf(CharacterStudioError);
    expect((error as CharacterStudioError).code).toBe(code);
  }
}

beforeEach(() => {
  localStorage.clear();
});

describe("Character Studio · CRUD 与权限", () => {
  it("创建/编辑/复制/删除自定义角色，官方角色只读", async () => {
    seedOfficial();
    const created = await createCustomCharacter(
      { name: "我的角色", profile: { tagline: "v1" }, appearance: { models: [model("mine-0")] } },
      U1,
    );
    expect(created.identity.source).toBe("custom");
    expect(created.metadata.ownerId).toBe("user-1");
    expect(created.metadata.revision).toBe(1);

    const updated = await updateCustomCharacter(
      created.identity.characterId,
      { profile: { tagline: "v2" }, changeNote: "改标语" },
      U1,
    );
    expect(updated.character.profile.tagline).toBe("v2");
    expect(updated.character.metadata.revision).toBe(2);
    expect(updated.character.identity.version).toBe("1.0.1");
    expect(updated.changedFields).toContain("profile");

    const copy = await copyCharacter("official-1", U1, { name: "官方副本" });
    expect(copy.identity.source).toBe("custom");
    expect(copy.metadata.ownerId).toBe("user-1");
    expect(copy.metadata.derivedFrom).toBe("official-1");
    expect(copy.identity.characterId).not.toBe("official-1");

    await expectCodeAsync(
      () =>
        updateCustomCharacter("official-1", { profile: { tagline: "x" } }, U1),
      "IMMUTABLE_OFFICIAL",
    );
    expectCode(() => deleteCustomCharacter("official-1", U1), "IMMUTABLE_OFFICIAL");

    expect(deleteCustomCharacter(created.identity.characterId, U1)).toBe(true);
    expectCode(() => getStudioCharacter(created.identity.characterId, U1), "NOT_FOUND");
  });

  it("用户/会话隔离：他人私有角色不可见，会话级角色只在本会话可见", async () => {
    seedOfficial();
    const mine = await createCustomCharacter({ name: "私有角色" }, U1);
    expect(listStudioCharacters(U2).map((item) => item.identity.characterId)).not.toContain(
      mine.identity.characterId,
    );
    expectCode(() => getStudioCharacter(mine.identity.characterId, U2), "NOT_FOUND");
    await expectCodeAsync(
      () => updateCustomCharacter(mine.identity.characterId, { profile: { tagline: "x" } }, U2),
      "UNAUTHORIZED",
    );

    const sessionScoped = await createCustomCharacter(
      { name: "会话角色", scope: "session" },
      U1,
    );
    expect(getStudioCharacter(sessionScoped.identity.characterId, U1).identity.name).toBe(
      "会话角色",
    );
    expectCode(
      () =>
        getStudioCharacter(sessionScoped.identity.characterId, {
          ...U1,
          sessionId: "other-session",
        }),
      "NOT_FOUND",
    );
    await expectCodeAsync(
      () => createCustomCharacter({ name: "无用户" }, { ...U1, userId: "" }),
      "UNAUTHORIZED",
    );
    await expectCodeAsync(
      () =>
        createCustomCharacter(
          { name: "只读" },
          { ...U1, permission: "read" },
        ),
      "UNAUTHORIZED",
    );
  });

  it("乐观并发：revision 不匹配返回 VERSION_CONFLICT", async () => {
    const created = await createCustomCharacter({ name: "版本角色" }, U1);
    await updateCustomCharacter(
      created.identity.characterId,
      { profile: { tagline: "v2" } },
      U1,
    );
    await expectCodeAsync(
      () =>
        updateCustomCharacter(
          created.identity.characterId,
          { profile: { tagline: "v3" }, expectedRevision: 1 },
          U1,
        ),
      "VERSION_CONFLICT",
    );
  });
});

describe("Character Studio · 版本与回滚", () => {
  it("记录版本/人格版本与变更字段，可回滚到上一版或指定版本", async () => {
    const created = await createCustomCharacter(
      {
        name: "历史角色",
        profile: { tagline: "v1" },
        persona: { personality: "p1" },
      },
      U1,
    );
    await updateCustomCharacter(
      created.identity.characterId,
      { profile: { tagline: "v2" } },
      U1,
    );
    await updateCustomCharacter(
      created.identity.characterId,
      { persona: { personality: "p2" } },
      U1,
    );
    const versions = listCharacterVersions(created.identity.characterId, U1);
    expect(versions).toHaveLength(3);
    expect(versions.at(-1)).toMatchObject({
      characterVersion: "1.0.2",
      personaVersion: "1.0.1",
      action: "update",
    });
    expect(versions.at(-1)?.changedFields).toContain("persona");

    const previous = rollbackCharacter(created.identity.characterId, U1);
    expect(previous.character.profile.tagline).toBe("v2");
    expect(previous.character.persona.personality).toBe("p1");
    expect(previous.character.metadata.revision).toBe(4);
    expect(listCharacterVersions(created.identity.characterId, U1)).toHaveLength(4);

    const first = rollbackCharacter(created.identity.characterId, U1, { version: 1 });
    expect(first.character.profile.tagline).toBe("v1");
    expect(first.character.identity.version).toBe("1.0.0");
    expect(first.character.metadata.revision).toBe(5);
    expect(first.restoredFrom).toBe(1);
  });

  it("官方角色不可回滚；无历史返回 NO_DATA", async () => {
    seedOfficial();
    expectCode(() => rollbackCharacter("official-1", U1), "IMMUTABLE_OFFICIAL");

    const created = await createCustomCharacter({ name: "单版本角色" }, U1);
    expectCode(
      () => rollbackCharacter(created.identity.characterId, U1),
      "NO_DATA",
    );
  });
});

describe("Character Studio · 资源管理", () => {
  it("一角色多模型、无模型、头像/立绘/背景绑定与解绑", async () => {
    const created = await createCustomCharacter({ name: "资源角色" }, U1);
    expect(created.appearance.models).toHaveLength(0);

    const first = await bindCharacterModel(
      created.identity.characterId,
      { model: model("r-0") },
      U1,
    );
    expect(first.character.appearance.models).toHaveLength(1);
    const second = await bindCharacterModel(
      created.identity.characterId,
      { model: model("r-1") },
      U1,
    );
    expect(second.character.appearance.models).toHaveLength(2);

    await expectCodeAsync(
      () =>
        bindCharacterModel(
          created.identity.characterId,
          {
            model: {
              modelId: "bad",
              source: { type: "url", url: "https://evil.example/model" },
            },
          },
          U1,
        ),
      "UNTRUSTED_PATH",
    );

    const withAssets = await bindCharacterAsset(
      created.identity.characterId,
      "avatar",
      "/assets/avatar.png",
      U1,
    );
    expect(withAssets.character.profile.avatarUrl).toBe("/assets/avatar.png");
    const portrait = await bindCharacterAsset(
      created.identity.characterId,
      "portrait",
      "/assets/portrait.png",
      U1,
    );
    expect(portrait.character.profile.portraitUrl).toBe("/assets/portrait.png");
    const background = await bindCharacterAsset(
      created.identity.characterId,
      "background",
      "/assets/bg.png",
      U1,
    );
    expect(background.character.appearance.backgroundUrl).toBe("/assets/bg.png");

    const one = await unbindCharacterModel(created.identity.characterId, "r-0", U1);
    expect(one.character.appearance.models).toHaveLength(1);
    const none = await unbindCharacterModel(created.identity.characterId, "r-1", U1);
    expect(none.character.appearance.models).toHaveLength(0);

    const checks = await checkCharacterResources(none.character);
    expect(checks.every((check) => check.valid)).toBe(true);
  });
});

describe("Character Studio · 角色包", () => {
  it("导出/导入往返，资源清单、来源与 owner 重写", async () => {
    seedOfficial();
    const created = await createCustomCharacter(
      {
        name: "包角色",
        profile: { tagline: "package", avatarUrl: "/assets/a.png", portraitUrl: "/assets/p.png" },
        appearance: { models: [model("pkg-0"), model("pkg-1")] },
      },
      U1,
    );
    const pkg = exportCharacterPackage(created.identity.characterId, U1);
    expect(pkg).toMatchObject({
      format: CHARACTER_PACKAGE_FORMAT,
      packageVersion: CHARACTER_PACKAGE_VERSION,
      source: "custom",
    });
    expect(pkg.character.metadata.ownerId).toBeUndefined();
    expect(pkg.resources.map((item) => item.kind)).toEqual(
      expect.arrayContaining(["avatar", "portrait", "model"]),
    );

    const imported = await importCharacterPackage(pkg, U2, {
      resourceExists: () => true,
    });
    expect(imported.character.identity.source).toBe("imported");
    expect(imported.character.metadata.ownerId).toBe("user-2");
    expect(imported.character.profile.tagline).toBe("package");
    expect(imported.character.appearance.models).toHaveLength(2);
    expect(imported.warnings).toContain("character-id-remapped");
    expect(getStudioCharacter(imported.character.identity.characterId, U2).identity.name).toBe(
      "包角色",
    );
  });

  it("导入官方来源包只落为 imported，不继承 official", async () => {
    seedOfficial();
    const pkg = exportCharacterPackage("official-1", U1);
    const imported = await importCharacterPackage(
      { ...pkg, source: "official" },
      U2,
      { resourceExists: () => true },
    );
    expect(imported.character.identity.source).toBe("imported");
    expect(imported.warnings).toContain("official-source-downgraded-to-imported");
  });

  it("非法格式/版本/schema/危险字段/路径被拒绝", async () => {
    seedOfficial();
    expectCode(
      () => parseCharacterPackage({ format: "other" }),
      "INVALID_PACKAGE",
    );
    const valid = exportCharacterPackage("official-1", U1);
    expectCode(
      () => parseCharacterPackage({ ...valid, packageVersion: 99 }),
      "INVALID_PACKAGE",
    );
    expectCode(
      () =>
        parseCharacterPackage({
          ...valid,
          character: { ...valid.character, persona: null },
        }),
      "INVALID_PACKAGE",
    );
    expectCode(
      () =>
        parseCharacterPackage({
          ...valid,
          resources: [
            {
              id: "bad",
              kind: "model",
              path: "javascript:alert(1)",
              required: true,
              source: "custom",
            },
          ],
        }),
      "UNTRUSTED_PATH",
    );
    expectCode(
      () =>
        parseCharacterPackage({
          ...valid,
          resources: [
            {
              id: "bad-host",
              kind: "model",
              path: "https://evil.example/model",
              required: true,
              source: "custom",
            },
          ],
        }),
      "UNTRUSTED_PATH",
    );

    const dangerous = JSON.parse(
      JSON.stringify({ ...valid, script: "alert(1)" }),
    ) as unknown;
    expectCode(() => parseCharacterPackage(dangerous), "INVALID_PACKAGE");
  });

  it("必需资源不存在时拒绝导入；可选资源缺失只给 warning", async () => {
    seedOfficial();
    const pkg = exportCharacterPackage("official-1", U1);
    await expectCodeAsync(
      () =>
        importCharacterPackage(pkg, U2, {
          resourceExists: (resource) => resource.kind !== "model",
        }),
      "RESOURCE_MISSING",
    );

    const withOptional = {
      ...pkg,
      resources: [
        ...pkg.resources,
        {
          id: "optional",
          kind: "avatar" as const,
          path: "/assets/optional.png",
          required: false,
          source: "official" as const,
        },
      ],
    };
    const imported = await importCharacterPackage(withOptional, U2, {
      resourceExists: (resource) => resource.id !== "optional",
    });
    expect(imported.warnings).toContain("optional-resource-missing:optional");
  });
});

describe("Character Studio · AI 草稿", () => {
  it("草稿不落库，未确认拒绝，确认后标记 ai-assisted 且非官方", async () => {
    seedOfficial();
    const before = loadCharacterCollection()?.characters.length ?? 0;
    const draft = createAiCharacterDraft(
      { name: "AI 角色", prompt: "温柔的前辈" },
      U1,
      { profile: { tagline: "AI 标语" }, model: "demo-model" },
    );
    expect(draft.status).toBe("ai-generated");
    expect(draft.confirmed).toBe(false);
    expect(draft.source).toBe("ai-assisted");
    expect(loadCharacterCollection()?.characters.length ?? 0).toBe(before);

    await expectCodeAsync(
      () => confirmAiCharacterDraft(draft, U1, { confirmed: false }),
      "AI_CONFIRMATION_REQUIRED",
    );
    expect(loadCharacterCollection()?.characters.length ?? 0).toBe(before);

    const confirmed = await confirmAiCharacterDraft(draft, U1, {
      confirmed: true,
      name: "确认后的 AI 角色",
    });
    expect(confirmed.identity.source).toBe("ai-assisted");
    expect(confirmed.identity.name).toBe("确认后的 AI 角色");
    expect(confirmed.metadata.aiAssisted).toMatchObject({
      model: "demo-model",
      fields: expect.arrayContaining(["profile", "persona"]),
    });
    expect(confirmed.metadata.ownerId).toBe("user-1");
  });
});
