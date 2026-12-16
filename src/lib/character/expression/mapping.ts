/**
 * Character Expression Engine · 映射与事件规则
 * ------------------------------------------------------------------
 * 映射缺失时按 neutral → 空实现 两级降级；事件到状态的规则集中在这里，
 * 便于测试和后续按模型覆盖。
 */

import type {
  CharacterEmotion,
  CharacterExpressionBinding,
  CharacterExpressionEventRule,
  CharacterExpressionMap,
  CharacterExpressionRule,
  CharacterExpressionState,
} from "./types";

export interface CharacterExpressionResolution {
  readonly requestedEmotion: CharacterEmotion;
  readonly appliedEmotion: CharacterEmotion;
  readonly binding: CharacterExpressionBinding | null;
  readonly fallback: boolean;
}

const EMOTION_STATE: Record<CharacterEmotion, CharacterExpressionState> = {
  neutral: "idle",
  happy: "happy",
  sad: "sad",
  angry: "angry",
  surprised: "confused",
  shy: "shy",
  thinking: "thinking",
};

export const EMOTION_PRIORITY: Record<CharacterEmotion, number> = {
  neutral: 0,
  thinking: 15,
  shy: 20,
  surprised: 25,
  happy: 30,
  sad: 30,
  angry: 40,
};

export const DEFAULT_EVENT_RULES: Record<
  CharacterExpressionEventRule,
  CharacterExpressionRule
> = {
  "thinking.start": {
    emotion: "thinking",
    state: "thinking",
    priority: 10,
    holdMs: 0,
  },
  "thinking.end": {
    emotion: "neutral",
    state: "idle",
    priority: 0,
    holdMs: 0,
  },
  "reply.start": {
    emotion: "neutral",
    state: "replying",
    priority: 20,
    holdMs: 0,
  },
  "reply.complete": {
    emotion: "neutral",
    state: "idle",
    priority: 0,
    holdMs: 0,
  },
  "reply.error": {
    emotion: "sad",
    state: "sad",
    priority: 30,
    holdMs: 1800,
  },
  "tool.start": {
    emotion: "thinking",
    state: "thinking",
    priority: 15,
    holdMs: 0,
  },
  "tool.success": {
    emotion: "happy",
    state: "happy",
    priority: 30,
    holdMs: 1200,
  },
  "tool.error": {
    emotion: "sad",
    state: "sad",
    priority: 30,
    holdMs: 1800,
  },
};

export function stateForEmotion(emotion: CharacterEmotion): CharacterExpressionState {
  return EMOTION_STATE[emotion];
}

export function priorityForEmotion(emotion: CharacterEmotion): number {
  return EMOTION_PRIORITY[emotion];
}

export function mergeEventRules(
  overrides?: Partial<Record<CharacterExpressionEventRule, CharacterExpressionRule>>,
): Record<CharacterExpressionEventRule, CharacterExpressionRule> {
  return { ...DEFAULT_EVENT_RULES, ...overrides };
}

function usable(binding: CharacterExpressionBinding | undefined): boolean {
  return Boolean(binding?.expression?.trim() || binding?.motion?.trim());
}

/**
 * emotion → 模型绑定：
 * 1. 直接命中；
 * 2. 缺失 → neutral 映射；
 * 3. neutral 也缺失 → null（调用方走 runtime.reset 空实现）。
 */
export function resolveExpression(
  map: CharacterExpressionMap | null | undefined,
  requestedEmotion: CharacterEmotion,
): CharacterExpressionResolution {
  const direct = map?.[requestedEmotion];
  if (usable(direct)) {
    return {
      requestedEmotion,
      appliedEmotion: requestedEmotion,
      binding: direct ?? null,
      fallback: false,
    };
  }
  const neutral = map?.neutral;
  if (usable(neutral)) {
    return {
      requestedEmotion,
      appliedEmotion: "neutral",
      binding: neutral ?? null,
      fallback: true,
    };
  }
  return {
    requestedEmotion,
    appliedEmotion: "neutral",
    binding: null,
    fallback: true,
  };
}
