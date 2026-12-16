import { beforeEach, describe, expect, it } from "vitest";

import {
  buildCharacterKnowledgeBoundary,
  deleteCharacterKnowledge,
  deriveCharacterKnowledge,
  loadCharacterKnowledge,
  nextKnowledgeVersion,
  queryCharacterRelationships,
  resetCharacterSemanticRetrieverForTests,
  retrieveCharacterKnowledge,
  saveCharacterKnowledge,
  setCharacterSemanticRetriever,
  type CharacterKnowledgeCollectionRecord,
  type CharacterKnowledgeItem,
  type CharacterKnowledgeRecord,
  type CharacterKnowledgeSource,
} from "../character/knowledge";
import { CHARACTER_KNOWLEDGE_SCHEMA_VERSION } from "../character/knowledge/types";
import { CHARACTER_SCHEMA_VERSION, type CharacterRecord } from "../character/types";

const NOW = "2026-12-17T00:00:00.000Z";

function item(
  id: string,
  layer: CharacterKnowledgeItem["layer"],
  title: string,
  content: string,
  source: CharacterKnowledgeSource = "official",
  extra: Partial<CharacterKnowledgeItem> = {},
): CharacterKnowledgeItem {
  return { id, layer, title, content, source, ...extra };
}

function record(
  characterId: string,
  characterName: string,
  items: readonly CharacterKnowledgeItem[],
  knowledgeVersion = "1.0.0",
): CharacterKnowledgeRecord {
  return {
    schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION,
    characterId,
    characterName,
    personaVersion: "1.0.0",
    knowledgeVersion,
    updatedAt: NOW,
    items,
  };
}

function collection(
  records: readonly CharacterKnowledgeRecord[],
): CharacterKnowledgeCollectionRecord {
  return { schemaVersion: CHARACTER_KNOWLEDGE_SCHEMA_VERSION, updatedAt: NOW, records };
}

function character(
  id: string,
  name: string,
  extras: Partial<CharacterRecord> = {},
): CharacterRecord {
  return {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    identity: {
      characterId: id,
      name,
      source: "official",
      version: "1.0.0",
      createdAt: NOW,
      updatedAt: NOW,
    },
    profile: {},
    persona: {},
    knowledge: {},
    appearance: { models: [] },
    voice: {},
    relationships: {},
    metadata: { revision: 1, origin: { provider: "lumia" } },
    ...extras,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetCharacterSemanticRetrieverForTests();
});

describe("Character Knowledge · 角色限定与三层", () => {
  it("只返回指定 characterId 的知识，同名条目不串角色", async () => {
    const data = collection([
      record("official-001", "香澄", [item("lore-1", "lore", "乐队", "香澄是主唱")]),
      record("official-002", "多惠", [item("lore-1", "lore", "乐队", "多惠是吉他手")]),
    ]);
    const characters = [
      character("official-001", "香澄"),
      character("official-002", "多惠"),
    ];

    const result = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "主唱" },
      { collection: data, characters },
    );

    expect(result.status).toBe("hit");
    expect(result.characterId).toBe("official-001");
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe("official-001:lore-1");
    expect(result.items.every((hit) => hit.characterId === "official-001")).toBe(true);
    expect(result.items[0]?.snippet).toContain("主唱");
  });

  it("L1/L2/L3 可按 layer 过滤，命中带层标签", async () => {
    const data = collection([
      record("official-001", "香澄", [
        item("profile-1", "profile", "基本档案", "香澄 16 岁"),
        item("lore-1", "lore", "性格", "香澄 元气"),
        item("world-1", "world", "世界观", "香澄 所在乐队"),
      ]),
    ]);
    const characters = [character("official-001", "香澄")];

    const all = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "香澄", limit: 10 },
      { collection: data, characters },
    );
    expect(all.status).toBe("hit");
    expect(all.items).toHaveLength(3);
    expect(new Set(all.items.map((hit) => hit.layer))).toEqual(
      new Set(["profile", "lore", "world"]),
    );

    const loreOnly = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "香澄", layers: ["lore"] },
      { collection: data, characters },
    );
    expect(loreOnly.items).toHaveLength(1);
    expect(loreOnly.items[0]?.layer).toBe("lore");
  });

  it("来源 official/user/ai-generated 原样透出，并可按来源关闭", async () => {
    const data = collection([
      record("official-001", "香澄", [
        item("official-1", "lore", "官方资料", "擅长吉他", "official"),
        item("user-1", "lore", "用户补充", "喜欢弹吉他", "user"),
        item("ai-1", "lore", "AI 整理", "吉他练习记录", "ai-generated"),
      ]),
    ]);
    const characters = [character("official-001", "香澄")];

    const all = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "吉他", limit: 10 },
      { collection: data, characters },
    );
    expect(all.items).toHaveLength(3);
    expect(new Set(all.items.map((hit) => hit.source))).toEqual(
      new Set(["official", "user", "ai-generated"]),
    );
    expect(all.citations.find((cite) => cite.itemId === "ai-1")?.source).toBe("ai-generated");

    const noAi = await retrieveCharacterKnowledge(
      {
        characterId: "official-001",
        query: "吉他",
        limit: 10,
        access: { allowAiGenerated: false },
      },
      { collection: data, characters },
    );
    expect(noAi.items.some((hit) => hit.source === "ai-generated")).toBe(false);
    expect(noAi.denied.find((denied) => denied.itemId === "ai-1")?.reason).toBe("source");
  });

  it("restricted 条目默认不返回，显式授权后才可见", async () => {
    const data = collection([
      record("official-001", "香澄", [
        item("secret-1", "lore", "隐藏设定", "秘密的吉他", "user", {
          visibility: "restricted",
        }),
      ]),
    ]);
    const characters = [character("official-001", "香澄")];

    const denied = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "秘密" },
      { collection: data, characters },
    );
    expect(denied.status).toBe("miss");
    expect(denied.missReason).toBe("permission-denied");
    expect(denied.denied[0]?.reason).toBe("visibility");

    const allowed = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "秘密", access: { allowRestricted: true } },
      { collection: data, characters },
    );
    expect(allowed.status).toBe("hit");
    expect(allowed.items[0]?.itemId).toBe("secret-1");
  });
});

