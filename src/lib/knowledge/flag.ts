/**
 * 统一知识视图开关（默认关闭）
 * ------------------------------------------------------------------
 * 打开后仅新增只读视图；关闭时完全不改变现有路径。
 * 用独立 key，避免与知识库/学习的既有开关混在一起。
 */
export const KNOWLEDGE_CONTRACT_FLAG = "kimo_knowledge_contract_v1";

export function isKnowledgeContractEnabled(): boolean {
  try {
    return localStorage.getItem(KNOWLEDGE_CONTRACT_FLAG) === "1";
  } catch {
    return false;
  }
}

export function setKnowledgeContractEnabled(on: boolean): void {
  try {
    localStorage.setItem(KNOWLEDGE_CONTRACT_FLAG, on ? "1" : "0");
  } catch {
    /* 存储不可用时保持默认关闭，不影响旧路径 */
  }
}
