/**
 * 上下文诊断
 * ------------------------------------------------------------------
 * 只输出结构化计数与标识（会话 id、消息条数、字符数、是否裁剪），不输出正文，
 * 避免用户隐私、知识库内容或 API Key 进入控制台/日志。
 *
 * 开启方式：
 * - 开发环境默认开启；
 * - 生产环境执行 `localStorage.setItem("kimo_context_debug", "1")` 后刷新。
 *
 * 覆盖的问题：
 * - context.build：本轮上下文装配结果（条数/字符/摘要/是否裁剪）；
 * - context.trim：agent transcript 被裁剪（丢了多少、保留了多少系统指令）；
 * - context.send.blocked：并发发送被同步闸门拒绝；
 * - context.session.switch：切换/新建会话时的在途请求归属；
 * - context.transcript.invalid：角色不交替、tool 结果无配对等异常。
 */

const DEBUG_KEY = "kimo_context_debug";

export type ContextEvent =
  | "context.build"
  | "context.trim"
  | "context.agent.run"
  | "context.send.blocked"
  | "context.session.switch"
  | "context.transcript.invalid";

export function isContextDebugEnabled(): boolean {
  try {
    if (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(DEBUG_KEY) === "1"
    ) {
      return true;
    }
  } catch {
    /* 隐私模式 / 配额异常：继续看开发环境标记 */
  }
  try {
    return !!import.meta.env?.DEV;
  } catch {
    return false;
  }
}

/** 记录一条上下文诊断（仅计数/标识；不含消息正文与密钥） */
export function logContextDiagnostic(
  event: ContextEvent,
  data: Record<string, unknown> = {},
): void {
  if (!isContextDebugEnabled()) return;
  try {
    console.info(`[context] ${event}`, data);
  } catch {
    /* 控制台不可用时不阻断主流程 */
  }
}
