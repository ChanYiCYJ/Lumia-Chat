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

/** ```openui / ```openui-lang / ```oui 都视为生成式 UI 代码块（允许语言名后直接跟代码） */
const OPEN_FENCE = /```[ \t]*(?:openui(?:-lang)?|oui)\b[ \t]*\r?\n?/gi;

/**
 * 裸露的 OpenUI 语句：模型偶尔漏写代码围栏（如 `openui root = Col([...])`），
 * 仍按 UI 程序解析渲染，绝不当普通文字上屏。
 * 只认「行首标识符 = 大写组件名(」形态，避免误伤正常正文。
 */
const BARE_DSL_START =
  /^[ \t]*(?:openui[ \t]+)?[A-Za-z_][\w.]*[ \t]*=[ \t]*[A-Z][\w.]*[ \t]*\(/;

const BARE_DSL_TEST =
  /(^|\n)[ \t]*(?:openui[ \t]+)?[A-Za-z_][\w.]*[ \t]*=[ \t]*[A-Z][\w.]*[ \t]*\(/;

/** 去掉行首可选的 `openui ` 前缀（前面常被模型当作语言标签写进正文） */
function stripDslPrefix(code: string): string {
  return code.replace(/^([ \t]*)openui[ \t]+/i, "$1");
}

/**
 * 切出「裸露 DSL 段」：从 `root = Col([` 开始按括号平衡收集，
 * 平衡未闭合（流式中）标 streaming，交给渲染器增量解析。
 */
function splitBareDSL(text: string): {
  segments: GenUISegment[];
  incomplete: boolean;
} {
  const lines = text.split("\n");
  const segments: GenUISegment[] = [];
  let buffer: string[] = [];
  let inCode = false;
  let depth = 0;
  /** 普通代码围栏（```js 等）：里面的内容不按 DSL 处理，避免误伤正文代码 */
  let inFence = false;

  const flushText = () => {
    const value = buffer.join("\n");
    if (value.trim()) segments.push({ kind: "text", text: value });
    buffer = [];
  };

  for (const line of lines) {
    if (!inCode && /^[ \t]*```/.test(line)) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }
    if (inFence) {
      buffer.push(line);
      continue;
    }
    if (!inCode) {
      if (!BARE_DSL_START.test(line)) {
        buffer.push(line);
        continue;
      }
      flushText();
      inCode = true;
      depth = 0;
    }
    buffer.push(line);
    for (const ch of line) {
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
    }
    if (depth <= 0) {
      segments.push({
        kind: "genui",
        code: stripDslPrefix(buffer.join("\n")),
        streaming: false,
      });
      buffer = [];
      inCode = false;
    }
  }

  if (inCode) {
    segments.push({
      kind: "genui",
      code: stripDslPrefix(buffer.join("\n")),
      streaming: true,
    });
    return { segments, incomplete: true };
  }
  flushText();
  return { segments, incomplete: false };
}

/**
 * 把消息切成「文本段 / 生成式 UI 段」。
 * 未闭合代码块（流式中）会原样保留并标记 streaming，便于边生成边渲染；
 * 没有代码围栏、直接写 `root = Col(...)` 的输出同样识别为 UI 段。
 */
export function splitGenUIMessage(raw: string): SplitGenUIResult {
  const content = raw || "";
  // 快路径：既没有围栏也没有裸露 DSL 时才直接返回（避免每个流式 token 扫正则）
  if (!content.includes("```") && !BARE_DSL_TEST.test(content)) {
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
        code: stripDslPrefix(content.slice(codeStart)),
        streaming: true,
      });
      incomplete = true;
      cursor = content.length;
      break;
    }
    segments.push({
      kind: "genui",
      code: stripDslPrefix(content.slice(codeStart, closeAt)),
      streaming: false,
    });
    cursor = closeAt + 3;
    OPEN_FENCE.lastIndex = cursor;
  }
  const tail = content.slice(cursor);
  if (tail.trim()) segments.push({ kind: "text", text: tail });

  // 文本段里可能还有裸 DSL：再切一次，一起交给渲染器
  const expanded: GenUISegment[] = [];
  for (const segment of segments) {
    if (segment.kind !== "text") {
      expanded.push(segment);
      continue;
    }
    const split = splitBareDSL(segment.text);
    expanded.push(...split.segments);
    if (split.incomplete) incomplete = true;
  }

  return {
    segments: expanded,
    hasGenUI: expanded.some((segment) => segment.kind === "genui"),
    incomplete,
  };
}

/**
 * 纯文本安全视图：去掉围栏、截断中的围栏与裸露 DSL。
 * 用于流式正文展示、TTS、复制等「只应该出现人话」的位置。
 */
export function sanitizeGenUIText(raw: string): string {
  if (!raw) return "";
  const withoutFences = raw
    // 行内残留的 OpenUI 围栏标记（含正文同行的写法）直接抹掉
    .replace(/```[ \t]*(?:openui(?:-lang)?|oui)\b[ \t]*\r?\n?/gi, "\n")
    // 只清理 OpenUI 围栏行；普通代码块（```js）保持原样
    .replace(/^[ \t]*```[ \t]*(?:openui(?:-lang)?|oui)[ \t]*$/gim, "")
    // 流式中被截断的 OpenUI 尾围栏（```o / ```openui）
    .replace(
      /```[ \t]*(?:o|ou|oui|op|ope|open|openu|openui|openui-|openui-l|openui-la|openui-lan)[ \t]*$/i,
      "",
    );
  if (!BARE_DSL_TEST.test(withoutFences)) {
    return withoutFences.replace(/\n{3,}/g, "\n\n").trim();
  }
  return splitBareDSL(withoutFences)
    .segments.filter((segment) => segment.kind === "text")
    .map((segment) => (segment.kind === "text" ? segment.text : ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
  if (!raw) return raw;
  const hasCode =
    /```[ \t]*(?:openui(?:-lang)?|oui)/i.test(raw) || BARE_DSL_TEST.test(raw);
  if (!hasCode) return raw;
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
