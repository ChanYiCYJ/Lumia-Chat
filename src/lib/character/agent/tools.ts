/**
 * Character Agent · 工具声明与执行
 * ------------------------------------------------------------------
 * 八个角色工具在现有 Agent 插件体系内注册（characterPlugin.ts 仅做聚合），
 * 不新建独立 Agent。每个工具都有：
 * - JSON Schema 参数；
 * - 结构化 details（成功/失败都带 logId 与 durationMs）；
 * - 统一错误码：NOT_FOUND / AMBIGUOUS / UNAUTHORIZED / INVALID_ARGUMENT / NO_DATA；
 * - 内存执行日志（listCharacterToolLogs 可读）。
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ToolContext } from "../../agent/plugins/types";
import { recordCharacterToolLog } from "./log";
import * as service from "./service";
import {
  CharacterToolError,
  type CharacterToolErrorCode,
} from "./types";

type CharacterToolResult = {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
  isError?: boolean;
};

interface HandlerResult {
  readonly text: string;
  readonly details?: Record<string, unknown>;
  readonly summary?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatCandidates(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return "";
  const rows = value
    .filter(isRecord)
    .map((item, index) => {
      const id = asString(item["characterId"]);
      const name = asString(item["name"]) || "(未命名)";
      const source = asString(item["source"]);
      const series = asString(item["series"]);
      return `${index + 1}. ${name}（${id}）${source ? ` · ${source}` : ""}${series ? ` · ${series}` : ""}`;
    });
  return rows.length > 0 ? `\n候选角色：\n${rows.join("\n")}\n请把候选原样告诉用户，请其确认后再用 characterId 调用。` : "";
}

/**
 * 统一执行包装：成功/失败都写日志；领域错误转 isError（不让模型只看到自然语言）。
 * 非领域异常继续抛出，由 pi 标记为工具错误。
 */
