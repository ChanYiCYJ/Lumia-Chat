/**
 * Character Expression Engine · 状态机
 * ------------------------------------------------------------------
 * 结构化事件 → 情绪/状态 → 每模型 expression/motion 映射 → 可注入 runtime。
 *
 * - 同状态 500ms 去重；不同状态 200ms 内只有更高优先级能打断；
 * - 高优先级情绪持有 holdMs，低优先级事件进入 pending，由 tick 在持有结束后落地；
 * - 映射缺失降级 neutral，neutral 也缺失则 runtime.reset（无模型纯空实现）；
 * - runtime 同步/异步失败只记录 lastError，不影响聊天。
 */

import {
  mergeEventRules,
  priorityForEmotion,
  resolveExpression,
  stateForEmotion,
  type CharacterExpressionResolution,
} from "./mapping";
import { createNoopExpressionRuntime } from "./runtime";
import type {
  CharacterEmotion,
  CharacterExpressionBinding,
  CharacterExpressionEngine,
  CharacterExpressionEngineOptions,
  CharacterExpressionEvent,
  CharacterExpressionEventRule,
  CharacterExpressionLogEntry,
  CharacterExpressionMap,
  CharacterExpressionRule,
  CharacterExpressionRuntime,
  CharacterExpressionSnapshot,
  CharacterExpressionState,
  CharacterExpressionTransition,
} from "./types";

interface Target {
  readonly eventType: CharacterExpressionEvent["type"];
  readonly emotion: CharacterEmotion;
  readonly state: CharacterExpressionState;
  readonly priority: number;
  readonly holdMs: number;
  readonly turnId?: string;
  readonly toolName?: string;
}

interface InternalState {
  state: CharacterExpressionState;
  emotion: CharacterEmotion;
  appliedEmotion: CharacterEmotion;
  priority: number;
  fallback: boolean;
  binding: CharacterExpressionBinding | null;
  since: number;
  holdUntil: number;
}

const IDLE_TARGET: Target = {
  eventType: "idle",
  emotion: "neutral",
  state: "idle",
  priority: 0,
  holdMs: 0,
};

function isEmotionState(state: CharacterExpressionState): boolean {
  return state !== "idle" && state !== "thinking" && state !== "replying";
}

