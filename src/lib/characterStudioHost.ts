/**
 * Character Studio 宿主适配层（lumia-chat · 浏览器）。
 * ------------------------------------------------------------------
 * Phase 6a `src/lib/character/studio` 是不含 UI、按 userId 隔离的服务层；
 * 本文件只做「纯前端单用户」到该服务层的适配：
 * - 本地身份：数据都在当前浏览器 localStorage，固定一个本地 userId，
 *   不生成随机身份（清缓存后旧角色仍可编辑）；
 * - 历史角色归属：旧 Live2D 迁移来的自定义角色没有 ownerId，打开编辑器时补归属，
 *   否则 Studio 的写权限校验会拒绝；
 * - 列表分组、角色包预览、导出下载与错误文案。
 * 不新增协议、不改 Live2D 渲染，也不直接读写 Phase 6a 的内部 key。
 */

import { loadCharacterCollection, saveCharacterCollection } from "./character/store";
import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterRecord,
  type CharacterSource,
} from "./character/types";
import {
  CharacterStudioError,
  checkResources,
  exportCharacterPackage,
  parseCharacterPackage,
  type CharacterPackage,
  type CharacterResourceCheck,
  type CharacterStudioContext,
} from "./character/studio";

/**
 * 本地身份。LumiaChat 没有账号体系，角色数据只存在当前浏览器；
 * 固定值保证「清空缓存后重新打开」不会把旧角色判成别人的。
 */
export const LOCAL_STUDIO_USER_ID = "local-browser";

export function localStudioContext(sessionId = ""): CharacterStudioContext {
  return { userId: LOCAL_STUDIO_USER_ID, sessionId: sessionId.trim() };
}

/** Studio 列表分组：自定义（含 AI 辅助）/ 导入 / 官方只读。 */
export type StudioCharacterGroupId = "custom" | "imported" | "official";

export interface StudioCharacterGroup {
  readonly id: StudioCharacterGroupId;
  readonly label: string;
  readonly hint: string;
  readonly readOnly: boolean;
  readonly characters: readonly CharacterRecord[];
}

export const STUDIO_GROUP_META: Record<
  StudioCharacterGroupId,
  { readonly label: string; readonly hint: string; readonly readOnly: boolean }
> = {
  custom: {
    label: "自定义角色",
    hint: "本机创建或复制，可编辑、导出与删除",
    readOnly: false,
  },
  imported: {
    label: "导入角色",
    hint: "从角色包导入，可编辑与再次导出",
    readOnly: false,
  },
  official: {
    label: "官方角色",
    hint: "内置名册，只读；可复制后再改",
    readOnly: true,
  },
};

export function characterSourceLabel(source: CharacterSource): string {
  if (source === "official") return "官方";
  if (source === "imported") return "导入";
  if (source === "ai-assisted") return "AI 辅助";
  return "自定义";
}

export function studioGroupOf(character: CharacterRecord): StudioCharacterGroupId {
  if (character.identity.source === "official") return "official";
  if (character.identity.source === "imported") return "imported";
  return "custom";
}

/** 读取本机全部角色（官方 + 私有），按组拆分；空组也返回，UI 好显示空态。 */
export function groupStudioCharacters(
  characters: readonly CharacterRecord[],
): StudioCharacterGroup[] {
  const buckets: Record<StudioCharacterGroupId, CharacterRecord[]> = {
    custom: [],
    imported: [],
    official: [],
  };
  for (const character of characters) {
    buckets[studioGroupOf(character)].push(character);
  }
  return (["custom", "imported", "official"] as const).map((id) => ({
    id,
    ...STUDIO_GROUP_META[id],
    characters: buckets[id],
  }));
}

export function readStudioCharacters(): CharacterRecord[] {
  return [...(loadCharacterCollection()?.characters ?? [])];
}

/**
 * 旧数据迁移生成的自定义角色没有 ownerId。首次在 Studio 里编辑/删除它时补上本地归属，
 * 否则 Phase 6a 的 `assertWritable` 会按「别人的角色」拒绝。
 * 官方角色不动；已有 ownerId 的不覆盖。
 */
export function adoptLocalCharacterOwnership(
  characterId: string,
): CharacterRecord | null {
  const collection = loadCharacterCollection();
  if (!collection) return null;
  const target = collection.characters.find(
    (item) => item.identity.characterId === characterId,
  );
  if (!target) return null;
  if (target.identity.source === "official") return target;
  if (target.metadata.ownerId) return target;
  const next: CharacterRecord = {
    ...target,
    metadata: { ...target.metadata, ownerId: LOCAL_STUDIO_USER_ID },
  };
  const saved = saveCharacterCollection({
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters: collection.characters.map((item) =>
      item.identity.characterId === characterId ? next : item,
    ),
    updatedAt: new Date().toISOString(),
  });
  return saved ? next : target;
}

/** 错误文案：优先用服务层给的中文原因，再补资源路径/原因码。 */
export function studioErrorMessage(error: unknown): string {
  if (error instanceof CharacterStudioError) {
    const details = error.details ?? {};
    const resource = details["resource"] as { path?: string } | undefined;
    const path = typeof resource?.path === "string" ? resource.path : "";
    const reason =
      typeof details["reason"] === "string" ? (details["reason"] as string) : "";
    const base = error.message || "操作失败";
    if (path) return `${base}（${path}${reason ? ` · ${reason}` : ""}）`;
    if (reason) return `${base}（${reason}）`;
    return base;
  }
  if (error instanceof Error && error.message) return error.message;
  return "操作失败，请稍后重试";
}

export interface StudioPackagePreview {
  readonly ok: boolean;
  readonly error?: string;
  readonly package?: CharacterPackage;
  readonly checks: readonly CharacterResourceCheck[];
  readonly warnings: readonly string[];
}

/** 导入前预览：只解析/校验，不写库。Schema、来源、资源清单都展示给用户确认。 */
export async function previewStudioPackage(
  raw: string,
): Promise<StudioPackagePreview> {
  try {
    const pkg = parseCharacterPackage(raw);
    const checks = await checkResources(pkg.resources);
    const warnings: string[] = [];
    if (pkg.source === "official") {
      warnings.push("来源标记为官方；导入后一律记为「导入」，不会获得官方只读身份。");
    }
    const ids = new Set(
      (loadCharacterCollection()?.characters ?? []).map(
        (item) => item.identity.characterId,
      ),
    );
    if (ids.has(pkg.character.identity.characterId)) {
      warnings.push("本机已有相同角色 id，导入时会自动改名以免覆盖。");
    }
    for (const check of checks) {
      if (!check.valid && !check.resource.required) {
        warnings.push(`可选资源不可用：${check.resource.path}`);
      }
    }
    return { ok: true, package: pkg, checks, warnings };
  } catch (error) {
    return {
      ok: false,
      error: studioErrorMessage(error),
      checks: [],
      warnings: [],
    };
  }
}

export function packageToJson(pkg: CharacterPackage): string {
  return JSON.stringify(pkg, null, 2);
}

/** 导出角色包预览：Schema 版本 / 来源 / 资源清单。 */
export function buildStudioExport(characterId: string): CharacterPackage {
  return exportCharacterPackage(characterId, localStudioContext());
}

/** 触发浏览器下载；测试或受限环境下失败返回 false，由调用方提示。 */
export function downloadCharacterPackage(pkg: CharacterPackage): boolean {
  try {
    const blob = new Blob([packageToJson(pkg)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `lumia-character-${pkg.character.identity.characterId}.json`;
    anchor.rel = "noopener";
    anchor.click();
    // 部分浏览器在 click 后立刻 revoke 会中断下载，延后释放。
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
