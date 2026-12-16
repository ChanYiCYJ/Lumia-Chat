/**
 * Character Session Runtime · 切换事务状态机
 * ------------------------------------------------------------------
 * 阶段：REQUEST → RESOLVE → VALIDATE_PROFILE → BUILD_PERSONA → PREPARE_MODEL
 *      → COMMIT_SESSION_STATE → UPDATE_LIVE2D → GENERATE_RESPONSE
 *
 * - COMMIT 之前失败：不写会话状态，原角色天然保持不变；
 * - COMMIT 之后失败：用切换前快照恢复 runtime/legacy state，并调用模型回滚端口；
 * - 连续快速切换：每个 session 维护 ticket；旧事务在 COMMIT 发现被取代 → SUPERSEDED，
 *   不覆盖新事务状态；多会话的 ticket 相互独立。
 */

import { loadCharacterCollection } from "../store";
import type { CharacterRecord } from "../types";
import {
  collectRelationshipMemory,
  loadCharacterRuntimeState,
  restoreCharacterRuntimeState,
  saveCharacterRuntimeState,
} from "./state";
import {
  CHARACTER_RUNTIME_SCHEMA_VERSION,
  CharacterRuntimePortError,
  type CharacterModelPrepareResult,
  type CharacterRuntimePorts,
  type CharacterRuntimeState,
  type CharacterSwitchFailureCode,
  type CharacterSwitchRequest,
  type CharacterSwitchResult,
  type CharacterSwitchStage,
  type CharacterSwitchStageLog,
  type RuntimeCharacterCandidate,
} from "./types";

const latestTickets = new Map<string, number>();
let ticketSeq = 0;

export function resetCharacterRuntimeTransactionForTests(): void {
  latestTickets.clear();
  ticketSeq = 0;
}

const FAILURE_CODES = new Set<CharacterSwitchFailureCode>([
  "INVALID_ARGUMENT",
  "NOT_FOUND",
  "AMBIGUOUS",
  "RESOLVE_FAILED",
  "PROFILE_INVALID",
  "PERSONA_BUILD_FAILED",
  "MODEL_LOAD_FAILED",
  "NETWORK_ERROR",
  "STATE_COMMIT_FAILED",
  "LIVE2D_UPDATE_FAILED",
  "RESPONSE_FAILED",
  "CHARACTER_DELETED",
  "RESOURCE_UNAVAILABLE",
  "SUPERSEDED",
]);

function errorCodeOf(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}

function errorDetailsOf(error: unknown): Record<string, unknown> {
  if (typeof error === "object" && error !== null && "details" in error) {
    const details = (error as { details?: unknown }).details;
    if (details && typeof details === "object" && !Array.isArray(details)) {
      return details as Record<string, unknown>;
    }
  }
  return {};
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function looksLikeNetworkError(error: unknown): boolean {
  const text = `${error instanceof Error ? error.name : ""} ${messageOf(error)}`.toLowerCase();
  return /(network|fetch|timeout|offline|econn|enotfound|网络|超时)/.test(text);
}

function classifyFailure(
  stage: CharacterSwitchStage,
  error: unknown,
): CharacterSwitchFailureCode {
  const code = errorCodeOf(error);
  if (code && FAILURE_CODES.has(code as CharacterSwitchFailureCode)) {
    return code as CharacterSwitchFailureCode;
  }
  if (looksLikeNetworkError(error)) return "NETWORK_ERROR";
  switch (stage) {
    case "RESOLVE":
      return "RESOLVE_FAILED";
    case "VALIDATE_PROFILE":
      return "PROFILE_INVALID";
    case "BUILD_PERSONA":
      return "PERSONA_BUILD_FAILED";
    case "PREPARE_MODEL":
      return "MODEL_LOAD_FAILED";
    case "COMMIT_SESSION_STATE":
      return "STATE_COMMIT_FAILED";
    case "UPDATE_LIVE2D":
      return "LIVE2D_UPDATE_FAILED";
    case "GENERATE_RESPONSE":
      return "RESPONSE_FAILED";
    default:
      return "INVALID_ARGUMENT";
  }
}

function candidatesOf(error: unknown): readonly RuntimeCharacterCandidate[] | undefined {
  const raw = errorDetailsOf(error)["candidates"];
  if (!Array.isArray(raw)) return undefined;
  const candidates: RuntimeCharacterCandidate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const characterId = typeof record["characterId"] === "string" ? record["characterId"] : "";
    const name = typeof record["name"] === "string" ? record["name"] : "";
    if (!characterId || !name) continue;
    candidates.push({
      characterId,
      name,
      ...(typeof record["source"] === "string" ? { source: record["source"] } : {}),
      ...(typeof record["series"] === "string" ? { series: record["series"] } : {}),
      ...(Array.isArray(record["aliases"])
        ? {
            aliases: record["aliases"].filter(
              (alias): alias is string => typeof alias === "string",
            ),
          }
        : {}),
    });
  }
  return candidates.length > 0 ? candidates : undefined;
}

function findCharacter(characterId: string): CharacterRecord | null {
  if (!characterId) return null;
  return (
    loadCharacterCollection()?.characters.find(
      (character) => character.identity.characterId === characterId,
    ) ?? null
  );
}

export interface RunCharacterSwitchOptions {
  readonly ports: CharacterRuntimePorts;
  readonly now?: number;
}

/**
 * 执行一次切换事务。返回结构化成功/失败，不向调用方抛领域异常；
 * 调用方（Agent 工具）负责把 failure code 映射成工具错误码。
 */