async function runCharacterTool(
  ctx: ToolContext,
  tool: string,
  args: unknown,
  handler: () => HandlerResult | Promise<HandlerResult>,
): Promise<CharacterToolResult> {
  const started = Date.now();
  const sessionId = asString(ctx.sessionId);
  try {
    const result = await handler();
    const durationMs = Date.now() - started;
    const log = recordCharacterToolLog({
      tool,
      sessionId,
      durationMs,
      ok: true,
      args,
      summary: result.summary || result.text.slice(0, 160),
    });
    return {
      content: [{ type: "text", text: result.text }],
      details: {
        ...result.details,
        ok: true,
        logId: log.id,
        durationMs: log.durationMs,
      },
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    if (!(error instanceof CharacterToolError)) {
      recordCharacterToolLog({
        tool,
        sessionId,
        durationMs,
        ok: false,
        code: null,
        args,
        summary: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    const code: CharacterToolErrorCode = error.code;
    const text = `[${code}] ${error.message}${formatCandidates(error.details["candidates"])}`;
    const log = recordCharacterToolLog({
      tool,
      sessionId,
      durationMs,
      ok: false,
      code,
      args,
      summary: error.message,
    });
    return {
      content: [{ type: "text", text }],
      details: {
        ...error.details,
        ok: false,
        code,
        message: error.message,
        logId: log.id,
        durationMs: log.durationMs,
      },
      isError: true,
    };
  }
}

const TARGET_PROPERTIES = {
  characterId: {
    type: "string",
    description: "角色 id（精确，优先于 characterName）",
  },
  characterName: {
    type: "string",
    description: "角色名或别名；重名/模糊匹配会返回候选，不会擅自选择",
  },
} as const;

function formatProfile(data: ReturnType<typeof service.getCharacterProfile>): string {
  const character = data.character;
  const profile = character.profile;
  const rows: string[] = [
    `【角色档案】${character.identity.name}（${character.identity.characterId}）`,
    `来源：${character.identity.source}；人格版本：${character.identity.version || "1.0.0"}${profile.series ? `；系列：${profile.series}` : ""}`,
  ];
  if (profile.tagline) rows.push(`一句话简介：${profile.tagline}`);
  if (profile.description) rows.push(`简介：${profile.description}`);
  if (character.identity.aliases && character.identity.aliases.length > 0) {
    rows.push(`别名：${character.identity.aliases.join("、")}`);
  }
  const facts = [
    profile.gender ? `性别：${profile.gender}` : "",
    profile.age ? `年龄：${profile.age}` : "",
    profile.birthday ? `生日：${profile.birthday}` : "",
    profile.height ? `身高：${profile.height}` : "",
  ].filter(Boolean);
  if (facts.length > 0) rows.push(facts.join("；"));
  if (profile.tags && profile.tags.length > 0) rows.push(`标签：${profile.tags.join("、")}`);
  rows.push(`外观模型：${character.appearance.models.length} 个`);
  if (data.knowledgeVersion) rows.push(`角色知识版本：${data.knowledgeVersion}`);
  return rows.join("\n");
}

function formatLore(data: service.CharacterLoreResult): string {
  const rows = [
    `【角色设定 L2】${data.character.identity.name}（${data.character.identity.characterId}）`,
    `数据来源：${data.dataSource === "knowledge" ? "character_knowledge" : "CharacterRecord 派生"}；知识版本：${data.record.knowledgeVersion}`,
  ];
  for (const item of data.items.slice(0, 12)) {
    rows.push(`- ${item.title}（${item.source}）：${item.content.slice(0, 600)}`);
  }
  if (data.items.length > 12) rows.push(`…其余 ${data.items.length - 12} 条已省略`);
  return rows.join("\n");
}

function formatRelationships(data: ReturnType<typeof service.getCharacterRelationships>): string {
  const rows = [`【角色关系】${data.characterName || data.characterId}`];
  for (const relation of data.relations) {
    const target = relation.targetName ?? relation.targetCharacterId;
    const label = relation.label ? ` / ${relation.label}` : "";
    const mutual = relation.mutual ? "（双向）" : "";
    rows.push(`- ${target}（${relation.targetCharacterId}）— ${relation.type}${label}${mutual}`);
    if (relation.description) rows.push(`  ${relation.description}`);
  }
  if (data.warnings.length > 0) rows.push(`注意：${data.warnings.join("；")}`);
  return rows.join("\n");
}

function formatSearch(data: ReturnType<typeof service.searchCharacters>): string {
  const rows = [`找到 ${data.total} 个角色${data.items.length < data.total ? `（显示前 ${data.items.length} 个）` : ""}：`];
  for (const item of data.items) {
    const extra = [item.series, item.tagline].filter(Boolean).join(" / ");
    rows.push(
      `- ${item.name}（${item.characterId}）${extra ? `— ${extra}` : ""}${item.matchedBy.length > 0 ? ` [命中：${item.matchedBy.join(",")}]` : ""}`,
    );
  }
  return rows.join("\n");
}

export interface CharacterToolInvocationResult {
  readonly ok: boolean;
  readonly text: string;
  readonly details: Record<string, unknown>;
  readonly isError: boolean;
}

/**
 * 宿主 UI 调用真实角色工具的唯一入口（不复制 service 逻辑）。
 *
 * Gallery 的「开始交流」必须走这里 → `switch_character` 的真实 execute：
 * - 成功才更新 UI 的当前角色；
 * - 失败（NOT_FOUND/AMBIGUOUS/存储不可用）原角色不变，并把工具文本原样展示；
 * - 与聊天内工具调用共享同一套日志与 details。
 */
export async function invokeCharacterTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<CharacterToolInvocationResult> {
  const tool = createCharacterTools(ctx).find((item) => item.name === toolName);
  if (!tool) {
    return {
      ok: false,
      text: `未知角色工具：${toolName}`,
      details: {},
      isError: true,
    };
  }
  const raw = (await tool.execute(`ui-${Date.now()}`, args)) as unknown;
  const result = isRecord(raw) ? raw : {};
  const content = Array.isArray(result["content"]) ? result["content"] : [];
  const text = content
    .map((item) => (isRecord(item) && typeof item["text"] === "string" ? item["text"] : ""))
    .filter(Boolean)
    .join("\n");
  const details = isRecord(result["details"]) ? result["details"] : {};
  const isError = result["isError"] === true;
  return { ok: !isError, text, details, isError };
}

export function createCharacterTools(ctx: ToolContext): AgentTool[] {
  return [
    {
      name: "search_characters",
      label: "搜索角色",
      description:
        "按名字/别名/系列/标签/简介搜索本地角色库。用于「找某个角色」「有没有…角色」「角色资料在哪」。命中多个时返回候选列表，不会擅自选择。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词；留空则按默认顺序列出" },
          limit: { type: "number", description: "最多返回条数（1-50，默认 20）" },
        },
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "search_characters", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const limit = asNumber(params["limit"]);
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
            throw new CharacterToolError("INVALID_ARGUMENT", "limit 必须是 1-50 的整数。");
          }
          const data = service.searchCharacters({
            query: asString(params["query"]),
            ...(limit === undefined ? {} : { limit }),
          });
          return {
            text: formatSearch(data),
            details: { query: data.query, total: data.total, items: data.items },
            summary: `搜索角色 ${data.items.length}/${data.total}`,
          };
        }),
    },
    {
      name: "get_character_profile",
      label: "角色档案",
      description:
        "读取角色身份与 L1 档案（名字、别名、系列、年龄、生日、标签、简介、外观模型数）。省略目标时使用当前会话角色。",
      parameters: {
        type: "object",
        properties: TARGET_PROPERTIES,
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "get_character_profile", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const data = service.getCharacterProfile(
            {
              characterId: asString(params["characterId"]),
              characterName: asString(params["characterName"]),
            },
            ctx.sessionId,
          );
          return {
            text: formatProfile(data),
            details: {
              characterId: data.character.identity.characterId,
              name: data.character.identity.name,
              source: data.character.identity.source,
              personaVersion: data.character.identity.version || "1.0.0",
              knowledgeVersion: data.knowledgeVersion,
              profile: data.character.profile,
            },
            summary: `档案 ${data.character.identity.name}`,
          };
        }),
    },
    {
      name: "get_character_lore",
      label: "角色设定",
      description:
        "读取角色 L2 设定资料（性格、语气、背景故事、喜好、口癖、行为规范等），带 official/user/ai-generated 来源。省略目标时使用当前会话角色。",
      parameters: {
        type: "object",
        properties: TARGET_PROPERTIES,
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "get_character_lore", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const data = service.getCharacterLore(
            {
              characterId: asString(params["characterId"]),
              characterName: asString(params["characterName"]),
            },
            ctx.sessionId,
          );
          return {
            text: formatLore(data),
            details: {
              characterId: data.character.identity.characterId,
              name: data.character.identity.name,
              dataSource: data.dataSource,
              knowledgeVersion: data.record.knowledgeVersion,
              count: data.items.length,
              items: data.items,
            },
            summary: `设定 ${data.items.length} 条`,
          };
        }),
    },
    {
      name: "get_character_relationships",
      label: "角色关系",
      description:
        "读取角色的跨角色关系（朋友、家人、搭档、对手等），解析目标角色名；未知目标保留 id 并提示，不伪造。",
      parameters: {
        type: "object",
        properties: TARGET_PROPERTIES,
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "get_character_relationships", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const data = service.getCharacterRelationships(
            {
              characterId: asString(params["characterId"]),
              characterName: asString(params["characterName"]),
            },
            ctx.sessionId,
          );
          return {
            text: formatRelationships(data),
            details: {
              characterId: data.characterId,
              characterName: data.characterName,
              relations: data.relations,
              warnings: data.warnings,
            },
            summary: `关系 ${data.relations.length} 条`,
          };
        }),
    },
    {
      name: "switch_character",
      label: "切换角色",
      description:
        "真实切换当前会话角色并写入 activeCharacterId / previousCharacterId / personaVersion。必须提供 characterId 或 characterName；重名/模糊匹配会返回候选，不擅自切换。未拿到本工具成功结果前，不要用自然语言声称已切换。",
      parameters: {
        type: "object",
        properties: TARGET_PROPERTIES,
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "switch_character", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const data = service.switchCharacter(
            {
              characterId: asString(params["characterId"]),
              characterName: asString(params["characterName"]),
            },
            ctx.sessionId,
          );
          return {
            text: data.changed
              ? `已切换角色：${data.character.identity.name}（${data.character.identity.characterId}）；previous=${data.state.previousCharacterId || "（无）"}；personaVersion=${data.state.personaVersion}`
              : `当前角色已是：${data.character.identity.name}（${data.character.identity.characterId}）；未发生切换；personaVersion=${data.state.personaVersion}`,
            details: {
              activeCharacterId: data.state.activeCharacterId,
              previousCharacterId: data.state.previousCharacterId,
              personaVersion: data.state.personaVersion,
              changed: data.changed,
              sessionId: data.state.sessionId,
            },
            summary: `切换到 ${data.character.identity.name}`,
          };
        }),
    },
    {
      name: "get_current_character",
      label: "当前角色",
      description:
        "读取当前会话角色（activeCharacterId、previousCharacterId、personaVersion）。用户问「你是谁/现在是谁」时先调用。",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "get_current_character", raw, () => {
          const data = service.getCurrentCharacter(ctx.sessionId);
          return {
            text: `当前角色：${data.character.identity.name}（${data.character.identity.characterId}）；personaVersion=${data.personaVersion}；previous=${data.previousCharacterId || "（无）"}；来源=${data.source}`,
            details: {
              characterId: data.character.identity.characterId,
              name: data.character.identity.name,
              personaVersion: data.personaVersion,
              previousCharacterId: data.previousCharacterId,
              source: data.source,
            },
            summary: `当前 ${data.character.identity.name}`,
          };
        }),
    },
    {
      name: "list_available_characters",
      label: "角色列表",
      description: "列出本地可用角色（id、名字、来源、系列、人格版本），用于「有哪些角色/角色列表」。",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "最多返回条数（1-200，默认 100）" },
        },
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "list_available_characters", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const limit = asNumber(params["limit"]);
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
            throw new CharacterToolError("INVALID_ARGUMENT", "limit 必须是 1-200 的整数。");
          }
          const characters = service.listAvailableCharacters(
            limit === undefined ? {} : { limit },
          );
          const rows = [`可用角色 ${characters.length} 个：`];
          for (const character of characters) {
            const series = character.profile.series ? ` — ${character.profile.series}` : "";
            rows.push(
              `- ${character.identity.name}（${character.identity.characterId}）· ${character.identity.source} · v${character.identity.version || "1.0.0"}${series}`,
            );
          }
          return {
            text: rows.join("\n"),
            details: {
              count: characters.length,
              items: characters.map((character) => ({
                characterId: character.identity.characterId,
                name: character.identity.name,
                source: character.identity.source,
                personaVersion: character.identity.version || "1.0.0",
                series: character.profile.series ?? null,
              })),
            },
            summary: `角色列表 ${characters.length}`,
          };
        }),
    },
    {
      name: "update_character_memory",
      label: "关系记忆",
      description:
        "写入用户与角色的关系记忆（例如约定、称呼、共同经历）。只写关系记忆，不修改官方角色知识；只读权限会被拒绝。省略目标时使用当前会话角色。",
      parameters: {
        type: "object",
        properties: {
          ...TARGET_PROPERTIES,
          content: { type: "string", description: "要记住的关系内容（≤2000 字）" },
          memoryId: { type: "string", description: "可选：更新已有关系记忆的 id" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      execute: async (_id, raw) =>
        runCharacterTool(ctx, "update_character_memory", raw, () => {
          const params = isRecord(raw) ? raw : {};
          const data = service.updateRelationshipMemory(
            {
              characterId: asString(params["characterId"]),
              characterName: asString(params["characterName"]),
              content: asString(params["content"]),
              memoryId: asString(params["memoryId"]),
              permission: ctx.permission,
              sessionId: ctx.sessionId,
            },
            ctx.sessionId,
          );
          return {
            text: `已记录与「${data.character.identity.name}」的关系记忆：${data.memory.content}`,
            details: {
              characterId: data.character.identity.characterId,
              memoryId: data.memory.id,
              contentLength: data.memory.content.length,
              source: "relationship-memory",
              updatedAt: data.memory.updatedAt,
            },
            summary: `关系记忆 ${data.memory.content.length} 字`,
          };
        }),
    },
  ];
}

