/**
 * Worker CORS 白名单（被 worker.js 复用，单独成文件以便单测）
 * ------------------------------------------------------------------
 * Web 部署与接口同源，浏览器不会发 CORS 预检，因此同源请求**完全不加**响应头
 * （保持既有行为不变）；桌面 / 移动壳（Tauri、Capacitor）从自定义协议发起跨源
 * 请求，必须回显具体 Origin 才不会被 WebView 拦掉。
 *
 * 为什么回显而不是 `*`：
 *  - `*` 无法与 `Access-Control-Allow-Credentials: true` 组合，后续若需要 Cookie
 *    就得改一遍；回显白名单源则不受此限；
 *  - 白名单外一律 403，避免任意站点把本代理当成开放接口。
 *
 * 白名单来源：内置的壳协议源 + 环境变量 CORS_ALLOWED_ORIGINS（逗号分隔追加）。
 */

/** 桌面 / 移动 WebView 壳的固定源；浏览器页面无法伪造这些协议头 */
export const SHELL_ORIGINS: readonly string[] = [
  "tauri://localhost", // Tauri v2 macOS / Linux
  "http://tauri.localhost", // Tauri v2 Windows / Android / iOS
  "https://tauri.localhost", // Tauri v1 Windows
  "capacitor://localhost", // Capacitor iOS（默认 iosScheme=capacitor）
  "ionic://localhost", // 旧版 Ionic WebView
  "https://localhost", // Capacitor Android（默认 androidScheme=https）
];

export type CorsKind = "none" | "same-origin" | "allowed" | "denied";

export interface CorsDecision {
  kind: CorsKind;
  /** kind === "allowed" 时回显的 Origin */
  origin: string | null;
}

/** Origin 无路径/端口默认值，去空白 + 去尾部斜杠 + 小写即可比对（自定义协议不能用 URL.origin） */
function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

/** 解析 CORS_ALLOWED_ORIGINS（逗号或空白分隔），忽略空项 */
export function parseOriginList(raw?: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const o = normalizeOrigin(part);
    if (o && !out.includes(o)) out.push(o);
  }
  return out;
}

/** 生效白名单 = 内置壳源 + 环境变量追加 */
export function allowedOrigins(extra?: string | null): Set<string> {
  return new Set([
    ...SHELL_ORIGINS.map(normalizeOrigin),
    ...parseOriginList(extra),
  ]);
}

/**
 * 判定一次请求的 CORS 处置：
 *  - none：无 Origin（同源 GET、服务端调用）→ 不加任何头，原样透传
 *  - same-origin：Origin 等于部署源 → 不加任何头，行为与改动前一致
 *  - allowed：白名单内的跨源壳 → 回显 Origin + 允许预检
 *  - denied：白名单外 / "null" → 403，不转发到后端
 */
export function resolveCors(
  originHeader: string | null | undefined,
  requestOrigin: string,
  extra?: string | null,
): CorsDecision {
  const raw = (originHeader || "").trim();
  if (!raw) return { kind: "none", origin: null };

  const origin = normalizeOrigin(raw);
  const list = allowedOrigins(extra);
  if (list.has(origin)) return { kind: "allowed", origin };

  // "null" 可能来自 file:// / sandbox iframe，默认不放行（如需可写进 CORS_ALLOWED_ORIGINS）
  if (requestOrigin && origin === normalizeOrigin(requestOrigin)) {
    return { kind: "same-origin", origin };
  }
  return { kind: "denied", origin: null };
}

function appendVary(headers: Headers, value: string): void {
  const prev = headers.get("Vary");
  if (!prev) {
    headers.set("Vary", value);
    return;
  }
  const have = prev
    .toLowerCase()
    .split(",")
    .map((s) => s.trim());
  const missing = value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && !have.includes(s.toLowerCase()));
  if (missing.length) headers.set("Vary", prev + ", " + missing.join(", "));
}

/** 实际响应上的 CORS 头（回显具体 Origin，不带 Allow-Credentials） */
export function applyCors(headers: Headers, origin: string): Headers {
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Expose-Headers", "Content-Disposition, Content-Length");
  appendVary(headers, "Origin");
  return headers;
}

/** 预检响应头：方法全放行（真正的方法校验交给后端），请求头按浏览器声明回显 */
export function preflightHeaders(
  origin: string,
  requestedHeaders?: string | null,
): Record<string, string> {
  const echoed = (requestedHeaders || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 512);
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      echoed || "Content-Type, Authorization, Range",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
  };
}
