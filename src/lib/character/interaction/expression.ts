/**
 * Character Interaction State Layer · Phase 5 Expression Bridge
 * ------------------------------------------------------------------
 * 交互状态 → Phase 5 结构化事件（thinking.start / reply.start / tool.start /
 * tool.success / reply.error / idle）。不直接调 Live2D，也不修改 expression engine。
 *
 * 降级链：
 * 1. 没有 expression engine → 只记录映射结果，不产生任何表现（no-op）；
 * 2. 状态没有专用表现（listening）→ 降级 idle/neutral；
 * 3. 模型缺对应 emotion 映射 → 由 Phase 5 自己降级 neutral（已有行为）；
 * 4. 引擎抛错 → 桥接记录 lastError，不打断聊天。
 */

import type {
  CharacterExpressionEngine,
  CharacterExpressionEvent,
  CharacterExpressionTransition,
} from "../expression";
import type {
  CharacterInteractionMachine,
  CharacterInteractionSnapshot,
  CharacterInteractionState,
} from "./types";

export interface InteractionExpressionRule {
  readonly event: CharacterExpressionEvent["type"];
  /** searching/retrieving/tool_executing/success 使用的默认工具名 */
  readonly toolName?: string;
  /** 该状态没有专用表现，映射为中性降级 */
  readonly degraded?: boolean;
}

/**
 * 状态 → 事件映射表（PR 正文同步展示）。
 * 事件到情绪的最终规则由 Phase 5 `DEFAULT_EVENT_RULES` 决定。
 */
export const INTERACTION_EXPRESSION_TABLE: Readonly<
  Record<CharacterInteractionState, InteractionExpressionRule>
> = {
  idle: { event: "idle" },
  listening: { event: "idle", degraded: true },
  thinking: { event: "thinking.start" },
  searching: { event: "tool.start", toolName: "web_search" },
  retrieving: { event: "tool.start", toolName: "kb_search" },
  tool_executing: { event: "tool.start", toolName: "tool" },
  speaking: { event: "reply.start" },
  success: { event: "tool.success", toolName: "tool" },
  error: { event: "reply.error" },
};

/** 纯映射：永远返回一个合法事件；未知状态降级 idle。 */
export function expressionEventForInteraction(
  snapshot: CharacterInteractionSnapshot,
): CharacterExpressionEvent {
  const rule = INTERACTION_EXPRESSION_TABLE[snapshot.state];
  const turnId = snapshot.turnId || undefined;
  const toolName = snapshot.lastToolName || rule?.toolName || "tool";

  switch (rule?.event) {
    case "thinking.start":
      return { type: "thinking.start", ...(turnId ? { turnId } : {}) };
    case "reply.start":
      return { type: "reply.start", ...(turnId ? { turnId } : {}) };
    case "tool.start":
      return {
        type: "tool.start",
        toolName,
        ...(turnId ? { turnId } : {}),
      };
    case "tool.success":
      return {
        type: "tool.success",
        toolName,
        ...(turnId ? { turnId } : {}),
      };
    case "reply.error":
      return {
        type: "reply.error",
        ...(snapshot.lastError ? { message: snapshot.lastError } : {}),
        ...(turnId ? { turnId } : {}),
      };
    case "idle":
    default:
      return { type: "idle" };
  }
}

export interface CharacterInteractionExpressionBridgeOptions {
  /** 订阅时立即把当前状态推一次（默认 false，避免无事件时改表现） */
  readonly emitCurrent?: boolean;
  /** 每次映射成功后的观察回调（日志/调试），异常被隔离 */
  readonly onEvent?: (
    event: CharacterExpressionEvent,
    snapshot: CharacterInteractionSnapshot,
  ) => void;
}

export interface CharacterInteractionExpressionBridge {
  dispose(): void;
  getLastEvent(): CharacterExpressionEvent | null;
  getLastTransition(): CharacterExpressionTransition | null;
  getLastError(): string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 订阅交互状态机并转发给 expression engine。
 * 只在「状态真的变化」时转发；并发工具开始/结束但状态不变时不重复触发表现。
 */
export function createCharacterInteractionExpressionBridge(
  machine: CharacterInteractionMachine,
  engine?: CharacterExpressionEngine | null,
  options: CharacterInteractionExpressionBridgeOptions = {},
): CharacterInteractionExpressionBridge {
  let lastEvent: CharacterExpressionEvent | null = null;
  let lastTransition: CharacterExpressionTransition | null = null;
  let lastError: string | null = null;

  const apply = (snapshot: CharacterInteractionSnapshot): void => {
    const event = expressionEventForInteraction(snapshot);
    lastEvent = event;
    try {
      options.onEvent?.(event, snapshot);
    } catch {
      /* 观察回调失败不影响桥接 */
    }
    if (!engine) return;
    try {
      lastTransition = engine.handle(event);
      lastError = null;
    } catch (error) {
      lastError = messageOf(error);
    }
  };

  const unsubscribe = machine.subscribe((snapshot, transition) => {
    if (!transition.accepted || transition.from === transition.to) return;
    apply(snapshot);
  });

  if (options.emitCurrent) apply(machine.getSnapshot());

  return {
    dispose(): void {
      unsubscribe();
    },
    getLastEvent: () => lastEvent,
    getLastTransition: () => lastTransition,
    getLastError: () => lastError,
  };
}