describe("Character Knowledge · 未命中和消歧", () => {
  it("无知识行 / 空知识 / 无匹配 / 空查询分别返回明确 miss", async () => {
    const characters = [character("official-001", "香澄")];
    const empty = collection([]);

    const noKnowledge = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "吉他" },
      { collection: empty, characters },
    );
    expect(noKnowledge.status).toBe("miss");
    expect(noKnowledge.missReason).toBe("no-knowledge");
    expect(noKnowledge.items).toEqual([]);

    const noTableYet = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "吉他" },
      { collection: null, characters },
    );
    expect(noTableYet.missReason).toBe("no-knowledge");

    const emptyRecord = collection([record("official-001", "香澄", [])]);
    const stillEmpty = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "吉他" },
      { collection: emptyRecord, characters },
    );
    expect(stillEmpty.missReason).toBe("no-knowledge");

    const data = collection([record("official-001", "香澄", [item("lore-1", "lore", "乐队", "主唱")])]);
    const noMatch = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "编程" },
      { collection: data, characters },
    );
    expect(noMatch.status).toBe("miss");
    expect(noMatch.missReason).toBe("no-match");
    expect(noMatch.items).toEqual([]);

    const emptyQuery = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "   " },
      { collection: data, characters },
    );
    expect(emptyQuery.missReason).toBe("empty-query");

    const missing = await retrieveCharacterKnowledge(
      { characterId: "missing", query: "吉他" },
      { collection: data, characters },
    );
    expect(missing.missReason).toBe("character-not-found");
  });

  it("同名角色只给名字时返回 ambiguous 与候选，不猜测", async () => {
    const data = collection([
      record("official-001", "香澄", [item("lore-1", "lore", "乐队", "第一主唱")]),
      record("official-002", "香澄", [item("lore-1", "lore", "乐队", "第二主唱")]),
    ]);
    const characters = [
      character("official-001", "香澄"),
      character("official-002", "香澄"),
    ];

    const ambiguous = await retrieveCharacterKnowledge(
      { characterName: "香澄", query: "主唱" },
      { collection: data, characters },
    );
    expect(ambiguous.status).toBe("ambiguous");
    expect(ambiguous.missReason).toBe("ambiguous-character");
    expect(ambiguous.candidates).toHaveLength(2);
    expect(ambiguous.items).toEqual([]);

    const precise = await retrieveCharacterKnowledge(
      { characterId: "official-002", characterName: "香澄", query: "第二主唱" },
      { collection: data, characters },
    );
    expect(precise.status).toBe("hit");
    expect(precise.characterId).toBe("official-002");
    expect(precise.items[0]?.snippet).toContain("第二主唱");
  });
});

