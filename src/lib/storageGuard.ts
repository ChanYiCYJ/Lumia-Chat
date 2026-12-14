/**
 * 本机存储写入失败的统一提示通道
 * ------------------------------------------------------------------
 * localStorage 在配额满或隐私模式下会抛错。各存储模块过去 catch 后静默丢弃，
 * 用户要等刷新后才发现会话没了。写失败统一派发一次事件，由 AIChat 顶部横幅
 * 提示并引导导出，避免"看起来保存成功、其实丢了"。
 */

export const STORAGE_ERROR_EVENT = "lumia:storage-error";

/** 流式写入会连续失败，1 秒内只提示一次 */
let lastNotifiedAt = 0;

export function notifyStorageError(key?: string): void {
  const now = Date.now();
  if (now - lastNotifiedAt < 1000) return;
  lastNotifiedAt = now;
  try {
    window.dispatchEvent(
      new CustomEvent<{ key?: string }>(STORAGE_ERROR_EVENT, {
        detail: { key },
      }),
    );
  } catch {
    /* 无 window（SSR/测试环境）：忽略 */
  }
}

/** 订阅写失败；返回取消订阅函数 */
export function onStorageError(handler: (key?: string) => void): () => void {
  const listener = (event: Event) =>
    handler((event as CustomEvent<{ key?: string }>).detail?.key);
  window.addEventListener(STORAGE_ERROR_EVENT, listener);
  return () => window.removeEventListener(STORAGE_ERROR_EVENT, listener);
}
