/**
 * 主对话上下文装配
 * ------------------------------------------------------------------
 * 一次主对话请求 = system（人设/指令/记忆 + 早期摘要）+ messages（规范化后的近期对话 + 当前问题）。
 *
 * 规则（Chat 与 Agent 两条通道共用，避免两套裁剪规则互相不一致）：
 * 1. 只使用「当前会话」的消息快照：不读取其他会话的消息、摘要或缓存；
 * 2. 失败消息、空消息不进入模型上下文；
 * 3. 角色必须交替：连续同角色合并（典型场景：上一轮失败后用户重新输入 → 两条 user 合并），
 *    窗口末尾必须是当前用户问题；
 * 4. 预算 = 条数 + 字符，从最新往回取；「当前问题 + 上一条助手消息」必须成对完整保留，
 *    即使超出字符预算也不拆散（trace 里标记 overBudget）；
 * 5. 被裁掉的较早内容生成「确定性摘要」：不调模型、不读缓存，
 *    同一份消息快照永远得到同一份摘要（刷新/重试/快速重发都不会出现摘要漂移）；
 * 6. 摘要只覆盖真正被裁掉的消息，与保留下来的原文不重叠，避免重复注入浪费 token。
 */

import { estimateTokens } from "../contextMode";

export interface ContextMessageLike {
  role: "user" | "assistant" | string;
  content: string;
  /** 生成失败的消息：只用于界面提示，不进上下文 */
  error?: boolean;
  id?: string;
  turnId?: string;
}

export interface ChatContextBudget {
  /** 最多保留的消息条数（含当前用户输入） */
  maxMessages?: number;
  /** 最多保留的正文字符数（超出后从最旧开始裁剪） */
  maxChars?: number;
  /** 早期摘要的字符上限 */
  maxSummaryChars?: number;
}

export interface ChatContextTrace {
  /** 规范化（过滤失败/空消息、合并同角色）之后的消息总数 */
  total: number;
  kept: number;
  dropped: number;
  keptChars: number;
  summaryChars: number;
  /** 估算 token（中文 ≈1 字/token，英文 ≈4 字符/token） */
  tokens: number;
  truncated: boolean;
  /** 为保住「当前问题 + 上一条助手消息」而超出字符预算 */
  overBudget: boolean;
  droppedRoles: string[];
  /** 窗口以助手消息开头（其提问已进入摘要） */
  startsWithAssistant: boolean;
  /** 窗口末尾是用户消息（当前问题） */
  endsWithUser: boolean;
}

export interface ChatContextResult<T> {
  messages: T[];
  /** 被裁掉的早期内容摘要（未裁剪时为空串） */
  summary: string;
  trace: ChatContextTrace;
}

/** 两条通道各自的预算：语义相同，只是保留量不同 */
export const CHAT_CONTEXT_BUDGET = {
  /** [TAG:] 回退通道：直接拼进请求体，与旧行为一致（24 条 / 16k 字符） */
  fallback: { maxMessages: 24, maxChars: 16_000, maxSummaryChars: 1_200 },
  /** 原生工具通道：保留更多原文，交给 piRunner 的 context-mode 再做一次预算兜底 */
  native: { maxMessages: 200, maxChars: 40_000, maxSummaryChars: 1_500 },
} as const;

const DEFAULTS: Required<ChatContextBudget> = {
  maxMessages: CHAT_CONTEXT_BUDGET.fallback.maxMessages,
  maxChars: CHAT_CONTEXT_BUDGET.fallback.maxChars,
  maxSummaryChars: CHAT_CONTEXT_BUDGET.fallback.maxSummaryChars,
};

const SUMMARY_HEADER = "【早期对话摘要｜自动压缩·非原文】";

