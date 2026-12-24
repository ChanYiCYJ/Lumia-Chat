/**
 * Generative UI 消息协议
 * ------------------------------------------------------------------
 * 助手回复 = Markdown 正文 + 若干 ```openui 代码块（OpenUI Lang）。
 * 解析与渲染严格分离：
 * - 这里只做「切分 / 降级 / 上下文压缩 / 交互状态持久化」，不依赖 React；
 * - 真正的执行由 Renderer 按白名单组件完成，模型无法注入任意 JS；
 * - 流式过程中未闭合的代码块也会被识别为「进行中」，交给 Renderer 增量渲染。
 */

export type GenUISegment =
  | { kind: "text"; text: string }
  | { kind: "genui"; code: string; streaming: boolean };

export interface SplitGenUIResult {
  segments: GenUISegment[];
  hasGenUI: boolean;
  /** 末尾存在未闭合的 openui 代码块（仍在一段流式输出中） */
  incomplete: boolean;
}

/** ```openui / ```openui-lang / ```oui 都视为生成式 UI 代码块 */
const OPEN_FENCE = /```[ \t]*(?:openui(?:-lang)?|oui)[ \t]*\r?\n/gi;

/**
 * 把消息切成「文本段 / 生成式 UI 段」。
 * 未闭合代码块（流式中）会原样保留并标记 streaming，便于边生成边渲染。
 */
export function splitGenUIMessage(raw: string): SplitGenUIResult {
  const content = raw || "";
  // 快路径：绝大多数消息没有代码块，避免每个流式 token 都跑一次正则扫描
  if (!content.includes("```")) {
    return {
      segments: content.trim() ? [{ kind: "text", text: content }] : [],
      hasGenUI: false,
      incomplete: false,
    };
  }
  const segments: GenUISegment[] = [];
  let cursor = 0;
  let incomplete = false;
  OPEN_FENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPEN_FENCE.exec(content))) {
    const text = content.slice(cursor, match.index);
    if (text.trim()) segments.push({ kind: "text", text });
    const codeStart = match.index + match[0].length;
    const closeAt = content.indexOf("```", codeStart);
    if (closeAt < 0) {
      segments.push({
        kind: "genui",
        code: content.slice(codeStart),
        streaming: true,
      });
      incomplete = true;
      cursor = content.length;
      break;
    }
    segments.push({
      kind: "genui",
      code: content.slice(codeStart, closeAt),
      streaming: false,
    });
    cursor = closeAt + 3;
    OPEN_FENCE.lastIndex = cursor;
  }
  const tail = content.slice(cursor);
  if (tail.trim()) segments.push({ kind: "text", text: tail });
  return {
    segments,
    hasGenUI: segments.some((segment) => segment.kind === "genui"),
    incomplete,
  };
}

/** 仅保留文本部分（复制 / TTS / 摘要等场景不朗读代码） */
export function stripGenUIBlocks(raw: string): string {
  return splitGenUIMessage(raw)
    .segments.filter((segment) => segment.kind === "text")
    .map((segment) => (segment.kind === "text" ? segment.text : ""))
    .join("\n")
    .trim();
}

/**
 * 回传给模型的历史压缩：OpenUI 代码对下一轮推理没有价值，
 * 只保留「这里曾渲染过交互界面」的事实，避免几 KB 代码反复消耗 token。
 */
export function compactGenUIForContext(raw: string): string {
  if (!raw || !/```[ \t]*(?:openui(?:-lang)?|oui)/i.test(raw)) return raw;
  return stripGenUIBlocks(raw).replace(/\n{3,}/g, "\n\n") + "\n\n【此处曾渲染交互式界面】";
}

/** 只允许 http(s) 链接，阻断 javascript:/data: 等危险协议 */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

const STATE_PREFIX = "kimo_genui_state_";
const STATE_MAX_BYTES = 120_000;

function stateKey(conversationId: number | string, messageKey: string): string {
  return `${STATE_PREFIX}${conversationId}_${messageKey}`;
}

/** 交互组件状态（表单 / 滑块等）持久化：刷新后按同一条消息恢复 */
export function loadGenUIState(
  conversationId: number | string,
  messageKey: string,
): Record<string, unknown> | undefined {
  try {
    const raw = localStorage.getItem(stateKey(conversationId, messageKey));
    if (!raw || raw.length > STATE_MAX_BYTES) return undefined;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function saveGenUIState(
  conversationId: number | string,
  messageKey: string,
  state: Record<string, unknown>,
): void {
  try {
    const raw = JSON.stringify(state);
    if (raw.length > STATE_MAX_BYTES) return;
    localStorage.setItem(stateKey(conversationId, messageKey), raw);
  } catch {}
}

export function clearGenUIState(
  conversationId: number | string,
  messageKey: string,
): void {
  try {
    localStorage.removeItem(stateKey(conversationId, messageKey));
  } catch {}
}
