/**
 * 结构化交互状态（待处理选项）
 * ------------------------------------------------------------------
 * 解决「AI 给出 A/B/C/D → 用户只回 D → 下一轮却不知道 D 指什么」的上下文断裂。
 *
 * 设计约束：
 * - 不修改消息内容与数据结构，选项状态独立持久化，按会话（pageId）隔离；
 * - 选项必须来自真实助手消息，解析失败就不产生状态；
 * - 用户输入仅在「唯一匹配」时才解析为选项，避免误判正常聊天；
 * - 选择结果通过 system 级说明注入本轮请求，而不是伪造用户消息。
 */

export interface ChoiceOption {
  id: string;
  label: string;
}

export interface PendingChoice {
  conversationId: number;
  /** 来源助手消息的内容指纹，用于校验消息是否仍在当前会话中 */
  sourceMessageId: string;
  /** 来源消息尾部片段，便于排查与人工核对 */
  sourceSnippet: string;
  options: ChoiceOption[];
  createdAt: number;
  status: "pending" | "selected";
  selectedOptionId: string | null;
}

/** 交互状态有效期：过期后不再参与解析，避免陈旧选项污染新话题 */
const PENDING_TTL = 6 * 60 * 60 * 1000;
const LETTERS = "ABCDEF";

export function contentFingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return `m${(hash >>> 0).toString(36)}-${text.length.toString(36)}`;
}

function cleanLabel(raw: string): string {
  return raw
    .replace(/\*\*|__/g, "")
    .replace(/\s+$/g, "")
    .trim();
}

/**
 * 从助手回复中解析有序选项（必须从 A 开始且连续，至少 2 项）。
 * 支持：`A. 文本` / `A、文本` / `A）文本` / `A：文本` / `- **A.** 文本`。
 */
export function parseChoicesFromText(text: string): ChoiceOption[] {
  if (!text) return [];
  const options: ChoiceOption[] = [];
  const lineRe =
    /^\s*(?:[-*+]\s+)?(?:\*\*|__)?\s*([A-Fa-f])\s*(?:\*\*|__)?\s*[.、．)）:：]\s*(.+?)\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = lineRe.exec(text))) {
    const id = match[1].toUpperCase();
    const label = cleanLabel(match[2]);
    if (!label || label.length > 200) continue;
    if (options.some((option) => option.id === id)) continue;
    options.push({ id, label });
  }
  // 必须形成 A/B/… 的连续序列，避免把正文里的编号误判为交互选项
  if (options.length < 2) return [];
  const ordered: ChoiceOption[] = [];
  for (let i = 0; i < options.length; i += 1) {
    if (options[i].id !== LETTERS[i]) break;
    ordered.push(options[i]);
  }
  return ordered.length >= 2 ? ordered : [];
}

/** 用户输入是否唯一匹配某个待选项；不匹配返回 null（交给模型正常理解） */
export function resolveChoiceInput(
  input: string,
  pending: PendingChoice | null | undefined,
): ChoiceOption | null {
  if (!pending || pending.status !== "pending" || !pending.options.length) {
    return null;
  }
  const raw = input.trim();
  if (!raw || raw.length > 60) return null;
  const upper = raw.toUpperCase();
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[\s，,。.!！?？、]/g, "")
      .replace(/^\*+|\*+$/g, "");

  // 1) 单字母 / 带序号标点 / 「选D」「选择 D」
  const letter =
    upper.match(/^([A-F])$/) ||
    upper.match(/^([A-F])[.、．)）:：]$/) ||
    upper.match(/^(?:选|选择|选项)\s*([A-F])$/);
  if (letter) {
    return (
      pending.options.find((option) => option.id === letter[1]) || null
    );
  }

  // 2) 完整选项文本（忽略大小写、空格与标点）
  const target = normalize(raw);
  const byLabel = pending.options.filter(
    (option) => normalize(option.label) === target,
  );
  if (byLabel.length === 1) return byLabel[0];

  // 3)「D 假装没听见」这类「字母 + 选项内容」输入
  const withLetter = raw.match(/^([A-Fa-f])[\s.、．)）:：]+(.+)$/);
  if (withLetter) {
    const option = pending.options.find(
      (item) => item.id === withLetter[1].toUpperCase(),
    );
    if (option) {
      const rest = normalize(withLetter[2]);
      const label = normalize(option.label);
      if (rest.length > 0 && (label.startsWith(rest) || rest.startsWith(label))) {
        return option;
      }
    }
  }

  // 4) 选项内容前缀（不含字母）
  const byPrefix = pending.options.filter((option) => {
    const label = normalize(option.label);
    return label.length > 1 && target.startsWith(label);
  });
  if (byPrefix.length === 1) return byPrefix[0];

  return null;
}

/** 本轮注入给模型的交互状态说明（system 级，优先级高于普通历史） */
export function buildChoiceInstruction(
  pending: PendingChoice,
  selected: ChoiceOption,
): string {
  const list = pending.options
    .map((option) => `${option.id}. ${option.label}`)
    .join("\n");
  return [
    "【本轮交互状态｜系统解析，非用户新指令】",
    "上一条助手消息给出了下列待选项：",
    list,
    `用户本轮输入「${selected.id}」= 选择「${selected.label}」。`,
    "请直接延续该选项对应的剧情/流程继续生成；",
    "不要否认这些选项存在，不要询问用户是什么意思，也不要重新开局。",
  ].join("\n");
}

function storageKey(conversationId: number): string {
  return `kimo_pending_choice_${conversationId}`;
}

export function loadPendingChoice(conversationId: number): PendingChoice | null {
  try {
    const raw = localStorage.getItem(storageKey(conversationId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingChoice;
    if (
      !parsed ||
      parsed.conversationId !== conversationId ||
      !Array.isArray(parsed.options) ||
      parsed.options.length < 2
    ) {
      return null;
    }
    if (Date.now() - parsed.createdAt > PENDING_TTL) {
      clearPendingChoice(conversationId);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingChoice(
  conversationId: number,
  choice: PendingChoice,
): void {
  try {
    localStorage.setItem(storageKey(conversationId), JSON.stringify(choice));
  } catch {}
}

export function clearPendingChoice(conversationId: number): void {
  try {
    localStorage.removeItem(storageKey(conversationId));
  } catch {}
}

/**
 * 待选项是否仍适用于当前会话：来源消息必须还在最近历史中，
 * 防止删除消息/切换会话后，陈旧选项被误用于新的输入。
 */
export function isPendingChoiceApplicable(
  pending: PendingChoice,
  history: { role: string; content: string }[],
): boolean {
  const recent = history.slice(-12);
  return recent.some(
    (message) =>
      message.role === "assistant" &&
      contentFingerprint(message.content) === pending.sourceMessageId,
  );
}
