/**
 * Character Interaction State Machine · 类型
 * ------------------------------------------------------------------
 * 只吃真实运行时事件（用户发送 / piRunner 思考与工具生命周期 / 流式输出 /
 * 任务失败与取消），不按关键词或定时器推断状态。
 *
 * 与 Phase 5 Expression Engine 的关系：
 * - 本状态机负责「当前处于什么交互阶段」（给胶囊 UI 用）；
 * - 每个被接受的事件同时映射为 CharacterExpressionEvent，交给已有引擎落表情/动作，
 *   不另建第二套情绪状态。
 */

import type { CharacterExpressionEvent } from "../expression";

/** 交互状态：语音胶囊 + 思考胶囊 + 动作映射的唯一来源 */
export type CharacterInteractionState =
  | "idle"
  | "listening"
  | "thinking"
  | "searching"
  | "retrieving"
  | "tool_executing"
  | "speaking"
  | "success"
  | "error";

/** 并发任务分类：同类计数、异类按固定优先级取最高 */
export type CharacterTaskKind = "web" | "knowledge" | "tool";

export interface CharacterEventBase {
  /** 轮次 id：事件自带时按轮次隔离，晚到的上一轮事件不会回退当前轮 */
  readonly turnId?: string;
}

/** 一次运行里的真实事件（由 AIChat 从 piRunner / 流式回调 / 搜索操作转发） */
export type CharacterEvent =
  | (CharacterEventBase & { readonly type: "USER_MESSAGE"; readonly turnId: string })
  | (CharacterEventBase & { readonly type: "THINKING_STARTED" })
  | (CharacterEventBase & { readonly type: "THINKING_FINISHED" })
  | (CharacterEventBase & {
      readonly type: "WEB_SEARCH_STARTED";
      readonly taskId: string;
      readonly detail?: string;
    })
  | (CharacterEventBase & {
      readonly type: "WEB_SEARCH_FINISHED";
      readonly taskId: string;
      readonly ok?: boolean;
      readonly message?: string;
    })
  | (CharacterEventBase & {
      readonly type: "KNOWLEDGE_SEARCH_STARTED";
      readonly taskId: string;
      readonly detail?: string;
    })
  | (CharacterEventBase & {
      readonly type: "KNOWLEDGE_SEARCH_FINISHED";
      readonly taskId: string;
      readonly ok?: boolean;
      readonly message?: string;
    })
  | (CharacterEventBase & {
      readonly type: "TOOL_EXECUTION_STARTED";
      readonly taskId: string;
      readonly toolName: string;
      readonly detail?: string;
    })
  | (CharacterEventBase & {
      readonly type: "TOOL_EXECUTION_FINISHED";
      readonly taskId: string;
      readonly ok?: boolean;
      readonly message?: string;
    })
  | (CharacterEventBase & { readonly type: "STREAM_STARTED" })
  | (CharacterEventBase & { readonly type: "STREAM_FINISHED" })
  | (CharacterEventBase & { readonly type: "TASK_COMPLETED" })
  | (CharacterEventBase & {
      readonly type: "TASK_FAILED";
      readonly message?: string;
    })
  | (CharacterEventBase & {
      readonly type: "TASK_CANCELLED";
      readonly reason?: string;
    })
  | { readonly type: "RESET" };

export type CharacterEventType = CharacterEvent["type"];

export interface CharacterActiveTask {
  readonly taskId: string;
  readonly kind: CharacterTaskKind;
  /** 展示用：搜索词 / 工具名 */
  readonly label: string;
  readonly startedAt: number;
}

export interface CharacterInteractionSnapshot {
  readonly state: CharacterInteractionState;
  readonly turnId: string;
  readonly active: readonly CharacterActiveTask[];
  readonly thinking: boolean;
  readonly streaming: boolean;
  /** 错误文案：进入 error 后保持，直到下一轮用户消息或 RESET */
  readonly error: string | null;
  /** 当前状态起始时间（胶囊动画/埋点用） */
  readonly since: number;
  readonly lastEvent: CharacterEventType | null;
  readonly revision: number;
}

export interface CharacterInteractionTransition {
  readonly accepted: boolean;
  readonly ignored: boolean;
  readonly reason?: string;
  readonly eventType: CharacterEventType;
  readonly state: CharacterInteractionState;
  readonly snapshot: CharacterInteractionSnapshot;
}

export interface CharacterInteractionOptions {
  readonly clock?: () => number;
  /** success 状态展示时长，结束后自动回 idle */
  readonly successHoldMs?: number;
  /** 单个搜索/工具任务的超时清理阈值（防止无限 loading） */
  readonly channelTimeoutMs?: number;
  /** 只思考不产出时的兜底阈值 */
  readonly thinkingTimeoutMs?: number;
  /** 结构化事件 → Phase 5 表情引擎（不传则只维护 UI 状态） */
  readonly onExpression?: (event: CharacterExpressionEvent) => void;
  readonly onLog?: (entry: CharacterInteractionLogEntry) => void;
  readonly maxLogs?: number;
}

export interface CharacterInteractionLogEntry {
  readonly at: number;
  readonly eventType: CharacterEventType;
  readonly accepted: boolean;
  readonly ignored: boolean;
  readonly from: CharacterInteractionState;
  readonly to: CharacterInteractionState;
  readonly reason?: string;
}

export interface CharacterInteractionMachine {
  handle(event: CharacterEvent): CharacterInteractionTransition;
  /** 超时清理 + success → idle；UI 低频调用即可，内部无定时器 */
  tick(now?: number): CharacterInteractionTransition | null;
  getSnapshot(): CharacterInteractionSnapshot;
  getLogs(): readonly CharacterInteractionLogEntry[];
  reset(): void;
}
