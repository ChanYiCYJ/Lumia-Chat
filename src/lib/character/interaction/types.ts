/**
 * Character Interaction State Layer · 类型
 * ------------------------------------------------------------------
 * 纯逻辑层：只消费结构化事件，不读文本关键词、不注册定时器、不依赖 React / Live2D。
 *
 * 状态来自三类可审计信号：
 * - Chat：用户发送消息、首个正文 token（流式开始）、流式结束/取消/失败；
 * - Agent：pi 的 thinking_delta、tool_execution_start/end；
 * - 工具名：联网插件与知识库插件的读类工具归入 searching / retrieving。
 *
 * 时间与顺序：事件可带单调 `seq` 或 `at`；乱序事件只记录不回退状态。
 * 展示层通过 `subscribe` 读取快照，通过 expression bridge 转成 Phase 5 事件。
 */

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

/** 工具归类的三个桶：联网搜索 / 知识检索 / 其他工具 */
export type CharacterInteractionToolKind =
  | "web_search"
  | "knowledge_retrieval"
  | "tool";

export type CharacterEventType =
  | "USER_MESSAGE_RECEIVED"
  | "THINKING_STARTED"
  | "WEB_SEARCH_STARTED"
  | "WEB_SEARCH_COMPLETED"
  | "KNOWLEDGE_RETRIEVAL_STARTED"
  | "KNOWLEDGE_RETRIEVAL_COMPLETED"
  | "TOOL_EXECUTION_STARTED"
  | "TOOL_EXECUTION_COMPLETED"
  | "STREAM_STARTED"
  | "STREAM_COMPLETED"
  | "TASK_FAILED";

/** 所有事件共享的顺序/轮次元信息（可省略，省略时由状态机单调递增） */
export interface CharacterEventMeta {
  /** 调用方维护的严格单调序号；重复或更小视为乱序 */
  readonly seq?: number;
  /** 单调时间（ms）；没有 seq 时用于丢弃更早事件 */
  readonly at?: number;
  /** 轮次标识（仅用于快照/日志关联，不参与业务判断） */
  readonly turnId?: string;
}

export type CharacterEvent =
  | (CharacterEventMeta & {
      readonly type: "USER_MESSAGE_RECEIVED";
      readonly text?: string;
    })
  | (CharacterEventMeta & { readonly type: "THINKING_STARTED" })
  | (CharacterEventMeta & {
      readonly type: "WEB_SEARCH_STARTED";
      readonly taskId: string;
      readonly toolName?: string;
      readonly query?: string;
    })
  | (CharacterEventMeta & {
      readonly type: "WEB_SEARCH_COMPLETED";
      readonly taskId: string;
      readonly toolName?: string;
      readonly ok?: boolean;
    })
  | (CharacterEventMeta & {
      readonly type: "KNOWLEDGE_RETRIEVAL_STARTED";
      readonly taskId: string;
      readonly toolName?: string;
      readonly query?: string;
    })
  | (CharacterEventMeta & {
      readonly type: "KNOWLEDGE_RETRIEVAL_COMPLETED";
      readonly taskId: string;
      readonly toolName?: string;
      readonly ok?: boolean;
    })
  | (CharacterEventMeta & {
      readonly type: "TOOL_EXECUTION_STARTED";
      readonly taskId: string;
      readonly toolName: string;
    })
  | (CharacterEventMeta & {
      readonly type: "TOOL_EXECUTION_COMPLETED";
      readonly taskId: string;
      readonly toolName: string;
      readonly ok?: boolean;
    })
  | (CharacterEventMeta & { readonly type: "STREAM_STARTED" })
  | (CharacterEventMeta & {
      readonly type: "STREAM_COMPLETED";
      readonly status?: "completed" | "cancelled" | "failed";
      readonly message?: string;
    })
  | (CharacterEventMeta & {
      readonly type: "TASK_FAILED";
      readonly reason?: "error" | "cancelled" | "timeout";
      /** 指定单个工具失败；省略表示整轮失败并清理全部活动任务 */
      readonly taskId?: string;
      readonly toolName?: string;
      readonly message?: string;
    });

export interface CharacterActiveTask {
  readonly taskId: string;
  readonly kind: CharacterInteractionToolKind;
  readonly toolName: string;
  readonly startedAt: number;
  readonly seq: number;
}

export interface CharacterInteractionCounts {
  readonly total: number;
  readonly webSearch: number;
  readonly knowledgeRetrieval: number;
  readonly tool: number;
}

export interface CharacterInteractionSnapshot {
  readonly state: CharacterInteractionState;
  /** 最近一次被接受事件之前的状态（用于去重/日志） */
  readonly previousState: CharacterInteractionState;
  readonly since: number;
  readonly updatedAt: number;
  /** 最近一次被接受事件的序号 */
  readonly seq: number;
  readonly turnId: string;
  readonly active: CharacterInteractionCounts;
  readonly tasks: readonly CharacterActiveTask[];
  readonly listening: boolean;
  readonly thinking: boolean;
  readonly streaming: boolean;
  readonly lastError: string | null;
  readonly lastEvent: CharacterEventType | null;
  readonly lastToolName: string | null;
}

export type CharacterInteractionResult =
  | "applied"
  | "stale"
  | "duplicate"
  | "unknown-task"
  | "ignored";

export interface CharacterInteractionTransition {
  readonly accepted: boolean;
  readonly result: CharacterInteractionResult;
  readonly eventType: CharacterEventType;
  readonly from: CharacterInteractionState;
  readonly to: CharacterInteractionState;
  /** 本次事件声明的序号；乱序事件保留其旧序号便于排查 */
  readonly seq: number;
  readonly snapshot: CharacterInteractionSnapshot;
  readonly message?: string;
}

export interface CharacterInteractionLogEntry {
  readonly at: number;
  readonly seq: number;
  readonly eventType: CharacterEventType;
  readonly result: CharacterInteractionResult;
  readonly from: CharacterInteractionState;
  readonly to: CharacterInteractionState;
  readonly taskId?: string;
  readonly toolName?: string;
  readonly message?: string;
}

export type CharacterInteractionListener = (
  snapshot: CharacterInteractionSnapshot,
  transition: CharacterInteractionTransition,
) => void;

export interface CharacterInteractionOptions {
  /** 可注入时钟：测试与宿主可替换；默认 Date.now */
  readonly clock?: () => number;
  /** 内存日志环形缓冲长度，默认 100 */
  readonly maxLogs?: number;
  readonly initialTurnId?: string;
  /** 每次被接受的事件都会回调；监听器异常被隔离 */
  readonly onTransition?: CharacterInteractionListener;
}

export interface CharacterInteractionMachine {
  /** 当前状态（等价 snapshot.state） */
  getState(): CharacterInteractionState;
  getSnapshot(): CharacterInteractionSnapshot;
  getLogs(): readonly CharacterInteractionLogEntry[];
  /** 订阅被接受的状态转移；返回取消订阅函数 */
  subscribe(listener: CharacterInteractionListener): () => void;
  /** 事件入口：永不抛错，乱序/重复/未知任务通过 transition.result 表达 */
  dispatch(event: CharacterEvent): CharacterInteractionTransition;
}
