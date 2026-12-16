/**
 * Character Studio · 资源清单、路径校验与可用性检查。
 * 只做字符串/URL 校验，不 fetch、不执行资源。
 */

import type { CharacterModelRef, CharacterRecord } from "../types";
import { CharacterStudioError } from "./types";
import type {
  CharacterPackageResource,
  CharacterResourceCheck,
  CharacterResourceItem,
} from "./types";

export const DEFAULT_TRUSTED_HOSTS: readonly string[] = [
  "bestdori.com",
  "raw.githubusercontent.com",
  "model.hacxy.cn",
];

export function modelSourcePath(model: CharacterModelRef): string {
  if (model.source.type === "bestdori") {
    return `/api/live2d/asset/jp/live2d/chara/${model.source.modelName}_rip/buildData.asset`;
  }
  if (model.source.type === "url") return model.source.url;
  return model.source.path;
}

export function collectCharacterResources(
  character: CharacterRecord,
): CharacterResourceItem[] {
  const resources: CharacterResourceItem[] = [];
  const source = character.identity.source;
  if (character.profile.avatarUrl) {
    resources.push({
      id: "avatar",
      kind: "avatar",
      path: character.profile.avatarUrl,
      required: false,
      source,
    });
  }
  if (character.profile.portraitUrl) {
    resources.push({
      id: "portrait",
      kind: "portrait",
      path: character.profile.portraitUrl,
      required: false,
      source,
    });
  }
  if (character.appearance.backgroundUrl) {
    resources.push({
      id: "background",
      kind: "background",
      path: character.appearance.backgroundUrl,
      required: false,
      source,
    });
  }
  for (const model of character.appearance.models) {
    resources.push({
      id: `model:${model.modelId}`,
      kind: "model",
      path: modelSourcePath(model),
      required: true,
      source,
      modelId: model.modelId,
    });
  }
  return resources;
}

export interface ResourcePathResult {
  readonly valid: boolean;
  readonly reason?: string;
  readonly external: boolean;
}

export function validateResourcePath(
  path: string,
  trustedHosts: readonly string[] = DEFAULT_TRUSTED_HOSTS,
): ResourcePathResult {
  const value = (path || "").trim();
  if (!value) return { valid: false, reason: "empty-path", external: false };
  const lower = value.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("file:") ||
    lower.startsWith("blob:")
  ) {
    return { valid: false, reason: "untrusted-scheme", external: false };
  }
  if (value.startsWith("//")) {
    return { valid: false, reason: "protocol-relative-path", external: false };
  }
  if (value.includes("\\") || value.split("/").includes("..")) {
    return { valid: false, reason: "path-traversal", external: false };
  }
  if (lower.startsWith("https://")) {
    let host = "";
    try {
      host = new URL(value).hostname.toLowerCase();
    } catch {
      return { valid: false, reason: "invalid-url", external: true };
    }
    if (!trustedHosts.some((item) => host === item || host.endsWith(`.${item}`))) {
      return { valid: false, reason: "untrusted-host", external: true };
    }
    return { valid: true, external: true };
  }
  if (lower.startsWith("http://")) {
    return { valid: false, reason: "insecure-http", external: true };
  }
  if (!value.startsWith("/") && !/^[A-Za-z0-9._~-]/.test(value)) {
    return { valid: false, reason: "invalid-relative-path", external: false };
  }
  return { valid: true, external: false };
}

function defaultResourceExists(resource: CharacterPackageResource): boolean {
  const result = validateResourcePath(resource.path);
  return result.valid;
}

export function checkCharacterResources(
  character: CharacterRecord,
  options: {
    readonly resourceExists?: (
      resource: CharacterResourceItem,
    ) => boolean | Promise<boolean>;
    readonly trustedHosts?: readonly string[];
  } = {},
): Promise<CharacterResourceCheck[]> {
  const items = collectCharacterResources(character);
  return checkResources(items, options);
}

export async function checkResources(
  resources: readonly CharacterResourceItem[],
  options: {
    readonly resourceExists?: (
      resource: CharacterResourceItem,
    ) => boolean | Promise<boolean>;
    readonly trustedHosts?: readonly string[];
  } = {},
): Promise<CharacterResourceCheck[]> {
  const checks: CharacterResourceCheck[] = [];
  for (const resource of resources) {
    const pathResult = validateResourcePath(
      resource.path,
      options.trustedHosts ?? DEFAULT_TRUSTED_HOSTS,
    );
    if (!pathResult.valid) {
      checks.push({
        resource,
        valid: false,
        exists: false,
        reason: pathResult.reason,
      });
      continue;
    }
    let exists: boolean | "unknown" = "unknown";
    try {
      if (options.resourceExists) {
        exists = await options.resourceExists(resource);
      } else {
        exists = defaultResourceExists(resource as CharacterPackageResource);
      }
    } catch {
      exists = false;
    }
    checks.push({
      resource,
      valid: exists !== false,
      exists,
      ...(exists === false ? { reason: "resource-missing" } : {}),
    });
  }
  return checks;
}

const UNTRUSTED_REASONS = new Set([
  "untrusted-scheme",
  "protocol-relative-path",
  "path-traversal",
  "invalid-url",
  "untrusted-host",
  "insecure-http",
  "invalid-relative-path",
]);

export function assertResourcesValid(checks: readonly CharacterResourceCheck[]): void {
  const failed = checks.find(
    (check) =>
      !check.valid &&
      (check.reason !== "resource-missing" || check.resource.required),
  );
  if (!failed) return;
  if (failed.reason && UNTRUSTED_REASONS.has(failed.reason)) {
    throw new CharacterStudioError("UNTRUSTED_PATH", "资源路径不可信。", {
      resource: failed.resource,
      reason: failed.reason,
    });
  }
  throw new CharacterStudioError("RESOURCE_MISSING", "资源不存在或不可用。", {
    resource: failed.resource,
    reason: failed.reason,
  });
}