describe("Character Knowledge · 版本、语义扩展与关系", () => {
  it("知识版本随结果返回；保存时自动递增", async () => {
    const data = collection([
      record("official-001", "香澄", [item("lore-1", "lore", "乐队", "主唱")], "2.3.4"),
    ]);
    const result = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "主唱" },
      { collection: data, characters: [character("official-001", "香澄")] },
    );
    expect(result.knowledgeVersion).toBe("2.3.4");
    expect(result.items[0]?.knowledgeVersion).toBe("2.3.4");

    expect(nextKnowledgeVersion("1.0.0")).toBe("1.0.1");
    expect(nextKnowledgeVersion("bad")).toBe("1.0.0");

    const first = saveCharacterKnowledge({
      characterId: "official-001",
      characterName: "香澄",
      personaVersion: "1.0.0",
      items: [item("lore-1", "lore", "乐队", "主唱")],
      now: Date.parse(NOW),
    });
    expect(first?.knowledgeVersion).toBe("1.0.0");
    const second = saveCharacterKnowledge({
      characterId: "official-001",
      personaVersion: "1.0.0",
      items: [item("lore-1", "lore", "乐队", "主唱")],
      now: Date.parse(NOW),
    });
    expect(second?.knowledgeVersion).toBe("1.0.1");
    expect(loadCharacterKnowledge("official-001")?.knowledgeVersion).toBe("1.0.1");
    expect(deleteCharacterKnowledge("official-001")).toBe(true);
    expect(loadCharacterKnowledge("official-001")).toBeNull();
  });

  it("可插拔语义检索补充关键词未命中的条目", async () => {
    const data = collection([
      record("official-001", "香澄", [item("lore-roof", "lore", "练习地点", "天台")]),
    ]);
    setCharacterSemanticRetriever({
      id: "test-semantic",
      search: () => [{ itemId: "lore-roof", score: 9 }],
    });

    const result = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "场所" },
      { collection: data, characters: [character("official-001", "香澄")] },
    );

    expect(result.status).toBe("hit");
    expect(result.items[0]?.itemId).toBe("lore-roof");
    expect(result.items[0]?.why).toContain("semantic");
    expect(result.stats.semanticHits).toBe(1);
  });

  it("语义检索失败时保留关键词结果并给出 warning", async () => {
    const data = collection([
      record("official-001", "香澄", [item("lore-1", "lore", "乐队", "主唱")]),
    ]);
    setCharacterSemanticRetriever({
      id: "broken",
      search: () => {
        throw new Error("embedding unavailable");
      },
    });

    const result = await retrieveCharacterKnowledge(
      { characterId: "official-001", query: "主唱" },
      { collection: data, characters: [character("official-001", "香澄")] },
    );

    expect(result.status).toBe("hit");
    expect(result.items).toHaveLength(1);
    expect(result.warnings.join("\n")).toContain("semantic-error");
  });

  it("跨角色关系查询解析目标名；未知目标不伪造", () => {
    const data = [
      character("official-001", "香澄", {
        relationships: {
          items: [
            {
              targetCharacterId: "official-002",
              type: "friend",
              label: "青梅竹马",
              mutual: true,
            },
            { targetCharacterId: "official-999", type: "other" },
          ],
        },
      }),
      character("official-002", "多惠"),
    ];

    const result = queryCharacterRelationships("official-001", { characters: data });
    expect(result.characterName).toBe("香澄");
    expect(result.relations[0]?.targetName).toBe("多惠");
    expect(result.relations[1]?.targetName).toBeNull();
    expect(result.warnings).toContain("unknown-target:official-999");
  });
});

describe("Character Knowledge · 从 CharacterRecord 派生", () => {
  it("映射 L1/L2/L3 与来源，knowledge.entries 默认标记 AI 生成", () => {
    const source = character("official-001", "香澄", {
      profile: {
        tagline: "元气主唱",
        series: "BanG Dream!",
        age: "16",
        tags: ["乐队", "吉他"],
      },
      persona: {
        personality: "元气",
        tone: "明快",
        background: "主唱",
        likes: "吉他",
        world: "少女乐队的世界",
        rules: ["不说违心话"],
      },
      knowledge: {
        entries: [{ id: "notes", title: "资料笔记", content: "喜欢在屋顶练习" }],
      },
      relationships: { note: "花园多惠是青梅竹马" },
    });

    const derived = deriveCharacterKnowledge(source, {
      knowledgeVersion: "3.0.0",
      now: Date.parse(NOW),
    });

    expect(derived.characterId).toBe("official-001");
    expect(derived.personaVersion).toBe("1.0.0");
    expect(derived.knowledgeVersion).toBe("3.0.0");
    expect(new Set(derived.items.map((entry) => entry.layer))).toEqual(
      new Set(["profile", "lore", "world"]),
    );
    expect(derived.items.find((entry) => entry.id === "profile-identity")?.source).toBe(
      "official",
    );
    expect(derived.items.find((entry) => entry.id === "lore-entry-notes")?.source).toBe(
      "ai-generated",
    );
    expect(buildCharacterKnowledgeBoundary(derived)).toContain("版本 3.0.0");
  });

  it("无知识行时边界明确说明没有资料，不编造", () => {
    const boundary = buildCharacterKnowledgeBoundary(null);
    expect(boundary).toContain("暂无资料");
    expect(boundary).toContain("不要编造");
  });
});
