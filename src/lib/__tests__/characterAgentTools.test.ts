import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_TOOL_NAMES,
  clearCharacterToolLogsForTests,
  createCharacterTools,
} from "../character/agent";
import { classifyCharacterIntent } from "../character/agent/intent";
import { listCharacterToolLogs } from "../character/agent/log";
import { loadCharacterSessionState } from "../character/session";
import {
  listCharacterMemories,
} from "../character/memory";
import { saveCharacterKnowledge } from "../character/knowledge";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
} from "../character/types";
import { saveCharacterCollection } from "../character/store";
import {
  createAgentTools,
  listPlugins,
  pluginSystemSections,
  pluginToolsPrompt,
} from "../agent/plugins";
import type { ToolContext } from "../agent/plugins/types";

const NOW = "2026-12-17T00:00:00.000Z";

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
      version: "1.2.0",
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

function seed(characters: readonly CharacterRecord[]): void {
  saveCharacterCollection({
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters,
    updatedAt: NOW,
  });
}

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return { pageId: 1, sessionId: "s1", ...over };
}

function tool(name: string, context: ToolContext = ctx()) {
  const found = createCharacterTools(context).find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function run(
  name: string,
  args: Record<string, unknown>,
  context: ToolContext = ctx(),
) {
  return tool(name, context).execute("call-1", args);
}

function errorCode(result: Awaited<ReturnType<typeof run>>): unknown {
  return (result.details as Record<string, unknown>)["code"];
}

beforeEach(() => {
  localStorage.clear();
  clearCharacterToolLogsForTests();
});

describe("Character Agent · 插件注册与 schema", () => {
  it("character 插件在现有注册表中被自动发现，八个工具齐全且 UI 已声明", () => {
    expect(listPlugins().map((plugin) => plugin.id)).toContain("character");
    const names = createAgentTools(ctx()).map((item) => item.name);
    for (const name of CHARACTER_TOOL_NAMES) expect(names).toContain(name);
    for (const name of CHARACTER_TOOL_NAMES) {
      const item = tool(name);
      expect(item.label).toBeTruthy();
      expect(item.description).toBeTruthy();
      expect(item.parameters).toMatchObject({ type: "object" });
      const schema = item.parameters as { properties?: Record<string, unknown> };
      expect(schema.properties).toBeTruthy();
    }
  });

  it("提示词与 systemSection 强制切换必须真实调用工具", () => {
    const prompt = pluginToolsPrompt({ agentNative: true });
    expect(prompt).toContain("switch_character");
    expect(prompt).toContain("未拿到工具成功结果");
    expect(prompt).toContain("AMBIGUOUS");

    const sections = pluginSystemSections({ agentNative: true });
    const section = sections.find((item) => item.id === "characterTools");
    expect(section?.text).toContain("必须真实调用");
    expect(section?.text).toContain("不得假装切换");
  });

  it("参数 schema 覆盖目标/内容/limit 等关键字段", () => {
    const switchTool = tool("switch_character");
    expect(switchTool.parameters).toMatchObject({
      type: "object",
      properties: {
        characterId: { type: "string" },
        characterName: { type: "string" },
      },
      additionalProperties: false,
    });

    const memoryTool = tool("update_character_memory");
    expect(memoryTool.parameters).toMatchObject({
      required: ["content"],
      properties: {
        content: { type: "string" },
        memoryId: { type: "string" },
      },
    });

    expect(tool("get_current_character").parameters).toMatchObject({
      type: "object",
      properties: {},
    });
  });
});

describe("Character Agent · 查询工具", () => {
  it("search/list/profile/lore/relationships 返回结构化数据与来源", async () => {
    seed([
      character("official-001", "香澄", {
        identity: {
          characterId: "official-001",
          name: "香澄",
          aliases: ["Kasumi"],
          source: "official",
          version: "1.2.0",
          createdAt: NOW,
          updatedAt: NOW,
        },
        profile: {
          tagline: "元气主唱",
          series: "BanG Dream!",
          tags: ["乐队", "吉他"],
        },
        persona: { personality: "元气", tone: "明快" },
        relationships: {
          items: [
            { targetCharacterId: "official-002", type: "friend", label: "青梅竹马" },
          ],
        },
      }),
      character("official-002", "多惠"),
    ]);
    saveCharacterKnowledge({
      characterId: "official-001",
      characterName: "香澄",
      personaVersion: "1.2.0",
      knowledgeVersion: "2.0.0",
      items: [
        {
          id: "lore-1",
          layer: "lore",
          title: "性格",
          content: "元气满满，喜欢吉他",
          source: "official",
        },
      ],
      now: Date.parse(NOW),
    });

    const search = await run("search_characters", { query: "香澄" });
    expect(search.isError).toBeUndefined();
    expect(search.details["total"]).toBe(1);
    expect((search.details["items"] as { name: string }[])[0]?.name).toBe("香澄");

    const list = await run("list_available_characters", {});
    expect(list.details["count"]).toBe(2);

    const profile = await run("get_character_profile", { characterId: "official-001" });
    expect(profile.details["name"]).toBe("香澄");
    expect(profile.details["knowledgeVersion"]).toBe("2.0.0");
    expect((profile.content[0] as { text: string }).text).toContain("元气主唱");
    // 模型可见文本不含内部角色 ID
    expect((profile.content[0] as { text: string }).text).not.toContain(
      "official-001",
    );

    const lore = await run("get_character_lore", { characterId: "official-001" });
    expect(lore.details["dataSource"]).toBe("knowledge");
    expect(lore.details["count"]).toBe(1);
    expect((lore.details["items"] as { source: string }[])[0]?.source).toBe("official");

    const relations = await run("get_character_relationships", { characterId: "official-001" });
    const relationItems = relations.details["relations"] as { targetName: string }[];
    expect(relationItems[0]?.targetName).toBe("多惠");
  });

  it("无数据/无设定时返回 NO_DATA，不编造", async () => {
    const noCharacters = await run("list_available_characters", {});
    expect(noCharacters.isError).toBe(true);
    expect(errorCode(noCharacters)).toBe("NO_DATA");

    seed([character("official-001", "香澄")]);
    const noLore = await run("get_character_lore", { characterId: "official-001" });
    expect(errorCode(noLore)).toBe("NO_DATA");
    expect((noLore.content[0] as { text: string }).text).toContain("暂无 L2 设定资料");
  });
});

describe("Character Agent · 切换与回滚", () => {
  it("switch_character 真实写入 active/previous/personaVersion", async () => {
    seed([character("official-001", "香澄"), character("official-002", "多惠")]);

    const first = await run("switch_character", { characterId: "official-001" });
    expect(first.isError).toBeUndefined();
    expect(first.details).toMatchObject({
      activeCharacterId: "official-001",
      previousCharacterId: "",
      personaVersion: "1.2.0",
      changed: true,
      runtimeStatus: "degraded",
      modelLoadingStatus: "missing",
    });

    const second = await run("switch_character", { characterId: "official-002" });
    expect(second.details).toMatchObject({
      activeCharacterId: "official-002",
      previousCharacterId: "official-001",
      personaVersion: "1.2.0",
    });
    expect(loadCharacterSessionState("s1")).toMatchObject({
      activeCharacterId: "official-002",
      previousCharacterId: "official-001",
      personaVersion: "1.2.0",
    });
    // 切换成功文本同样不暴露 previous/ID/版本
    const switchText = (second.content[0] as { text: string }).text;
    expect(switchText).toContain("多惠");
    expect(switchText).not.toContain("previous");
    expect(switchText).not.toContain("official-002");

    const current = await run("get_current_character", {});
    expect(current.details).toMatchObject({
      characterId: "official-002",
      previousCharacterId: "official-001",
      personaVersion: "1.2.0",
      runtimeStatus: "degraded",
      modelLoadingStatus: "missing",
    });
    // 模型可见文本只给角色名：previous / 角色 ID / 版本字段不得进入回复素材
    const currentText = (current.content[0] as { text: string }).text;
    expect(currentText).toContain("多惠");
    expect(currentText).not.toContain("official-002");
    expect(currentText).not.toContain("previous");
    expect(currentText).not.toContain("personaVersion");
  });

  it("切换失败（不存在/重名）不破坏原角色，并返回候选", async () => {
    seed([
      character("official-001", "香澄"),
      character("official-002", "香澄"),
      character("official-003", "多惠"),
    ]);
    await run("switch_character", { characterId: "official-003" });

    const missing = await run("switch_character", { characterId: "missing" });
    expect(missing.isError).toBe(true);
    expect(errorCode(missing)).toBe("NOT_FOUND");
    expect(loadCharacterSessionState("s1")?.activeCharacterId).toBe("official-003");

    const ambiguous = await run("switch_character", { characterName: "香澄" });
    expect(ambiguous.isError).toBe(true);
    expect(errorCode(ambiguous)).toBe("AMBIGUOUS");
    const candidates = ambiguous.details["candidates"] as { characterId: string }[];
    expect(candidates).toHaveLength(2);
    expect((ambiguous.content[0] as { text: string }).text).toContain("候选角色");
    expect(loadCharacterSessionState("s1")?.activeCharacterId).toBe("official-003");

    const noTarget = await run("switch_character", {});
    expect(errorCode(noTarget)).toBe("INVALID_ARGUMENT");
    expect(loadCharacterSessionState("s1")?.activeCharacterId).toBe("official-003");
  });

  it("没有当前角色时 get_current_character 返回 NO_DATA", async () => {
    seed([character("official-001", "香澄")]);
    const result = await run("get_current_character", {});
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe("NO_DATA");
  });
});

describe("Character Agent · 关系记忆与日志", () => {
  it("update_character_memory 只写关系记忆，不写官方知识", async () => {
    seed([character("official-001", "香澄")]);
    const result = await run(
      "update_character_memory",
      { characterId: "official-001", content: "我们约定每周一起练吉他" },
      ctx({ permission: "write" }),
    );

    expect(result.isError).toBeUndefined();
    expect(result.details["source"]).toBe("relationship-memory");
    const memories = listCharacterMemories("official-001");
    expect(memories).toHaveLength(1);
    expect(memories[0]?.content).toContain("约定");
    // 官方知识没有被写入
    expect(localStorage.getItem("kimo_character_knowledge_v1")).toBeNull();

    const empty = await run(
      "update_character_memory",
      { characterId: "official-001", content: "  " },
      ctx({ permission: "write" }),
    );
    expect(errorCode(empty)).toBe("INVALID_ARGUMENT");

    const missing = await run(
      "update_character_memory",
      { characterId: "missing", content: "你好" },
      ctx({ permission: "write" }),
    );
    expect(errorCode(missing)).toBe("NOT_FOUND");
  });

  it("只读权限拒绝写入关系记忆", async () => {
    seed([character("official-001", "香澄")]);
    const result = await run(
      "update_character_memory",
      { characterId: "official-001", content: "不该写入" },
      ctx({ permission: "read" }),
    );
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe("UNAUTHORIZED");
    expect(listCharacterMemories("official-001")).toHaveLength(0);
  });

  it("成功与失败都写执行日志，details 带 logId/durationMs", async () => {
    seed([character("official-001", "香澄")]);
    const success = await run("switch_character", { characterId: "official-001" });
    const failure = await run("switch_character", { characterId: "missing" });
    expect(success.details["logId"]).toBeTruthy();
    expect(failure.details["logId"]).toBeTruthy();
    expect(typeof success.details["durationMs"]).toBe("number");

    const logs = listCharacterToolLogs(10);
    const successLog = logs.find((entry) => entry.id === success.details["logId"]);
    const failureLog = logs.find((entry) => entry.id === failure.details["logId"]);
    expect(successLog).toMatchObject({ tool: "switch_character", ok: true, code: null });
    expect(failureLog).toMatchObject({ tool: "switch_character", ok: false, code: "NOT_FOUND" });
    expect(failureLog?.args["characterId"]).toBe("missing");
  });
});

describe("Character Agent · 意图识别与工具分离", () => {
  it("切换/自我介绍/背景/关系/设定/搜索/列表/记忆分别路由到正确工具", () => {
    const cases: [string, string, string][] = [
      ["切换到香澄", "switch", "switch_character"],
      ["换一个角色吧", "switch", "switch_character"],
      ["你是谁", "self-intro", "get_current_character"],
      ["介绍一下你自己", "self-intro", "get_current_character"],
      ["她的背景故事", "background", "get_character_lore"],
      ["香澄和多惠是什么关系", "relationships", "get_character_relationships"],
      ["她的性格设定", "settings", "get_character_lore"],
      ["帮我找一下弹吉他的角色", "search", "search_characters"],
      ["有哪些角色", "list", "list_available_characters"],
      ["记住我们第一次见面", "memory", "update_character_memory"],
      ["今天天气怎么样", "unknown", ""],
    ];
    for (const [text, intent, expected] of cases) {
      const result = classifyCharacterIntent(text);
      expect(result.intent).toBe(intent);
      if (expected) expect(result.tool).toBe(expected);
      else expect(result.tool).toBeNull();
    }
  });
});
