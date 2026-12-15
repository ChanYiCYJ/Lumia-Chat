/**
 * 本轮上下文裁剪
 * ------------------------------------------------------------------
 * 统一 Chat / Agent 的「近期消息」装配规则，替换原先固定的 `slice(-6)`。
 *
 * 原则：
 * 1. 失败消息不进入模型上下文；
 * 2. 按「消息条数 + 字符预算」从最新往回取，保证当前轮次完整；
 * 3. 末尾的 用户消息 + 上一条助手消息 必须成对保留，
 *    避免出现「用户只回了 D，却丢掉给出 D 的那条助手消息」；
 * 4. 裁剪结果带 trace，便于排查「模型为什么不知道某件事」。
 */

export interface ContextMessageLike {
  role: "user" | "assistant" | string;
  content: string;
  error?: boolean;
}

export interface RecentContextBudget {
  /** 最多保留的消息条数（含本轮用户输入） */
  maxMessages?: number;
  /** 最多保留的正文字符数（超出后从最旧开始丢弃） */
  maxChars?: number;
  /** 至少保留的条数，保证交互连续性 */
  minMessages?: number;
}

export interface RecentContextTrace {
  total: number;
  kept: number;
  dropped: number;
  chars: number;
  /** 是否因预算被裁剪 */
  truncated: boolean;
  /** 被丢弃消息的 role 序列，便于排查 */
  droppedRoles: string[];
}

export interface RecentContextResult<T> {
  messages: T[];
  trace: RecentContextTrace;
}

const DEFAULTS: Required<RecentContextBudget> = {
  maxMessages: 24,
  maxChars: 16000,
  minMessages: 4,
};

/** 构建发送给模型的近期消息窗口（不修改原始消息） */
export function buildRecentMessages<T extends ContextMessageLike>(
  messages: T[],
  budget: RecentContextBudget = {},
): RecentContextResult<T> {
  const { maxMessages, maxChars, minMessages } = { ...DEFAULTS, ...budget };
  const usable = messages.filter((message) => !message.error);
  if (!usable.length) {
    return {
      messages: [],
      trace: {
        total: 0,
        kept: 0,
        dropped: 0,
        chars: 0,
        truncated: false,
        droppedRoles: [],
      },
    };
  }

  const picked: T[] = [];
  let chars = 0;
  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const message = usable[i];
    const cost = message.content.length;
    const exceedsCount = picked.length >= maxMessages;
    const exceedsChars = picked.length >= minMessages && chars + cost > maxChars;
    if (exceedsCount || exceedsChars) break;
    picked.unshift(message);
    chars += cost;
  }

  // 至少分析本轮：「上一条助手消息 + 本轮用户输入」不能被预算拆散
  const lastTwo = usable.slice(-2);
  if (picked.length < lastTwo.length) {
    picked.length = 0;
    chars = 0;
    for (const message of lastTwo) {
      picked.push(message);
      chars += message.content.length;
    }
  }

  // 若窗口以助手消息开头，说明其对应提问已被裁掉；保留即可，
  // 不再额外前插，避免突破字符预算与条数上限。

  const dropped = usable.slice(0, usable.length - picked.length);
  return {
    messages: picked,
    trace: {
      total: usable.length,
      kept: picked.length,
      dropped: dropped.length,
      chars,
      truncated: dropped.length > 0,
      droppedRoles: dropped.slice(-80).map((message) => message.role),
    },
  };
}