/** 生命周期结束/显式 idle 是权威状态，不再被 200ms 切换防抖挡住。 */
function isTerminalEvent(eventType: CharacterExpressionEvent["type"]): boolean {
  return (
    eventType === "idle" ||
    eventType === "thinking.end" ||
    eventType === "reply.complete"
  );
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createCharacterExpressionEngine(
  options: CharacterExpressionEngineOptions = {},
): CharacterExpressionEngine {
  const runtime: CharacterExpressionRuntime =
    options.runtime ?? createNoopExpressionRuntime();
  const clock = options.clock ?? (() => Date.now());
  const sameStateDebounceMs = options.sameStateDebounceMs ?? 500;
  const switchDebounceMs = options.switchDebounceMs ?? 200;
  const emotionHoldMs = options.emotionHoldMs ?? 1600;
  const autoIdle = options.autoIdle ?? true;
  const rules = mergeEventRules(options.eventMap);
  const catalog = options.catalog ?? {};
  const maxLogs = Math.max(1, options.maxLogs ?? 100);
  const logs: CharacterExpressionLogEntry[] = [];

  let modelId = "";
  let map: CharacterExpressionMap = {};
  let current: InternalState = {
    state: "idle",
    emotion: "neutral",
    appliedEmotion: "neutral",
    priority: 0,
    fallback: false,
    binding: null,
    since: clock(),
    holdUntil: 0,
  };
  let pending: Target | null = null;
  let lastAppliedAt = Number.NEGATIVE_INFINITY;
  let lastError: string | null = null;

  const snapshot = (): CharacterExpressionSnapshot => ({
    modelId,
    state: current.state,
    emotion: current.emotion,
    appliedEmotion: current.appliedEmotion,
    priority: current.priority,
    fallback: current.fallback,
    binding: current.binding,
    since: current.since,
    holdUntil: current.holdUntil,
    lastError,
  });

  const pushLog = (entry: CharacterExpressionLogEntry): void => {
    logs.push(entry);
    if (logs.length > maxLogs) logs.shift();
    try {
      options.onLog?.(entry);
    } catch {
      /* 日志回调失败不影响引擎 */
    }
  };

  const runRuntime = (operation: () => Promise<void> | void): string | null => {
    try {
      const result = operation();
      if (result && typeof result.catch === "function") {
        result.catch((error: unknown) => {
          lastError = toErrorMessage(error);
        });
      }
      return null;
    } catch (error) {
      return toErrorMessage(error);
    }
  };

  const transition = (
    target: Target,
    result: CharacterExpressionTransition["result"],
    accepted: boolean,
    resolution: CharacterExpressionResolution | null,
    error?: string,
  ): CharacterExpressionTransition => {
    const entry: CharacterExpressionLogEntry = {
      at: clock(),
      eventType: target.eventType,
      result,
      fromState: current.state,
      toState: current.state,
      requestedEmotion: target.emotion,
      appliedEmotion: resolution?.appliedEmotion ?? current.appliedEmotion,
      fallback: resolution?.fallback ?? current.fallback,
      modelId,
      binding: resolution?.binding ?? current.binding,
      ...(error ? { error } : {}),
    };
    pushLog(entry);
    return {
      accepted,
      result,
      eventType: target.eventType,
      requestedEmotion: target.emotion,
      appliedEmotion: resolution?.appliedEmotion ?? current.appliedEmotion,
      state: current.state,
      priority: current.priority,
      fallback: resolution?.fallback ?? current.fallback,
      binding: resolution?.binding ?? current.binding,
      snapshot: snapshot(),
      ...(error ? { error } : {}),
    };
  };

  const resolveEvent = (event: CharacterExpressionEvent): Target => {
    if (event.type === "idle") return IDLE_TARGET;
    if (event.type === "emotion") {
      const holdMs =
        event.holdMs ?? (event.emotion === "neutral" ? 0 : emotionHoldMs);
      return {
        eventType: "emotion",
        emotion: event.emotion,
        state: stateForEmotion(event.emotion),
        priority: priorityForEmotion(event.emotion),
        holdMs,
        ...(event.turnId ? { turnId: event.turnId } : {}),
      };
    }
    const rule: CharacterExpressionRule =
      rules[event.type as CharacterExpressionEventRule] ?? {
        emotion: "neutral",
        state: "idle",
        priority: 0,
        holdMs: 0,
      };
    return {
      eventType: event.type,
      emotion: rule.emotion,
      state: rule.state,
      priority: rule.priority,
      holdMs: rule.holdMs,
      ...(event.turnId ? { turnId: event.turnId } : {}),
      ...(event.type.startsWith("tool.") && "toolName" in event
        ? { toolName: event.toolName }
        : {}),
    };
  };

  const applyTarget = (target: Target, now: number): CharacterExpressionTransition => {
    const resolution: CharacterExpressionResolution = modelId
      ? resolveExpression(map, target.emotion)
      : {
          requestedEmotion: target.emotion,
          appliedEmotion: "neutral",
          binding: null,
          fallback: true,
        };
    const holdMs = Math.max(0, resolution.binding?.holdMs ?? target.holdMs);
    let runtimeError: string | null = null;

    if (modelId) {
      runtimeError = resolution.binding
        ? runRuntime(() =>
            runtime.apply({
              modelId,
              requestedEmotion: target.emotion,
              appliedEmotion: resolution.appliedEmotion,
              binding: resolution.binding as CharacterExpressionBinding,
            }),
          )
        : runRuntime(() => runtime.reset({ modelId }));
    }
    if (runtimeError) lastError = runtimeError;

    const fromState = current.state;
    current = {
      state: target.state,
      emotion: target.emotion,
      appliedEmotion: resolution.appliedEmotion,
      priority: target.priority,
      fallback: resolution.fallback,
      binding: resolution.binding,
      since: now,
      holdUntil: now + holdMs,
    };
    lastAppliedAt = now;
    pending = null;

    const entry: CharacterExpressionLogEntry = {
      at: now,
      eventType: target.eventType,
      result: "applied",
      fromState,
      toState: target.state,
      requestedEmotion: target.emotion,
      appliedEmotion: resolution.appliedEmotion,
      fallback: resolution.fallback,
      modelId,
      binding: resolution.binding,
      ...(runtimeError ? { error: runtimeError } : {}),
    };
    pushLog(entry);
    return {
      accepted: true,
      result: "applied",
      eventType: target.eventType,
      requestedEmotion: target.emotion,
      appliedEmotion: resolution.appliedEmotion,
      state: current.state,
      priority: current.priority,
      fallback: resolution.fallback,
      binding: resolution.binding,
      snapshot: snapshot(),
      ...(runtimeError ? { error: runtimeError } : {}),
    };
  };

  const engine: CharacterExpressionEngine = {
    bindModel(nextModelId: string, nextMap?: CharacterExpressionMap): void {
      modelId = (nextModelId || "").trim();
      map = nextMap ?? catalog[modelId] ?? {};
      const now = clock();
      current = {
        state: "idle",
        emotion: "neutral",
        appliedEmotion: "neutral",
        priority: 0,
        fallback: false,
        binding: null,
        since: now,
        holdUntil: 0,
      };
      pending = null;
      lastAppliedAt = Number.NEGATIVE_INFINITY;
      lastError = null;
      if (!modelId) {
        const error = runRuntime(() => runtime.reset({ modelId }));
        if (error) lastError = error;
        return;
      }
      const error = runRuntime(() => runtime.bindModel({ modelId, map }));
      if (error) lastError = error;
    },

    handle(event: CharacterExpressionEvent): CharacterExpressionTransition {
      const now = clock();
      if (pending && now >= current.holdUntil) pending = null;
      const target = resolveEvent(event);

      const sameState =
        target.state === current.state && target.emotion === current.emotion;
      if (sameState && now - lastAppliedAt < sameStateDebounceMs) {
        return transition(target, "debounced", false, null);
      }

      if (now < current.holdUntil) {
        if (target.priority < current.priority) {
          pending = target;
          return transition(target, "lower-priority", false, null);
        }
        if (
          target.priority === current.priority &&
          target.state !== current.state
        ) {
          return transition(target, "equal-priority", false, null);
        }
      }

      if (
        !isTerminalEvent(event.type) &&
        target.state !== current.state &&
        target.priority <= current.priority &&
        now - lastAppliedAt < switchDebounceMs
      ) {
        return transition(target, "debounced", false, null);
      }

      return applyTarget(target, now);
    },

    tick(now?: number): CharacterExpressionTransition | null {
      const at = now ?? clock();
      if (pending && at >= current.holdUntil) {
        const next = pending;
        pending = null;
        return applyTarget(next, at);
      }
      if (
        autoIdle &&
        isEmotionState(current.state) &&
        current.holdUntil > 0 &&
        at >= current.holdUntil
      ) {
        return applyTarget(IDLE_TARGET, at);
      }
      return null;
    },

    getSnapshot: snapshot,

    getLogs(): readonly CharacterExpressionLogEntry[] {
      return logs.slice();
    },

    reset(): void {
      const now = clock();
      current = {
        state: "idle",
        emotion: "neutral",
        appliedEmotion: "neutral",
        priority: 0,
        fallback: false,
        binding: null,
        since: now,
        holdUntil: 0,
      };
      pending = null;
      lastAppliedAt = Number.NEGATIVE_INFINITY;
      lastError = null;
      const error = runRuntime(() => runtime.reset({ modelId }));
      if (error) lastError = error;
    },
  };

  return engine;
}
