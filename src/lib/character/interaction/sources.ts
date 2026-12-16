/**
 * Character Interaction State Layer · Agent 事件源适配
 * ------------------------------------------------------------------
 * 只做「宿主回调 → CharacterEvent」的结构化翻译，不读文本、不判断语义。
 *
 * 事实来源（lumia-chat 当前实现）：
 * - Chat 发送：AIChat 在调用 runner 前触发 USER_MESSAGE_RECEIVED（beginTurn）；
 * - piRunner.onThinking：pi 的 `message_update` + `thinking_delta`，首次回调即开始思考；
 * - piRunner.onToken：pi 的 `message_update` + `text_delta` / `message_end`，首次回调即流式开始；
 * - piRunner.onToolStart/onToolEnd：pi 的 `tool_execution_start/end`（含 toolCallId）；
 * - runAgentTurn 返回/抛错/abort：completeStream / fail / cancel。
 *
 * 工具名以插件注册表为准：
 * - 联网插件 `webPlugin.ts`：web_search / fetch_page / open_webpage / generate_article；
 * - 知识库插件 `kbPlugin.ts`：kb_search / kb_read 属于检索，kb_save / kb_delete 属于写操作；
 * - 其他插件工具（todo_* / study_* / anki_* / artifacts / MCP / live2d 等）走 tool_executing。
 *
 * 注意：piRunner.ts 的 `WEB_TOOL_NAMES` 仍写着 `read_page`（实际注册名是 fetch_page /
 * open_webpage），本模块不修改 runner，只按真实注册名归类；该差异已记入 PR 审计。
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

    onThinking(): void {
      if (thinkingEmitted || streamStarted) return;
      thinkingEmitted = true;
      machine.dispatch({ type: "THINKING_STARTED" });
    },

    onToken(): void {
      if (streamStarted) return;
      streamStarted = true;
      machine.dispatch({ type: "STREAM_STARTED" });
    },

    onToolStart(info: CharacterToolStartInfo): void {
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
