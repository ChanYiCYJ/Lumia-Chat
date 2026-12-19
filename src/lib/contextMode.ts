/**
 * context-mode：Agent transcript 的预算裁剪（接入 pi-agent-core 的 transformContext 钩子）
 * ------------------------------------------------------------------
 * 一次 Agent 运行会多轮调用模型，transcript 不断变长。这里在「每次请求前」按字符预算
 * 裁剪，保证不超模型上下文，同时不破坏 transcript 的合法性。
 *
 * 策略：
 *  - 所有 system 消息一律保留：首条是主提示词，后续是【收敛/收尾】指令——
 *    它们会被 pi 重放成最终 system prompt，裁掉等于让模型无视预算收尾；
 *  - user / assistant / toolResult 组成「单元」从尾部往前保留；assistant 与其后的
 *    toolResult 同生共死，避免出现「有 tool 结果、没有对应 tool_call」的非法请求；
 *  - 没有对应 assistant tool_call 的孤儿 toolResult 直接丢弃（provider 会拒绝）；
 *  - 最近一段（最后一条消息所在单元）无论如何保留；
 *  - 被裁掉的早期内容压成一段确定性摘要（不调模型），随 system 一起发送，
 *    而不是让模型「忘了前文」或提示用户重新提供；
 *  - 通过 onTrace 回传计数，供诊断日志与轮次记录（不含正文）。
 */

export interface ContextMessage {
  role: string;
  content: unknown;
  timestamp?: number;
}

/** 裁剪统计（只含计数，可安全落盘/打日志） */
export interface FitTrace {
  /** 字符预算 */
  limit: number;
  /** 裁剪前总字符 */
  totalChars: number;
  /** 裁剪前消息条数 */
  total: number;
  /** 保留条数（含 system 与摘要标记） */
  kept: number;
  /** 被丢弃的消息条数（不含被替换的旧摘要标记） */
  dropped: number;
  /** 被丢弃消息的字符数 */
  droppedChars: number;
  /** 摘要标记字符数 */
  summaryChars: number;
  /** 保留的 system 消息条数 */
  systemKept: number;
  /** 保留的 toolResult 条数 */
  toolResultsKept: number;
  truncated: boolean;
}

/** 粗略 token 估算：中文 ≈1 字/token，英文 ≈4 字符/token */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1;
  }
  const rest = text.length - cjk;
  return cjk + Math.ceil(rest / 4);
}

export function messageChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  try {
    return JSON.stringify(content ?? "").length;
  } catch {
    return 0;
  }
}

export function messagesChars(messages: ContextMessage[]): number {
  return messages.reduce((sum, m) => sum + messageChars(m.content), 0);
}

/** 提取消息正文（toolResult / assistant 的 content 是内容块数组） */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const text = (part as { text?: unknown } | null)?.text;
        return typeof text === "string" ? text : "";
      })
      .join(" ");
  }
  return "";
}

const MARKER_PREFIX = "【上下文裁剪】";
/** 早期内容摘要的字符上限 */
const SUMMARY_MAX = 1_200;

export function isTrimMarker(m: ContextMessage): boolean {
  return (
    m.role === "system" &&
    typeof m.content === "string" &&
    m.content.startsWith(MARKER_PREFIX)
  );
}

/** pi-ai 的工具结果角色是 toolResult；兼容外部通道传 "tool" */
function isToolResult(m: ContextMessage): boolean {
  return m.role === "toolResult" || m.role === "tool";
}

function condense(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const slice = flat.slice(0, max);
  const boundary = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf("；"),
    slice.lastIndexOf(". "),
  );
  if (boundary >= Math.floor(max * 0.5)) {
    return `${slice.slice(0, boundary + 1).trim()}…`;
  }
  return `${slice.trim()}…`;
}

/** 被裁掉的早期消息 → 确定性摘要（用户问题 + 助手结论 + 工具结果计数） */
function summarizeDropped(dropped: ContextMessage[]): string {
  const lines: string[] = [];
  let toolResults = 0;
  for (const message of dropped) {
    if (isToolResult(message)) {
      toolResults += 1;
      continue;
    }
    const text = condense(
      messageText(message.content),
      message.role === "user" ? 120 : 160,
    );
    if (!text) continue;
    lines.push(`- ${message.role === "user" ? "问" : "答"}：${text}`);
  }
  const notes: string[] = [];
  if (toolResults > 0) notes.push(`（另有 ${toolResults} 条工具结果已省略）`);
  if (!lines.length && !notes.length) return "";
  // 从最新往回取：离当前任务越近的早期内容越重要
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (used + lines[i].length > SUMMARY_MAX) break;
    kept.unshift(lines[i]);
    used += lines[i].length + 1;
  }
  const omitted = lines.length - kept.length;
  const head =
    omitted > 0 ? [`- （另有 ${omitted} 条更早消息未展开）`] : [];
  return [...head, ...kept, ...notes].join("\n");
}

