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

/** Live2D 模型静态资源（贴图/moc/动作/物理）在 bestdori 上内容不变，可长期缓存 */
export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
/** Live2D 元数据（buildData / model.json）可能随版本更新，给较短的边缘/浏览器缓存 */
export const LIVE2D_META_CACHE = "public, max-age=3600";

/**
 * 代理响应头；返回 null = 该内容类型不可代理（HTML / XML / SVG 可执行）。
 * @param cacheControl 覆盖默认 Cache-Control（Live2D 资源走 immutable 长缓存）
 */
export function proxyHeaders(
  type: string | null,
  fallback: string,
  cacheControl = "public, max-age=86400",
): Record<string, string> | null {
  const ct = (type || fallback).toLowerCase();
  if (/text\/html|application\/xhtml|(text|application)\/xml|image\/svg/.test(ct))
    return null;
  return {
    "Content-Type": ct,
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": cacheControl,
  };
}
