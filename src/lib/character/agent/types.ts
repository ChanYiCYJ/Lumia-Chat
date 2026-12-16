/**
 * Character Agent Integration · 领域类型
 * ------------------------------------------------------------------
 * 只放「工具层共享」的错误码、候选、日志类型；不依赖 UI / React。
 * 工具执行失败统一走 CharacterToolError，由 runCharacterTool 转成
 * `isError: true` 的 AgentToolResult（模型能看到 [CODE] 文案，调用方可读 details.code）。
 */

export const CHARACTER_TOOL_ERROR_CODES = [
  "NOT_FOUND",
  "AMBIGUOUS",
  "UNAUTHORIZED",
  "INVALID_ARGUMENT",
  "NO_DATA",
] as const;

export type CharacterToolErrorCode = (typeof CHARACTER_TOOL_ERROR_CODES)[number];

export interface CharacterCandidate {
  readonly characterId: string;
  readonly name: string;
  readonly source?: string;
  readonly series?: string;
  readonly aliases?: readonly string[];
}

export class CharacterToolError extends Error {
  readonly code: CharacterToolErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: CharacterToolErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CharacterToolError";
    this.code = code;
    this.details = details;
  }
}

/** 工具执行日志（内存环形缓冲；不持久化，避免把关系记忆写进日志存储）。 */
export interface CharacterToolLogEntry {
  readonly id: string;
  readonly tool: string;
  readonly sessionId: string;
  readonly at: string;
  readonly durationMs: number;
  readonly ok: boolean;
  readonly code: CharacterToolErrorCode | null;
  readonly args: Record<string, unknown>;
  readonly summary: string;
}

export const CHARACTER_TOOL_NAMES = [
  "search_characters",
  "get_character_profile",
  "get_character_lore",
  "get_character_relationships",
  "switch_character",
  "get_current_character",
  "list_available_characters",
  "update_character_memory",
] as const;

export type CharacterToolName = (typeof CHARACTER_TOOL_NAMES)[number];
