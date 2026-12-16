/**
 * Character Studio · 数据/服务层类型（Phase 6a）
 * ------------------------------------------------------------------
 * 不含 UI。官方角色只读；用户私有角色按 userId / 可选 sessionId 隔离。
 */

import type {
  CharacterAiAssist,
  CharacterAppearance,
  CharacterKnowledge,
  CharacterModelRef,
  CharacterPersona,
  CharacterProfile,
  CharacterRecord,
  CharacterRelationships,
  CharacterSource,
  CharacterVoice,
} from "../types";

export type CharacterStudioPermission = "read" | "write" | "auto";

export interface CharacterStudioContext {
  readonly userId: string;
  readonly sessionId?: string;
  readonly permission?: CharacterStudioPermission;
  readonly now?: number;
}

export type CharacterStudioErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_ARGUMENT"
  | "IMMUTABLE_OFFICIAL"
  | "VERSION_CONFLICT"
  | "INVALID_PACKAGE"
  | "UNTRUSTED_PATH"
  | "RESOURCE_MISSING"
  | "AI_CONFIRMATION_REQUIRED"
  | "NO_DATA"
  | "WRITE_FAILED";

export class CharacterStudioError extends Error {
  readonly code: CharacterStudioErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: CharacterStudioErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CharacterStudioError";
    this.code = code;
    this.details = details;
  }
}

export interface CharacterStudioCreateInput {
  readonly characterId?: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly profile?: CharacterProfile;
  readonly persona?: CharacterPersona;
  readonly knowledge?: CharacterKnowledge;
  readonly appearance?: CharacterAppearance;
  readonly voice?: CharacterVoice;
  readonly relationships?: CharacterRelationships;
  /** 只允许 custom / ai-assisted，官方由宿主维护。 */
  readonly source?: Extract<CharacterSource, "custom" | "ai-assisted">;
  readonly version?: string;
  readonly personaVersion?: string;
  readonly scope?: "user" | "session";
  readonly aiAssisted?: CharacterAiAssist;
  readonly derivedFrom?: string;
}

export interface CharacterStudioUpdateInput {
  readonly identity?: {
    readonly name?: string;
    readonly aliases?: readonly string[];
    readonly version?: string;
  };
  readonly profile?: CharacterProfile;
  readonly persona?: CharacterPersona;
  readonly knowledge?: CharacterKnowledge;
  readonly appearance?: CharacterAppearance;
  readonly voice?: CharacterVoice;
  readonly relationships?: CharacterRelationships;
  readonly personaVersion?: string;
  /** 乐观并发：不匹配返回 VERSION_CONFLICT。 */
  readonly expectedRevision?: number;
  readonly changeNote?: string;
}

export interface CharacterStudioCopyOptions {
  readonly name?: string;
  readonly characterId?: string;
}

export interface CharacterResourceItem {
  readonly id: string;
  readonly kind: "avatar" | "portrait" | "background" | "model" | "other";
  readonly path: string;
  readonly required: boolean;
  readonly source: CharacterSource;
  readonly modelId?: string;
}

export interface CharacterResourceCheck {
  readonly resource: CharacterResourceItem;
  readonly valid: boolean;
  readonly exists: boolean | "unknown";
  readonly reason?: string;
}

export const CHARACTER_PACKAGE_FORMAT = "lumia-character-package";
export const CHARACTER_PACKAGE_VERSION = 1;

export interface CharacterPackageResource extends CharacterResourceItem {}

export interface CharacterPackage {
  readonly format: typeof CHARACTER_PACKAGE_FORMAT;
  readonly packageVersion: typeof CHARACTER_PACKAGE_VERSION;
  readonly exportedAt: string;
  /** 导出时角色来源；导入方一律落为 imported，不继承 official。 */
  readonly source: CharacterSource;
  readonly character: CharacterRecord;
  readonly resources: readonly CharacterPackageResource[];
}

export interface CharacterPackageImportOptions {
  readonly resourceExists?: (
    resource: CharacterPackageResource,
  ) => boolean | Promise<boolean>;
  readonly trustedHosts?: readonly string[];
  readonly characterId?: string;
  readonly scope?: "user" | "session";
}

export interface CharacterPackageImportResult {
  readonly character: CharacterRecord;
  readonly resources: readonly CharacterResourceCheck[];
  readonly warnings: readonly string[];
}

export type CharacterVersionAction =
  | "create"
  | "update"
  | "copy"
  | "import"
  | "rollback";

export interface CharacterVersionSummary {
  readonly version: number;
  readonly characterVersion: string;
  readonly personaVersion: string;
  readonly revision: number;
  readonly action: CharacterVersionAction;
  readonly changedAt: string;
  readonly changedBy: string;
  readonly changedFields: readonly string[];
  readonly note?: string;
}

export interface CharacterVersionRecord extends CharacterVersionSummary {
  readonly snapshot: CharacterRecord;
}

export interface CharacterRollbackTarget {
  readonly version?: number;
  readonly revision?: number;
}

export interface CharacterAiDraftSuggestion {
  readonly profile?: CharacterProfile;
  readonly persona?: CharacterPersona;
  readonly model?: string;
}

export interface CharacterAiCharacterDraft {
  readonly draftId: string;
  readonly status: "ai-generated";
  readonly confirmed: false;
  readonly createdAt: string;
  readonly name: string;
  readonly profile: CharacterProfile;
  readonly persona: CharacterPersona;
  readonly source: "ai-assisted";
  readonly fields: readonly string[];
  readonly model?: string;
}

export interface CharacterAiConfirmOptions {
  readonly confirmed: boolean;
  readonly name?: string;
  readonly profile?: CharacterProfile;
  readonly persona?: CharacterPersona;
  readonly characterId?: string;
  readonly scope?: "user" | "session";
}

export interface CharacterAssetKind {
  readonly kind: "avatar" | "portrait" | "background";
}

export interface CharacterModelBindingInput {
  readonly model: CharacterModelRef;
}
