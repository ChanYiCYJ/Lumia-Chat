/**
 * Character Expression Engine · 类型（Phase 5）
 * ------------------------------------------------------------------
 * 情绪只来自结构化事件（Agent 回复/工具生命周期/显式 emotion），
 * 不从回复文本关键词推断。表现层通过可注入 runtime 适配器落地。
 */

export type CharacterEmotion =
  | "neutral"
  | "happy"
  | "sad"
  | "angry"
  | "surprised"
  | "shy"
  | "thinking";

export const CHARACTER_EMOTIONS: readonly CharacterEmotion[] = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "surprised",
  "shy",
  "thinking",
];

/** 对外可观察状态：自然待机 / 思考 / 回复 / 开心 / 疑惑 / 难过 / 生气 / 害羞 */
export type CharacterExpressionState =
  | "idle"
  | "thinking"
  | "replying"
  | "happy"
  | "confused"
  | "sad"
  | "angry"
  | "shy";

export interface CharacterExpressionBinding {
  readonly expression?: string;
  readonly motion?: string;
  /** pixi-live2d-display 的 motion group，默认 "0" */
  readonly motionGroup?: string;
  readonly motionPriority?: number;
  /** 可选覆盖该映射的状态保持时间 */
  readonly holdMs?: number;
}

export type CharacterExpressionMap = Partial<
  Record<CharacterEmotion, CharacterExpressionBinding>
>;

/** 每模型一份映射：modelId → emotion → expression/motion */
export type CharacterExpressionCatalog = Readonly<
  Record<string, CharacterExpressionMap>
>;

export type CharacterExpressionEventType =
  | "thinking.start"
  | "thinking.end"
  | "reply.start"
  | "reply.complete"
  | "reply.error"
  | "tool.start"
  | "tool.success"
  | "tool.error"
  | "emotion"
  | "idle";

export interface CharacterExpressionEventBase {
  readonly turnId?: string;
}

export type CharacterExpressionEvent =
  | (CharacterExpressionEventBase & { readonly type: "thinking.start" })
  | (CharacterExpressionEventBase & { readonly type: "thinking.end" })
  | (CharacterExpressionEventBase & { readonly type: "reply.start" })
  | (CharacterExpressionEventBase & { readonly type: "reply.complete" })
  | (CharacterExpressionEventBase & { readonly type: "reply.error"; readonly message?: string })
  | (CharacterExpressionEventBase & {
      readonly type: "tool.start" | "tool.success" | "tool.error";
      readonly toolName: string;
      readonly message?: string;
    })
  | (CharacterExpressionEventBase & {
      readonly type: "emotion";
      readonly emotion: CharacterEmotion;
      readonly source: "agent" | "user";
      readonly reason?: string;
      readonly holdMs?: number;
    })
  | { readonly type: "idle" };

export interface CharacterExpressionRule {
  readonly emotion: CharacterEmotion;
  readonly state: CharacterExpressionState;
  readonly priority: number;
  readonly holdMs: number;
}

export type CharacterExpressionEventRule = Exclude<
  CharacterExpressionEventType,
  "emotion" | "idle"
>;

export interface CharacterExpressionTransition {
  readonly accepted: boolean;
  readonly result:
    | "applied"
    | "debounced"
    | "lower-priority"
    | "equal-priority"
    | "noop";
  readonly eventType: CharacterExpressionEventType;
  readonly requestedEmotion: CharacterEmotion | null;
  readonly appliedEmotion: CharacterEmotion | null;
  readonly state: CharacterExpressionState;
  readonly priority: number;
  readonly fallback: boolean;
  readonly binding: CharacterExpressionBinding | null;
  readonly snapshot: CharacterExpressionSnapshot;
  readonly error?: string;
}

export interface CharacterExpressionSnapshot {
  readonly modelId: string;
  readonly state: CharacterExpressionState;
  readonly emotion: CharacterEmotion;
  /** 映射缺失时实际播放的情绪（neutral） */
  readonly appliedEmotion: CharacterEmotion;
  readonly priority: number;
  readonly fallback: boolean;
  readonly binding: CharacterExpressionBinding | null;
  readonly since: number;
  readonly holdUntil: number;
  readonly lastError: string | null;
}

export interface CharacterExpressionLogEntry {
  readonly at: number;
  readonly eventType: CharacterExpressionEventType;
  readonly result: CharacterExpressionTransition["result"];
  readonly fromState: CharacterExpressionState;
  readonly toState: CharacterExpressionState;
  readonly requestedEmotion: CharacterEmotion | null;
  readonly appliedEmotion: CharacterEmotion | null;
  readonly fallback: boolean;
  readonly modelId: string;
  readonly binding: CharacterExpressionBinding | null;
  readonly error?: string;
}

/** 表现层适配器：可注入 Live2D Runtime，也可注入测试 fake / no-op。 */
export interface CharacterExpressionRuntime {
  bindModel(input: {
    readonly modelId: string;
    readonly map: CharacterExpressionMap;
  }): Promise<void> | void;
  apply(input: {
    readonly modelId: string;
    readonly requestedEmotion: CharacterEmotion;
    readonly appliedEmotion: CharacterEmotion;
    readonly binding: CharacterExpressionBinding;
  }): Promise<void> | void;
  reset(input?: { readonly modelId?: string }): Promise<void> | void;
}

export interface CharacterExpressionEngineOptions {
  readonly runtime?: CharacterExpressionRuntime;
  readonly catalog?: CharacterExpressionCatalog;
  readonly clock?: () => number;
  readonly sameStateDebounceMs?: number;
  readonly switchDebounceMs?: number;
  readonly emotionHoldMs?: number;
  readonly autoIdle?: boolean;
  readonly eventMap?: Partial<Record<CharacterExpressionEventRule, CharacterExpressionRule>>;
  readonly onLog?: (entry: CharacterExpressionLogEntry) => void;
  readonly maxLogs?: number;
}

export interface CharacterExpressionEngine {
  bindModel(modelId: string, map?: CharacterExpressionMap): void;
  handle(event: CharacterExpressionEvent): CharacterExpressionTransition;
  tick(now?: number): CharacterExpressionTransition | null;
  getSnapshot(): CharacterExpressionSnapshot;
  getLogs(): readonly CharacterExpressionLogEntry[];
  reset(): void;
}
