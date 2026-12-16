/**
 * Character Interaction（Live2D 对话页状态机）
 *
 * - `types`    CharacterEvent / CharacterInteractionState / 快照
 * - `machine`  纯事件状态机（并发计数、乱序忽略、超时/失败/取消清理）
 *
 * 表情与动作不在这里重新实现：状态机把事件转成 Phase 5 CharacterExpressionEvent，
 * 由 `character/expression` 的引擎统一落 expression/motion。
 */

export * from "./types";
export * from "./machine";