export async function runCharacterSwitchTransaction(
  request: CharacterSwitchRequest,
  options: RunCharacterSwitchOptions,
): Promise<CharacterSwitchResult> {
  const now = options.now ?? Date.now();
  const sessionId = (request.sessionId || "").trim();
  const stages: CharacterSwitchStageLog[] = [];
  let stage: CharacterSwitchStage = "REQUEST";
  let stageStarted = Date.now();

  const finishStage = (status: CharacterSwitchStageLog["status"], message?: string) => {
    stages.push({
      stage,
      status,
      durationMs: Math.max(0, Date.now() - stageStarted),
      ...(message ? { message } : {}),
    });
  };

  if (!sessionId) {
    finishStage("failed", "sessionId 不能为空");
    return {
      ok: false,
      code: "INVALID_ARGUMENT",
      stage: "REQUEST",
      message: "sessionId 不能为空",
      state: null,
      previousState: null,
      character: null,
      model: null,
      personaVersion: "",
      changed: false,
      stages,
      rollback: { stateRestored: false, modelRolledBack: false },
    };
  }

  const ticket = ++ticketSeq;
  latestTickets.set(sessionId, ticket);
  const previousState = loadCharacterRuntimeState(sessionId);
  const previousCharacter = previousState
    ? findCharacter(previousState.activeCharacterId)
    : null;

  let character: CharacterRecord | null = null;
  let model: CharacterModelPrepareResult | null = null;
  let personaVersion = "";
  let committed = false;

  try {
    finishStage("ok");

    stage = "RESOLVE";
    stageStarted = Date.now();
    character = await options.ports.resolveCharacter(request);
    if (!character || !character.identity.characterId) {
      throw new CharacterRuntimePortError("NOT_FOUND", "未找到目标角色。");
    }
    finishStage("ok");

    stage = "VALIDATE_PROFILE";
    stageStarted = Date.now();
    await options.ports.validateProfile(character);
    finishStage("ok");

    stage = "BUILD_PERSONA";
    stageStarted = Date.now();
    const persona = await options.ports.buildPersona(character, { sessionId });
    personaVersion = (persona.personaVersion || character.identity.version || "").trim();
    if (!personaVersion) {
      throw new CharacterRuntimePortError("PERSONA_BUILD_FAILED", "人格版本为空。");
    }
    finishStage("ok");

    stage = "PREPARE_MODEL";
    stageStarted = Date.now();
    model = await options.ports.prepareModel(character, { sessionId, personaVersion });
    if (model.status === "failed") {
      throw new CharacterRuntimePortError(
        "MODEL_LOAD_FAILED",
        model.reason || "模型加载失败。",
      );
    }
    finishStage(
      "ok",
      model.status === "missing" ? "模型缺失，降级为纯对话" : undefined,
    );

    stage = "COMMIT_SESSION_STATE";
    stageStarted = Date.now();
    if (latestTickets.get(sessionId) !== ticket) {
      throw new CharacterRuntimePortError("SUPERSEDED", "切换被更新的请求取代。");
    }
    if (!findCharacter(character.identity.characterId)) {
      throw new CharacterRuntimePortError(
        "CHARACTER_DELETED",
        `目标角色在切换过程中已被删除：${character.identity.characterId}`,
      );
    }
    const changed = previousState?.activeCharacterId !== character.identity.characterId;
    const degraded = model.status === "missing";
    const nextState: CharacterRuntimeState = {
      schemaVersion: CHARACTER_RUNTIME_SCHEMA_VERSION,
      sessionId,
      activeCharacterId: character.identity.characterId,
      previousCharacterId: changed
        ? previousState?.activeCharacterId || ""
        : previousState?.previousCharacterId || "",
      personaVersion,
      activeModelId: model.modelId || "",
      relationshipMemory: collectRelationshipMemory(sessionId, character.identity.characterId),
      runtimeStatus: degraded ? "degraded" : "ready",
      modelLoadingStatus: degraded ? "missing" : "ready",
      lastError: degraded ? model.reason || "model-missing" : null,
      revision: (previousState?.revision ?? 0) + 1,
      updatedAt: new Date(now).toISOString(),
      updatedBy: "agent",
    };
    if (!saveCharacterRuntimeState(nextState)) {
      throw new CharacterRuntimePortError("STATE_COMMIT_FAILED", "会话状态写入失败。");
    }
    committed = true;
    finishStage("ok");

    stage = "UPDATE_LIVE2D";
    stageStarted = Date.now();
    await options.ports.updateLive2D(character, model, { sessionId });
    finishStage("ok");

    stage = "GENERATE_RESPONSE";
    stageStarted = Date.now();
    if (options.ports.generateResponse) {
      await options.ports.generateResponse(nextState, { sessionId });
      finishStage("ok");
    } else {
      finishStage("skipped", "无 generateResponse 端口；由 Chat 层生成回复");
    }

    return {
      ok: true,
      code: null,
      stage: "GENERATE_RESPONSE",
      state: nextState,
      previousState,
      character,
      model,
      personaVersion,
      changed,
      stages,
    };
  } catch (error) {
    const code = classifyFailure(stage, error);
    const message = messageOf(error);
    const candidates = candidatesOf(error);
    finishStage("failed", message);

    let stateRestored = false;
    if (committed) {
      stateRestored = restoreCharacterRuntimeState(sessionId, previousState);
    }

    let modelRolledBack = false;
    if (options.ports.rollbackModel && (model !== null || committed)) {
      try {
        await options.ports.rollbackModel(previousCharacter, character, {
          sessionId,
          reason: code,
        });
        modelRolledBack = true;
      } catch {
        modelRolledBack = false;
      }
    }

    return {
      ok: false,
      code,
      stage,
      message,
      state: previousState,
      previousState,
      character,
      model,
      personaVersion,
      changed: false,
      stages,
      ...(candidates ? { candidates } : {}),
      rollback: { stateRestored, modelRolledBack },
    };
  }
}