/** 折叠空白并按句末/词界截断，避免摘要出现半句话 */
export function condenseText(text: string, max: number): string {
  const flat = (text || "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const slice = flat.slice(0, max);
  const candidates = [
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf("；"),
    slice.lastIndexOf(". "),
    slice.lastIndexOf("! "),
    slice.lastIndexOf("? "),
  ];
  const boundary = Math.max(...candidates);
  // 边界太靠前时按硬截断处理，保证摘要信息量
  if (boundary >= Math.floor(max * 0.5)) {
    return `${slice.slice(0, boundary + 1).trim()}…`;
  }
  return `${slice.trim()}…`;
}

/**
 * 规范化消息序列（不修改入参）：
 * - 丢弃失败消息、空正文；
 * - 合并连续同角色消息（保留最早一条的 id/turnId，便于追溯本轮用户消息）；
 * - 保持原有先后顺序。
 */
export function normalizeChatMessages<T extends ContextMessageLike>(
  messages: T[],
): T[] {
  const out: T[] = [];
  for (const message of messages) {
    if (message.error) continue;
    const content = (message.content || "").trim();
    if (!content) continue;
    const last = out[out.length - 1];
    if (last && last.role === message.role) {
      out[out.length - 1] = {
        ...last,
        content: `${last.content}\n\n${content}`,
      };
      continue;
    }
    out.push({ ...message, content });
  }
  return out;
}

/** 从最新往回选窗口；返回连续区间下标（含首尾） */
function pickWindow<T extends ContextMessageLike>(
  messages: T[],
  maxMessages: number,
  maxChars: number,
): { start: number; chars: number } {
  let start = messages.length;
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages.length - start >= maxMessages) break;
    const cost = messages[i].content.length;
    // 预算再紧，也至少保留「上一条助手消息 + 当前问题」这一对
    if (chars + cost > maxChars && messages.length - start >= 2) break;
    start = i;
    chars += cost;
  }
  return { start, chars };
}

/** 摘要正文（从旧到新；优先保留离当前问题最近的早期内容） */
function summaryBody(messages: ContextMessageLike[], maxChars: number): string {
  const lines: string[] = [];
  for (const message of messages) {
    const text = condenseText(
      message.content,
      message.role === "user" ? 120 : 160,
    );
    if (!text) continue;
    lines.push(`- ${message.role === "user" ? "问" : "答"}：${text}`);
  }
  if (!lines.length) return "";
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (used + lines[i].length > maxChars) break;
    kept.unshift(lines[i]);
    used += lines[i].length + 1;
  }
  const omitted = lines.length - kept.length;
  const tail = omitted > 0 ? `\n- （另有 ${omitted} 条更早消息未展开）` : "";
  return kept.join("\n") + tail;
}

/** 裁剪说明 + 摘要（作为 system 段注入） */
export function buildChatSummary(
  dropped: ContextMessageLike[],
  maxChars: number,
): string {
  if (!dropped.length) return "";
  const body = summaryBody(dropped, maxChars);
  const chars = dropped.reduce((sum, m) => sum + m.content.length, 0);
  return [
    `${SUMMARY_HEADER}为保证请求长度，本会话较早的 ${dropped.length} 条消息（原始 ${chars} 字符）已压缩如下（从旧到新）：`,
    body,
    "如与当前问题相关请依据以上要点回答；需要精确细节时向用户确认，不要编造未出现的内容。",
  ]
    .filter(Boolean)
    .join("\n");
}

const EMPTY_TRACE: ChatContextTrace = {
  total: 0,
  kept: 0,
  dropped: 0,
  keptChars: 0,
  summaryChars: 0,
  tokens: 0,
  truncated: false,
  overBudget: false,
  droppedRoles: [],
  startsWithAssistant: false,
  endsWithUser: false,
};

/**
 * 构建一次主对话请求的消息窗口与早期摘要。
 * @param messages 当前会话的消息快照（顺序即时间顺序；最后一条应是本轮用户输入）
 */
export function buildChatContext<T extends ContextMessageLike>(
  messages: T[],
  budget: ChatContextBudget = {},
): ChatContextResult<T> {
  const { maxMessages, maxChars, maxSummaryChars } = {
    ...DEFAULTS,
    ...budget,
  };
  const normalized = normalizeChatMessages(messages);
  if (!normalized.length) {
    return { messages: [], summary: "", trace: { ...EMPTY_TRACE } };
  }

  const { start, chars } = pickWindow(normalized, maxMessages, maxChars);
  const picked = normalized.slice(start);
  const dropped = normalized.slice(0, start);
  const summary = dropped.length
    ? buildChatSummary(dropped, maxSummaryChars)
    : "";
  const totalChars = normalized.reduce((sum, m) => sum + m.content.length, 0);

  return {
    messages: picked,
    summary,
    trace: {
      total: normalized.length,
      kept: picked.length,
      dropped: dropped.length,
      keptChars: chars,
      summaryChars: summary.length,
      tokens: estimateTokens(picked.map((m) => m.content).join("\n")),
      truncated: dropped.length > 0,
      overBudget: chars > maxChars,
      droppedRoles: dropped.slice(-80).map((m) => m.role),
      startsWithAssistant: picked[0]?.role === "assistant",
      endsWithUser: picked[picked.length - 1]?.role === "user",
    },
  };
}

/** 上下文总规模（含摘要），用于日志/诊断 */
export function contextChars(result: ChatContextResult<unknown>): number {
  return result.trace.keptChars + result.summary.length;
}
