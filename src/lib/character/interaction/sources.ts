/**
 * Character Interaction State Layer · Agent 事件源适配
 * ------------------------------------------------------------------
 * 只做「宿主回调 → CharacterEvent」的结构化翻译，不读文本、不判断语义。
 *
 * 事实来源（lumia-chat 当前实现）：
 * - Chat 发送：AIChat 在调用 runner 前触发 USER_MESSAGE_RECEIVED（beginTurn）；
 * - piRunner.onAgentStart / onTurnStart / onAssistantMessageStart：pi 的
 *   `agent_start` / `turn_start` / assistant `message_start`，用于提前进入思考态；
 * - piRunner.onThinkingStart：pi 的 `thinking_start`（早于 thinking_delta）；
 * - piRunner.onStreamStart：pi 的 `text_start`（早于首个 text_delta）；
 * - piRunner.onThinking / onToken：思考/正文增量，作为 start 缺失时的回退；
 * - piRunner.onToolStart/onToolEnd：pi 的 `tool_execution_start/end`（含 toolCallId）；
 * - runAgentTurn 返回/抛错/abort：completeStream / fail / cancel。
 *
 * 工具名以插件注册表为准：
 * - 联网插件 `webPlugin.ts`：web_search / fetch_page / open_webpage / generate_article；
 * - 知识库插件 `kbPlugin.ts`：kb_search / kb_read 属于检索，kb_save / kb_delete 属于写操作；
 * - 其他插件工具（todo_* / study_* / anki_* / artifacts / MCP / live2d 等）走 tool_executing。
 *
 * Notion `notion_query` 归 tool_executing，而不是 knowledge_retrieval：
 * 它是外部数据库连接（查库结果取决于 Notion 配置、权限与网络），不是本地知识库检索。
 * 归入检索会把「Notion 未配置/无权限」误显示成「正在检索知识库」，也会和
 * `kb_search` / `kb_read` 的本地检索语义混淆。
 *
 * piRunner.ts 的 `WEB_TOOL_NAMES` 与这里的 `CHARACTER_WEB_TOOL_NAMES` 必须保持同一组
 * 真实注册名；两侧都由 `agentPlugins.test.ts` 的注册表对齐用例兜底。
 */

import type {
  CharacterInteractionMachine,
  CharacterInteractionSnapshot,
  CharacterEvent,
} from "./types";

export interface CharacterToolStartInfo {
  readonly toolCallId: string;
  readonly toolName: string;
}

export interface CharacterToolEndInfo extends CharacterToolStartInfo {
  readonly isError: boolean;
}

/** 联网插件里需要联网读取的工具（不含产物落盘类 write_artifact） */
export const CHARACTER_WEB_TOOL_NAMES = [
  "web_search",
  "fetch_page",
  "open_webpage",
  "generate_article",
] as const;

/** 知识库插件的读类工具；kb_save / kb_delete 不算检索 */
export const CHARACTER_KNOWLEDGE_TOOL_NAMES = ["kb_search", "kb_read"] as const;

const WEB_TOOLS = new Set<string>(CHARACTER_WEB_TOOL_NAMES);
const KNOWLEDGE_TOOLS = new Set<string>(CHARACTER_KNOWLEDGE_TOOL_NAMES);

export function classifyCharacterTool(
  toolName: string,
): "web_search" | "knowledge_retrieval" | "tool" {
  const name = (toolName || "").trim();
  if (WEB_TOOLS.has(name)) return "web_search";
  if (KNOWLEDGE_TOOLS.has(name)) return "knowledge_retrieval";
  return "tool";
}

/** Agent tool start → CharacterEvent（web/kb 读类工具进入独立状态） */
export function characterToolStartEvent(
  toolName: string,
  taskId: string,
): CharacterEvent {
  const kind = classifyCharacterTool(toolName);
  if (kind === "web_search") {
    return { type: "WEB_SEARCH_STARTED", taskId, toolName };
  }
  if (kind === "knowledge_retrieval") {
    return { type: "KNOWLEDGE_RETRIEVAL_STARTED", taskId, toolName };
  }
  return { type: "TOOL_EXECUTION_STARTED", taskId, toolName };
}

/** Agent tool end → CharacterEvent（isError 透传为 ok=false） */
export function characterToolEndEvent(
  toolName: string,
  taskId: string,
  isError: boolean,
): CharacterEvent {
  const kind = classifyCharacterTool(toolName);
  if (kind === "web_search") {
    return { type: "WEB_SEARCH_COMPLETED", taskId, toolName, ok: !isError };
  }
  if (kind === "knowledge_retrieval") {
    return {
      type: "KNOWLEDGE_RETRIEVAL_COMPLETED",
      taskId,
      toolName,
      ok: !isError,
    };
  }
  return { type: "TOOL_EXECUTION_COMPLETED", taskId, toolName, ok: !isError };
}

export interface CharacterAgentInteractionSourceOptions {
  readonly machine: CharacterInteractionMachine;
}

export interface CharacterBeginTurnInput {
  readonly turnId?: string;
  readonly text?: string;
}

export interface CharacterTaskFailureInput {
  readonly reason?: "error" | "cancelled" | "timeout";
  readonly taskId?: string;
  readonly toolName?: string;
  readonly message?: string;
}

