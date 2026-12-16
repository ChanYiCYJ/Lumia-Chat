/**
 * 思考过程展示缓存（展示层专用）
 * ------------------------------------------------------------------
 * 思考内容不属于消息数据：既不能进 `Message` 结构，也不能进 AI 上下文。
 * 但「结束后自动收起、点开可回看」需要它在刷新后仍然存在，因此在展示层
 * 单独存一份（内存 Map + sessionStorage，键为消息 id）。
 *
 * 约束：
 *  - 单条最多保留 6 000 字（超出截断，避免把 sessionStorage 写满）；
 *  - 任何异常都静默降级（隐私模式/配额满时只是不再记得思考过程）；
 *  - 切换/删除会话不会主动清理，会话删除时由 storageGuard 统一清理无关键。
 */

const PREFIX = "kimo_think_";
const MAX_CHARS = 6000;

export interface CachedThinking {
  text: string;
  /** 思考耗时（毫秒） */
  ms?: number;
}

const mem = new Map<string, CachedThinking>();

export function saveThinking(id: string, text: string, ms?: number): void {
  if (!id || !text) return;
  const item: CachedThinking = {
    text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text,
    ms,
  };
  mem.set(id, item);
  try {
    sessionStorage.setItem(`${PREFIX}${id}`, JSON.stringify(item));
  } catch {
    /* 配额/隐私模式：只留内存 */
  }
}

export function loadThinking(id?: string): CachedThinking | undefined {
  if (!id) return undefined;
  const hit = mem.get(id);
  if (hit) return hit;
  try {
    const raw = sessionStorage.getItem(`${PREFIX}${id}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CachedThinking;
    if (!parsed || typeof parsed.text !== "string") return undefined;
    mem.set(id, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}
