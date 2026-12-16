/**
 * CharacterModelRef ↔ Live2D 模型名转换。
 * 只做纯数据映射，不加载模型、不读写存储。
 */

import type { CharacterModelRef, CharacterRecord } from "./types";

/** 模型源对应的 Live2D 加载名（bestdori 模型名 / URL / 本地路径）。 */
export function characterModelName(model: CharacterModelRef): string {
  const source = model.source;
  if (source.type === "bestdori") return source.modelName.trim();
  if (source.type === "url") return source.url.trim();
  return source.path.trim();
}

/**
 * 选择角色的模型：优先调用方指定的模型（modelId 或加载名），
 * 否则按 defaultModelId → default → 第一个模型回退。
 */
export function resolveCharacterModel(
  character: CharacterRecord,
  preferred?: string,
): CharacterModelRef | null {
  const models = character.appearance?.models ?? [];
  if (models.length === 0) return null;
  const target = (preferred || "").trim();
  if (target) {
    const byId = models.find((model) => model.modelId === target);
    if (byId) return byId;
    const byName = models.find((model) => characterModelName(model) === target);
    if (byName) return byName;
  }
  return (
    models.find(
      (model) => model.modelId === character.appearance.defaultModelId,
    ) ??
    models.find((model) => model.default) ??
    models[0]
  );
}