export interface CharacterAgentInteractionSource {
  /** AIChat 用户发送消息时调用；同时清理上一轮遗留任务 */
  beginTurn(input?: CharacterBeginTurnInput): void;
  /** pi agent_start：一次运行开始，提前进入思考态 */
  onAgentStart(): void;
  /** pi turn_start：新一轮模型调用开始，重置单条消息的 start 去重 */
  onTurnStart(): void;
  /** pi assistant message_start：assistant 消息开始，早于任何 delta */
  onAssistantMessageStart(): void;
  /** pi thinking_start：思考块开始（早于 thinking_delta） */
  onThinkingStart(): void;
  /** pi text_start：正文块开始（早于 text_delta） */
  onStreamStart(): void;
  /** 绑定到 piRunner.onThinking（重复调用只发一次 THINKING_STARTED） */
  onThinking(): void;
  /** 绑定到 piRunner.onToken（重复调用只发一次 STREAM_STARTED） */
  onToken(): void;
  /** 绑定到 piRunner.onToolStart */
  onToolStart(info: CharacterToolStartInfo): void;
  /** 绑定到 piRunner.onToolEnd */
  onToolEnd(info: CharacterToolEndInfo): void;
  /** runAgentTurn 正常结束（或流式中断后清理） */
  completeStream(status?: "completed" | "cancelled" | "failed", message?: string): void;
  /** 运行失败/超时（不注册定时器，由调用方决定何时发） */
  fail(input?: CharacterTaskFailureInput): void;
  /** 用户取消（等价 TASK_FAILED reason=cancelled） */
  cancel(message?: string): void;
  getSnapshot(): CharacterInteractionSnapshot;
}

/**
 * 组合适配器：宿主只需把 piRunner 回调转接进来，UI 层订阅 machine 即可。
 * 不持有 React state、不启动定时器、不修改 runner。
 */
export function createCharacterAgentInteractionSource(
  options: CharacterAgentInteractionSourceOptions,
): CharacterAgentInteractionSource {
  const { machine } = options;
  let thinkingEmitted = false;
  let streamStarted = false;

  const resetTurnFlags = (): void => {
    thinkingEmitted = false;
    streamStarted = false;
  };

  const emitThinking = (): void => {
    if (thinkingEmitted || streamStarted) return;
    thinkingEmitted = true;
    machine.dispatch({ type: "THINKING_STARTED" });
  };

  const emitStream = (): void => {
    if (streamStarted) return;
    streamStarted = true;
    machine.dispatch({ type: "STREAM_STARTED" });
  };

  /** 新的 agent/turn/message 边界：允许下一条消息重新进入 thinking。 */
  const beginThinkingPhase = (): void => {
    if (machine.getState() === "thinking") return;
    thinkingEmitted = false;
    streamStarted = false;
    emitThinking();
  };

  const taskIdOf = (info: CharacterToolStartInfo): string => {
    return (info.toolCallId || "").trim() || info.toolName || "tool";
  };

  return {
    beginTurn(input?: CharacterBeginTurnInput): void {
      resetTurnFlags();
      machine.dispatch({
        type: "USER_MESSAGE_RECEIVED",
        ...(input?.turnId ? { turnId: input.turnId } : {}),
        ...(input?.text ? { text: input.text } : {}),
      });
    },

    onAgentStart(): void {
      beginThinkingPhase();
    },

    onTurnStart(): void {
      beginThinkingPhase();
    },

    onAssistantMessageStart(): void {
      beginThinkingPhase();
    },

    onThinkingStart(): void {
      emitThinking();
    },

    onStreamStart(): void {
      emitStream();
    },

    onThinking(): void {
      emitThinking();
    },

    onToken(): void {
      emitStream();
    },

    onToolStart(info: CharacterToolStartInfo): void {
      // 工具开始意味着当前 assistant 消息的可见流已经结束；允许下一次 turn 重新 start。
      thinkingEmitted = false;
      streamStarted = false;
      machine.dispatch(characterToolStartEvent(info.toolName, taskIdOf(info)));
    },

    onToolEnd(info: CharacterToolEndInfo): void {
      machine.dispatch(
        characterToolEndEvent(info.toolName, taskIdOf(info), info.isError),
      );
    },

    completeStream(
      status: "completed" | "cancelled" | "failed" = "completed",
      message?: string,
    ): void {
      resetTurnFlags();
      machine.dispatch({
        type: "STREAM_COMPLETED",
        status,
        ...(message ? { message } : {}),
      });
    },

    fail(input?: CharacterTaskFailureInput): void {
      resetTurnFlags();
      machine.dispatch({
        type: "TASK_FAILED",
        reason: input?.reason ?? "error",
        ...(input?.taskId ? { taskId: input.taskId } : {}),
        ...(input?.toolName ? { toolName: input.toolName } : {}),
        ...(input?.message ? { message: input.message } : {}),
      });
    },

    cancel(message?: string): void {
      resetTurnFlags();
      machine.dispatch({
        type: "TASK_FAILED",
        reason: "cancelled",
        ...(message ? { message } : {}),
      });
    },

    getSnapshot() {
      return machine.getSnapshot();
    },
  };
}
