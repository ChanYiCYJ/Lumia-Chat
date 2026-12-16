/**
 * Character Session Runtime · 类型（Phase 4）
 * ------------------------------------------------------------------
 * 每个会话一条 runtime state；切换角色走显式事务：
 * REQUEST → RESOLVE → VALIDATE_PROFILE → BUILD_PERSONA → PREPARE_MODEL
 *   → COMMIT_SESSION_STATE → UPDATE_LIVE2D → GENERATE_RESPONSE
 *
 * 任一阶段失败都回到切换前状态；模型缺失（而不是加载失败）时降级为纯对话。
 */

import type { CharacterModelRef, CharacterRecord } from "../types";

export const CHARACTER_RUNTIME_SCHEMA_VERSION = 1;

export type CharacterRuntimeStatus =
  | "idle"
  | "switching"
  | "ready"
  | "degraded"
  | "failed";

export type CharacterModelLoadingStatus =
  | "unloaded"
  | "loading"
  | "ready"
  | "missing"
  | "failed"
  | "skipped";

export interface CharacterRuntimeMemoryEntry {
  readonly id: string;
  readonly content: string;
  readonly source: "user" | "agent";
  readonly updatedAt: string;
}

export interface CharacterRuntimeState {
  readonly schemaVersion: typeof CHARACTER_RUNTIME_SCHEMA_VERSION;
  readonly sessionId: string;
  readonly activeCharacterId: string;
  readonly previousCharacterId: string;
  readonly personaVersion: string;
  readonly activeModelId: string;
  /** 本会话可见的关系记忆快照（不写官方知识） */
  readonly relationshipMemory: readonly CharacterRuntimeMemoryEntry[];
  readonly runtimeStatus: CharacterRuntimeStatus;
  readonly modelLoadingStatus: CharacterModelLoadingStatus;
  readonly lastError: string | null;
  readonly revision: number;
  readonly updatedAt: string;
  readonly updatedBy: "agent" | "user" | "system";
}

export type CharacterSwitchStage =
  | "REQUEST"
  | "RESOLVE"
  | "VALIDATE_PROFILE"
  | "BUILD_PERSONA"
  | "PREPARE_MODEL"
  | "COMMIT_SESSION_STATE"
  | "UPDATE_LIVE2D"
  | "GENERATE_RESPONSE";

export type CharacterSwitchFailureCode =
  | "INVALID_ARGUMENT"
  | "NOT_FOUND"
  | "AMBIGUOUS"
  | "RESOLVE_FAILED"
  | "PROFILE_INVALID"
  | "PERSONA_BUILD_FAILED"
  | "MODEL_LOAD_FAILED"
  | "NETWORK_ERROR"
  | "STATE_COMMIT_FAILED"
  | "LIVE2D_UPDATE_FAILED"
  | "RESPONSE_FAILED"
  | "CHARACTER_DELETED"
  | "RESOURCE_UNAVAILABLE"
  | "SUPERSEDED";

export interface CharacterSwitchRequest {
  readonly sessionId: string;
  readonly characterId?: string;
  readonly characterName?: string;
  /** 可选调用方请求 id，仅用于日志/排查 */
  readonly requestId?: string;
}

export interface CharacterPersonaBuildResult {
  readonly personaVersion: string;
  readonly prompt?: string;
}

export interface CharacterModelPrepareResult {
  readonly status: "ready" | "missing" | "failed";
  readonly modelId?: string;
  readonly reason?: string;
}

export interface CharacterModelRefInfo {
  readonly character: CharacterRecord;
  readonly model: CharacterModelRef;
}

/** 可注入端口：模型准备/ Live2D 更新不直接依赖 UI。 */
export interface CharacterRuntimePorts {
  resolveCharacter(request: CharacterSwitchRequest): Promise<CharacterRecord> | CharacterRecord;
  validateProfile(character: CharacterRecord): Promise<void> | void;
  buildPersona(
    character: CharacterRecord,
    context: { readonly sessionId: string },
  ): Promise<CharacterPersonaBuildResult> | CharacterPersonaBuildResult;
  prepareModel(
    character: CharacterRecord,
    context: { readonly sessionId: string; readonly personaVersion: string },
  ): Promise<CharacterModelPrepareResult> | CharacterModelPrepareResult;
  updateLive2D(
    character: CharacterRecord,
    model: CharacterModelPrepareResult,
    context: { readonly sessionId: string },
  ): Promise<void> | void;
  generateResponse?(
    state: CharacterRuntimeState,
    context: { readonly sessionId: string },
  ): Promise<void> | void;
  /** 切换失败/被更新请求取代时，回滚已准备的模型资源。 */
  rollbackModel?(
    previous: CharacterRecord | null,
    attempted: CharacterRecord | null,
    context: { readonly sessionId: string; readonly reason: string },
  ): Promise<void> | void;
}

export interface CharacterSwitchStageLog {
  readonly stage: CharacterSwitchStage;
  readonly status: "ok" | "failed" | "skipped";
  readonly durationMs: number;
  readonly message?: string;
}

export interface CharacterSwitchSuccess {
  readonly ok: true;
  readonly code: null;
  readonly stage: "GENERATE_RESPONSE";
  readonly state: CharacterRuntimeState;
  readonly previousState: CharacterRuntimeState | null;
  readonly character: CharacterRecord;
  readonly model: CharacterModelPrepareResult;
  readonly personaVersion: string;
  readonly changed: boolean;
  readonly stages: readonly CharacterSwitchStageLog[];
}

export interface CharacterSwitchFailure {
  readonly ok: false;
  readonly code: CharacterSwitchFailureCode;
  readonly stage: CharacterSwitchStage;
  readonly message: string;
  readonly state: CharacterRuntimeState | null;
  readonly previousState: CharacterRuntimeState | null;
  readonly character: CharacterRecord | null;
  readonly model: CharacterModelPrepareResult | null;
  readonly personaVersion: string;
  readonly changed: false;
  readonly stages: readonly CharacterSwitchStageLog[];
  readonly candidates?: readonly RuntimeCharacterCandidate[];
  readonly rollback: {
    readonly stateRestored: boolean;
    readonly modelRolledBack: boolean;
  };
}

export type CharacterSwitchResult = CharacterSwitchSuccess | CharacterSwitchFailure;

export interface RuntimeCharacterCandidate {
  readonly characterId: string;
  readonly name: string;
  readonly source?: string;
  readonly series?: string;
  readonly aliases?: readonly string[];
}

/** 端口层错误：事务只读取 code/details，不依赖 Agent 层类型。 */
export class CharacterRuntimePortError extends Error {
  readonly code: CharacterSwitchFailureCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: CharacterSwitchFailureCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CharacterRuntimePortError";
    this.code = code;
    this.details = details;
  }
}

export interface CharacterSessionRecovery {
  readonly status: "restored" | "empty" | "degraded" | "failed";
  readonly state: CharacterRuntimeState | null;
  readonly character: CharacterRecord | null;
  readonly repaired: boolean;
  readonly reason:
    | "no-state"
    | "active-character-missing"
    | "previous-character-missing"
    | "ok";
}
