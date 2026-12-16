/**
 * 角色知识边界：把 `character_knowledge` 压缩成一行可注入 CHARACTER 段的说明。
 * ------------------------------------------------------------------
 * 只列「有哪些层/哪些主题/来源构成」，不把全文塞进人格段，避免重复注入与 token 膨胀。
 * 真正的内容由检索 API 按需提供。
 */

import {
  CHARACTER_KNOWLEDGE_LAYER_LABEL,
  type CharacterKnowledgeLayer,
  type CharacterKnowledgeRecord,
  type CharacterKnowledgeSource,
} from "./types";

export interface CharacterKnowledgeBoundaryOptions {
  /** 每层最多列出的主题数；默认 4 */
  readonly maxTitlesPerLayer?: number;
}

const LAYER_ORDER: readonly CharacterKnowledgeLayer[] = ["profile", "lore", "world"];

const NO_KNOWLEDGE_BOUNDARY =
  "角色知识库暂无资料。涉及该角色的设定、经历或关系时，直接说明「资料里没有提到」，不要编造。";

export function buildCharacterKnowledgeBoundary(
  record: CharacterKnowledgeRecord | null | undefined,
  options: CharacterKnowledgeBoundaryOptions = {},
): string {
  if (!record || record.items.length === 0) return NO_KNOWLEDGE_BOUNDARY;
  const maxTitles = Math.max(1, options.maxTitlesPerLayer ?? 4);

  const parts: string[] = [];
  for (const layer of LAYER_ORDER) {
    const titles = [
      ...new Set(
        record.items
          .filter((item) => item.layer === layer)
          .map((item) => item.title.trim())
          .filter(Boolean),
      ),
    ];
    if (titles.length === 0) continue;
    const shown = titles.slice(0, maxTitles);
    const suffix = titles.length > shown.length ? " 等" : "";
    parts.push(`${CHARACTER_KNOWLEDGE_LAYER_LABEL[layer]}：${shown.join("、")}${suffix}`);
  }

  if (parts.length === 0) return NO_KNOWLEDGE_BOUNDARY;

  const counts: Record<CharacterKnowledgeSource, number> = {
    official: 0,
    user: 0,
    "ai-generated": 0,
  };
  for (const item of record.items) counts[item.source] += 1;
  const sourceText = `来源构成：官方 ${counts.official} 条 / 用户 ${counts.user} 条 / AI 生成 ${counts["ai-generated"]} 条。`;

  return (
    `可依据的角色知识（版本 ${record.knowledgeVersion}）：${parts.join("；")}。${sourceText}` +
    " 只依据这些资料与角色设定回答；没有命中或资料未覆盖的内容，明确说明不知道，不要编造。"
  );
}

/** 无资料时统一使用的边界文案（供 UI/工具复用）。 */
export function emptyCharacterKnowledgeBoundary(): string {
  return NO_KNOWLEDGE_BOUNDARY;
}
