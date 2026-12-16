/**
 * 可插拔语义检索接口（扩展点，不引入向量库）
 * ------------------------------------------------------------------
 * 默认没有实现：检索完全走关键词（L1 倒排 + 字段权重）。
 * 宿主未来可以注入一个基于远程 embedding / 本地 worker 的 retriever，
 * 检索层只依赖下面的接口，不依赖任何向量库 SDK。
 */

import type {
  CharacterKnowledgeLayer,
  CharacterKnowledgeSource,
} from "./types";

export interface CharacterSemanticSearchInput {
  readonly characterId: string;
  readonly query: string;
  readonly limit: number;
  readonly layers?: readonly CharacterKnowledgeLayer[];
  readonly sources?: readonly CharacterKnowledgeSource[];
}

export interface CharacterSemanticHit {
  /** 必须回传角色内条目 id（CharacterKnowledgeItem.id） */
  readonly itemId: string;
  /** 越大越相关；由 retriever 自行定义量纲 */
  readonly score: number;
}

export interface CharacterSemanticRetriever {
  readonly id: string;
  search(
    input: CharacterSemanticSearchInput,
  ): Promise<readonly CharacterSemanticHit[]> | readonly CharacterSemanticHit[];
}

let activeRetriever: CharacterSemanticRetriever | null = null;

/** 注入/替换语义检索实现；传 null 表示关闭。 */
export function setCharacterSemanticRetriever(
  retriever: CharacterSemanticRetriever | null,
): void {
  activeRetriever = retriever;
}

export function getCharacterSemanticRetriever(): CharacterSemanticRetriever | null {
  return activeRetriever;
}

/** 测试用：清理全局注入，避免用例互相影响。 */
export function resetCharacterSemanticRetrieverForTests(): void {
  activeRetriever = null;
}
