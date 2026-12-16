/**
 * 思考状态缓存（展示层专用，只存耗时）
 * ------------------------------------------------------------------
 * 思考正文属于 OOC 内容：不入 `Message` 结构、不进 AI 上下文，也不进任何
 * 存储。这里只按消息 id 记住「思考了多少毫秒」，用于刷新后仍能显示
 * 「已思考 N 秒」这一行状态。
 *
 * 约束：
 *  - 只写 `{ ms }`，任何时候都不写模型原文；
 *  - 旧版本曾把原文写进 `kimo_think_<msgId>`（含 `text` 字段）：读到这类
 *    历史缓存一律忽略并顺手删除，绝不读回展示；
 *  - 任何异常都静默降级（隐私模式/配额满时只是不再记得耗时）。
 */

const PREFIX = "kimo_think_";

const mem = new Map<string, number>();

export function saveThinkingMs(id: string, ms?: number): void {
  if (!id || !ms || ms <= 0) return;
  const value = Math.round(ms);
  mem.set(id, value);
  try {
    sessionStorage.setItem(`${PREFIX}${id}`, JSON.stringify({ ms: value }));
  } catch {
    /* 配额/隐私模式：只留内存 */
  }
}

export function loadThinkingMs(id?: string): number | undefined {
  if (!id) return undefined;
  const hit = mem.get(id);
  if (hit !== undefined) return hit;
  const key = `${PREFIX}${id}`;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    // 历史缓存带模型原文：忽略并清掉，避免 OOC 文本继续留在浏览器里
    if ("text" in (parsed as Record<string, unknown>)) {
      sessionStorage.removeItem(key);
      return undefined;
    }
    const ms = (parsed as { ms?: unknown }).ms;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined;
    const value = Math.round(ms);
    mem.set(id, value);
    return value;
  } catch {
    return undefined;
  }
}
