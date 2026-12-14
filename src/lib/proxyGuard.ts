/**
 * Worker 代理守卫（被 worker.js 复用，单独成文件以便单测）
 * ------------------------------------------------------------------
 * 同源代理的风险不是"被白嫖带宽"，而是把第三方 HTML 变成我们域名下的可执行页面，
 * 从而读走 localStorage 里的模型 Key / Notion Token。因此：
 *  - 只允许 http(s)，拒绝本机/内网地址（含 IPv6 loopback）；
 *  - 响应侧拒绝 HTML / XML / SVG，并加 nosniff。
 */

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 只按完整的点分四段判断，避免把 10.example.com 这类公网域名当成内网 */
function isPrivateHost(host: string): boolean {
  if (host === "[::1]" || host === "::1") return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  )
    return true;
  const m = host.match(V4);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** 该 URL 能否作为代理目标（公网 http/https） */
export function isProxyableUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      (u.protocol === "https:" || u.protocol === "http:") &&
      !isPrivateHost(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/** 代理响应头；返回 null = 该内容类型不可代理（HTML / XML / SVG 可执行） */
export function proxyHeaders(
  type: string | null,
  fallback: string,
): Record<string, string> | null {
  const ct = (type || fallback).toLowerCase();
  if (/text\/html|application\/xhtml|(text|application)\/xml|image\/svg/.test(ct))
    return null;
  return {
    "Content-Type": ct,
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=86400",
  };
}