interface Unit {
  indices: number[];
  chars: number;
}

/** 把非 system 消息切成单元：assistant 与其后的 toolResult 同属一个单元 */
function toUnits(messages: ContextMessage[]): Unit[] {
  const units: Unit[] = [];
  let current: Unit | null = null;
  messages.forEach((message, index) => {
    if (message.role === "system") return;
    const size = messageChars(message.content);
    if (isToolResult(message) && current) {
      current.indices.push(index);
      current.chars += size;
      return;
    }
    current = { indices: [index], chars: size };
    units.push(current);
  });
  return units;
}

/**
 * 按字符预算裁剪 transcript（纯函数，便于单测）。
 * @param maxChars 允许的最大正文字符数（默认 60k ≈ 30k tokens 量级）
 * @param onTrace 裁剪统计回调（不触发裁剪时也会回调，便于观测上下文规模）
 */
export function fitMessages<T extends ContextMessage>(
  messages: T[],
  maxChars = 60_000,
  now = Date.now(),
  onTrace?: (trace: FitTrace) => void,
): T[] {
  const totalChars = messagesChars(messages);
  const makeTrace = (patch: Partial<FitTrace>): FitTrace => ({
    limit: maxChars,
    totalChars,
    total: messages.length,
    kept: messages.length,
    dropped: 0,
    droppedChars: 0,
    summaryChars: 0,
    systemKept: 0,
    toolResultsKept: 0,
    truncated: false,
    ...patch,
  });

  if (!messages.length) {
    onTrace?.(makeTrace({}));
    return messages;
  }
  if (totalChars <= maxChars) {
    onTrace?.(
      makeTrace({
        systemKept: messages.filter((m) => m.role === "system").length,
        toolResultsKept: messages.filter(isToolResult).length,
      }),
    );
    return messages;
  }

  const systemIndices = new Set<number>();
  let systemChars = 0;
  messages.forEach((message, index) => {
    if (message.role !== "system") return;
    // 旧的裁剪标记会被新标记替换，不计入预算
    if (isTrimMarker(message)) return;
    systemIndices.add(index);
    systemChars += messageChars(message.content);
  });

  const budget = Math.max(0, maxChars - systemChars);
  const units = toUnits(messages);
  const keep = new Set<number>(systemIndices);
  let used = 0;
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const unit = units[i];
    const isTail = i === units.length - 1;
    // 单元以 toolResult 开头 = 没有对应的 tool_call（孤儿结果）
    const orphan = isToolResult(messages[unit.indices[0]]);
    if (isTail) {
      for (const index of unit.indices) keep.add(index);
      used += unit.chars;
      continue;
    }
    if (orphan) continue; // 孤儿 tool 结果：provider 会拒绝，直接丢
    if (used + unit.chars > budget) break;
    for (const index of unit.indices) keep.add(index);
    used += unit.chars;
  }

  const droppedMessages = messages.filter(
    (message, index) => message.role !== "system" && !keep.has(index),
  );
  const droppedChars = droppedMessages.reduce(
    (sum, message) => sum + messageChars(message.content),
    0,
  );
  const summary = summarizeDropped(droppedMessages);
  const marker = {
    role: "system",
    content: [
      `${MARKER_PREFIX}为保证请求长度，较早的 ${droppedMessages.length} 条消息（${droppedChars} 字符）已压缩（原文不完整保留）：`,
      summary,
      "如与当前任务相关请依据以上要点继续；需要精确细节时向用户确认，不要编造未出现的内容。",
    ]
      .filter(Boolean)
      .join("\n"),
    timestamp: now,
  } as T;

  // 插到第一条保留下来的「非 system」消息之前，保证 system 仍位于起始位置
  let insertAt = messages.findIndex(
    (message, index) => keep.has(index) && message.role !== "system",
  );
  if (insertAt < 0) insertAt = messages.length;

  const out: T[] = [];
  let inserted = false;
  messages.forEach((message, index) => {
    if (index === insertAt && !inserted) {
      out.push(marker);
      inserted = true;
    }
    if (keep.has(index)) out.push(message);
  });
  if (!inserted) out.push(marker);

  onTrace?.(
    makeTrace({
      kept: out.length,
      dropped: droppedMessages.length,
      droppedChars,
      summaryChars: String(marker.content).length,
      systemKept: [...keep].filter((index) => messages[index].role === "system")
        .length,
      toolResultsKept: out.filter(isToolResult).length,
      truncated: droppedMessages.length > 0,
    }),
  );
  return out;
}
