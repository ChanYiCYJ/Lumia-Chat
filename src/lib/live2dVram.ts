// ===== Live2D 资源生命周期：显存/贴图回收（P0-3） + Cache Storage 预缓存（P2-2）=====
// 背景：pixi-live2d-display 通过 Texture.fromURL() 取贴图，pixi 以 URL 为 key 缓存到
// TextureCache。切角色时旧模型 destroy({texture:false}) 只销毁显示对象，贴图仍留在缓存里
// → 每切换一个新角色 +4~8MB VRAM（实测 10 个角色 40MB，见 docs/live2d-audit-round1.md）。
//
// 这里提供纯函数（PIXI / Cache Storage 均以参数注入，便于单测）：
//   estimateTextureBytes(PIXI)             —— 贴图显存估算（去重 baseTexture）
//   releaseTextures(PIXI, urls, keepUrls)  —— 按 URL 精确回收：先从缓存摘除再销毁，避免
//                                             「缓存里留 destroyed 纹理 → 再次 Texture.from 拿到坏纹理」
//   readLive2dCache / writeLive2dCache     —— Cache Storage 读写（带 cached-at / bytes 元数据）
//   selectEvictions / trimLive2dCache      —— 容量上限（条目数 + 字节）与 LRU/过期淘汰

/** 最小化的 pixi 依赖面（避免引入 pixi 类型到单测/SSR） */
interface PixiLike {
  utils?: { TextureCache?: Record<string, unknown> };
  Texture?: { removeFromCache?: (key: string) => void };
}

interface TextureLike {
  destroyed?: boolean;
  width?: number;
  height?: number;
  baseTexture?: BaseTextureLike;
  destroy?: (destroyBase?: boolean) => void;
}

interface BaseTextureLike {
  destroyed?: boolean;
  width?: number;
  height?: number;
  realWidth?: number;
  realHeight?: number;
  resource?: { url?: string; src?: unknown };
}

function cacheOf(PIXI: PixiLike | null | undefined): Record<string, unknown> {
  return (PIXI?.utils?.TextureCache as Record<string, unknown>) || {};
}

/** 取贴图 URL（pixi 的 BaseImageResource.url / HTMLImageElement.src） */
export function textureUrlOf(tex: TextureLike | null | undefined): string {
  const res = tex?.baseTexture?.resource;
  if (!res) return "";
  if (typeof res.url === "string" && res.url) return res.url;
  const src = res.src;
  if (typeof src === "string" && src) return src;
  return "";
}

/**
 * 估算当前缓存中的贴图显存占用（RGBA，无 mipmap → 宽 × 高 × 4）。
 * 以 baseTexture 去重，避免同一贴图被多帧/多 Texture 重复计入。
 */
export function estimateTextureBytes(PIXI: PixiLike | null | undefined): {
  bytes: number;
  count: number;
  keys: number;
} {
  const cache = cacheOf(PIXI);
  const keys = Object.keys(cache);
  const seen = new Set<BaseTextureLike>();
  let bytes = 0;
  let count = 0;
  for (const key of keys) {
    const tex = cache[key] as TextureLike | undefined;
    if (!tex || tex.destroyed) continue;
    const base = tex.baseTexture;
    if (!base || base.destroyed || seen.has(base)) continue;
    seen.add(base);
    bytes += (base.realWidth || base.width || 0) * (base.realHeight || base.height || 0) * 4;
    count += 1;
  }
  return { bytes, count, keys: keys.length };
}

/**
 * 释放指定 URL 的贴图（切角色/丢弃模型时调用）。
 * @param keepUrls 仍在使用中的 URL（当前模型），命中则跳过，防止误回收正在渲染的贴图
 * @returns 已释放的贴图数与被释放的估算显存字节数
 */
export function releaseTextures(
  PIXI: PixiLike | null | undefined,
  urls: readonly string[],
  keepUrls: readonly string[] = [],
): { freed: number; freedBytes: number; skipped: number } {
  const keep = new Set(keepUrls.filter(Boolean));
  const cache = cacheOf(PIXI);
  let freed = 0;
  let freedBytes = 0;
  let skipped = 0;
  const done = new Set<string>();
  for (const url of urls) {
    if (!url || done.has(url)) continue;
    done.add(url);
    if (keep.has(url)) {
      skipped += 1;
      continue;
    }
    // 精确命中：pixi 以 URL 为 key
    let tex = cache[url] as TextureLike | undefined;
    // 兜底：key 被规范化过时，按 baseTexture.resource 反查
    if (!tex) {
      for (const key of Object.keys(cache)) {
        const candidate = cache[key] as TextureLike | undefined;
        if (candidate && textureUrlOf(candidate) === url) {
          tex = candidate;
          break;
        }
      }
    }
    if (!tex) {
      skipped += 1;
      continue;
    }
    const base = tex.baseTexture;
    if (base && !base.destroyed) {
      freedBytes += (base.realWidth || base.width || 0) * (base.realHeight || base.height || 0) * 4;
    }
    // 先摘缓存，再销毁：反过来会留下 destroyed 纹理，后续 Texture.from 命中即坏图
    try {
      PIXI?.Texture?.removeFromCache?.(url);
    } catch {
      /* 忽略 */
    }
    try {
      const keys = Object.keys(cache);
      for (const key of keys) {
        if (cache[key] === tex) delete cache[key];
      }
    } catch {
      /* 忽略 */
    }
    try {
      tex.destroy?.(true);
    } catch {
      /* 忽略 */
    }
    freed += 1;
  }
  return { freed, freedBytes, skipped };
}

// ===== Cache Storage 预缓存（P2-2）=====
// 目标：把当前模型的 moc / 贴图 / 首屏动作 / 表情落进 Cache Storage，下一次冷启动
// （HTTP 缓存被淘汰、弱网、上下文丢失后重建）直接读本地 blob，而不是重新回源 bestdori。
//
// 策略：
//  - 只缓存同源 /api/live2d/asset|api/*（bestdori 反代；第三方 /proxy 可变，不缓存）；
//  - asset 内容不变 → 不设 TTL，靠 LRU + 容量上限淘汰；
//  - api 元数据（buildData/model.json）可能随版本变化 → 6h TTL，过期即删并回源；
//  - 容量上限：条目数 + 字节数双阈值，超限从最旧删到满足预算；
//  - 版本化缓存名：升级格式时换 LIVE2D_CACHE_NAME，旧版本缓存启动时清掉。

/** Cache Storage 名（格式升级时改 v2，启动时自动清理旧版本） */
export const LIVE2D_CACHE_NAME = "lumia-live2d-v1";
/** 旧版本缓存前缀（用于清理非当前版本的缓存） */
const LIVE2D_CACHE_PREFIX = "lumia-live2d-";
/** 缓存条目上限（≈ 8 个模型的贴图 + 动作） */
export const LIVE2D_CACHE_MAX_ENTRIES = 320;
/** 缓存字节上限（48 MB；audit 口径单模型 moc+贴图 ≈ 2.3 MB） */
export const LIVE2D_CACHE_MAX_BYTES = 48 * 1024 * 1024;
/** 元数据 TTL（与 worker 的 LIVE2D_META_CACHE 1h 错开：浏览器侧更长，减少重复回源） */
export const LIVE2D_META_TTL_MS = 6 * 60 * 60 * 1000;

/** 入库时间（ms）与响应体字节数的自定义头（Cache Storage 没有 metadata API） */
export const CACHE_STORED_AT_HEADER = "x-l2d-cached-at";
export const CACHE_BYTES_HEADER = "x-l2d-bytes";

export interface Live2dCacheEntry {
  url: string;
  bytes: number;
  cachedAt: number;
}

/** 最小化的 Cache Storage 依赖面（便于单测/SSR） */
export interface Live2dCacheLike {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
  keys(): Promise<Request[]>;
  delete(request: Request | string): Promise<boolean>;
}

export interface Live2dCacheStorageLike {
  open(name: string): Promise<Live2dCacheLike>;
  delete?(name: string): Promise<boolean>;
  keys?(): Promise<string[]>;
}

/** 取 URL 的 pathname（相对路径也能解析；解析失败返回空串） */
function pathnameOf(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  try {
    return new URL(s, "http://l2d.local").pathname;
  } catch {
    return "";
  }
}

/**
 * 该 URL 是否值得放进 Cache Storage。
 * 只认同源 /api/live2d/asset|api/*；blob:/data: 与第三方 /proxy 一律不缓存。
 */
export function isLive2dCacheableUrl(raw: string): boolean {
  const s = (raw || "").trim();
  if (!s) return false;
  if (/^(blob|data):/i.test(s)) return false;
  // 绝对 URL：跨源不缓存（避免把第三方资源塞进本站 Cache Storage）
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return false;
    }
    if (typeof location !== "undefined" && location.origin && u.origin !== location.origin) {
      return false;
    }
    return isLive2dPath(u.pathname);
  }
  return isLive2dPath(pathnameOf(s));
}

function isLive2dPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/live2d/asset/") || pathname.startsWith("/api/live2d/api/")
  );
}

/** 缓存有效期：asset 永久（内容不变）；api 元数据 6h */
export function live2dCacheTtlMs(raw: string): number {
  return pathnameOf(raw).startsWith("/api/live2d/api/")
    ? LIVE2D_META_TTL_MS
    : Number.POSITIVE_INFINITY;
}

/** 缓存条目是否仍新鲜（cachedAt 非法按过期处理，宁可回源） */
export function isLive2dCacheFresh(entry: Live2dCacheEntry, now = Date.now()): boolean {
  if (!entry || !Number.isFinite(entry.cachedAt) || entry.cachedAt <= 0) return false;
  const ttl = live2dCacheTtlMs(entry.url);
  if (!Number.isFinite(ttl)) return true;
  return now - entry.cachedAt <= ttl;
}

/**
 * 选出应当删除的条目（纯函数）：
 *  1) 过期条目优先删除；
 *  2) 仍超条目数/字节上限时，按 cachedAt 从旧到新删到满足预算。
 * 返回 URL 列表，顺序即删除顺序。
 */
export function selectEvictions(
  entries: readonly Live2dCacheEntry[],
  now = Date.now(),
  limits: { maxEntries?: number; maxBytes?: number } = {},
): string[] {
  const maxEntries = limits.maxEntries ?? LIVE2D_CACHE_MAX_ENTRIES;
  const maxBytes = limits.maxBytes ?? LIVE2D_CACHE_MAX_BYTES;
  const out: string[] = [];
  const alive: Live2dCacheEntry[] = [];
  for (const e of entries) {
    if (!e || !e.url) continue;
    if (!isLive2dCacheFresh(e, now)) out.push(e.url);
    else alive.push(e);
  }
  alive.sort((a, b) => a.cachedAt - b.cachedAt);
  let count = alive.length;
  let bytes = alive.reduce((sum, e) => sum + Math.max(0, e.bytes || 0), 0);
  for (const e of alive) {
    if (count <= maxEntries && bytes <= maxBytes) break;
    out.push(e.url);
    count -= 1;
    bytes -= Math.max(0, e.bytes || 0);
  }
  return out;
}

/** 清理非当前版本的 Live2D 缓存（格式升级后旧缓存不再可用） */
export async function purgeLegacyLive2dCaches(
  storage: Live2dCacheStorageLike | null | undefined,
  currentName = LIVE2D_CACHE_NAME,
): Promise<string[]> {
  const removed: string[] = [];
  if (!storage?.keys || !storage.delete) return removed;
  try {
    const names = await storage.keys();
    for (const name of names) {
      if (name === currentName) continue;
      if (!name.startsWith(LIVE2D_CACHE_PREFIX)) continue;
      try {
        if (await storage.delete(name)) removed.push(name);
      } catch {
        /* 单个删不掉不影响其它 */
      }
    }
  } catch {
    /* 列不出就跳过 */
  }
  return removed;
}

/** 打开当前版本缓存（顺带清掉旧版本）；不可用时返回 null，调用方静默走网络 */
export async function openLive2dCache(
  storage: Live2dCacheStorageLike | null | undefined,
  currentName = LIVE2D_CACHE_NAME,
): Promise<Live2dCacheLike | null> {
  if (!storage) return null;
  try {
    await purgeLegacyLive2dCaches(storage, currentName);
    return await storage.open(currentName);
  } catch {
    return null;
  }
}

/** 响应体字节数：优先自定义头，其次 Content-Length，最后 0（不读 body） */
function responseBytes(res: Response | undefined): number {
  if (!res) return 0;
  const raw = res.headers.get(CACHE_BYTES_HEADER) || res.headers.get("Content-Length") || "";
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 读缓存：命中且未过期返回 Response；过期条目顺手删除。
 * 不读 body，命中字节数走自定义头（性能埋点用）。
 */
export async function readLive2dCache(
  cache: Live2dCacheLike | null | undefined,
  url: string,
  now = Date.now(),
): Promise<{ response: Response; bytes: number } | null> {
  if (!cache || !isLive2dCacheableUrl(url)) return null;
  let res: Response | undefined;
  try {
    res = await cache.match(url);
  } catch {
    return null;
  }
  if (!res) return null;
  const cachedAt = Number(res.headers.get(CACHE_STORED_AT_HEADER) || 0);
  if (!isLive2dCacheFresh({ url, bytes: responseBytes(res), cachedAt }, now)) {
    try {
      await cache.delete(url);
    } catch {
      /* 删不掉就等下次淘汰 */
    }
    return null;
  }
  return { response: res, bytes: responseBytes(res) };
}

/**
 * 写缓存：以带元数据的副本入库（不污染调用方手里的 Response）。
 * @returns 入库字节数；不可缓存/写入失败返回 0
 */
export async function writeLive2dCache(
  cache: Live2dCacheLike | null | undefined,
  url: string,
  body: ArrayBuffer,
  contentType: string | null,
  now = Date.now(),
): Promise<number> {
  if (!cache || !isLive2dCacheableUrl(url) || !body || body.byteLength <= 0) return 0;
  try {
    const headers = new Headers();
    headers.set("Content-Type", contentType || "application/octet-stream");
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.set(CACHE_STORED_AT_HEADER, String(now));
    headers.set(CACHE_BYTES_HEADER, String(body.byteLength));
    await cache.put(url, new Response(body, { status: 200, headers }));
    return body.byteLength;
  } catch {
    return 0;
  }
}

/**
 * 按容量预算淘汰缓存：读取每条目的 cached-at/bytes 后统一决策。
 * @returns 删除条目数、释放字节，以及淘汰后剩余的条目数与字节
 */
export async function trimLive2dCache(
  cache: Live2dCacheLike | null | undefined,
  now = Date.now(),
  limits: { maxEntries?: number; maxBytes?: number } = {},
): Promise<{ removed: number; removedBytes: number; entries: number; bytes: number }> {
  if (!cache) return { removed: 0, removedBytes: 0, entries: 0, bytes: 0 };
  let requests: Request[] = [];
  try {
    requests = await cache.keys();
  } catch {
    return { removed: 0, removedBytes: 0, entries: 0, bytes: 0 };
  }
  const entries: Live2dCacheEntry[] = [];
  for (const req of requests) {
    const url = req.url || String(req);
    let bytes = 0;
    let cachedAt = 0;
    try {
      const res = await cache.match(req);
      bytes = responseBytes(res);
      cachedAt = Number(res?.headers.get(CACHE_STORED_AT_HEADER) || 0);
    } catch {
      /* 单条读不到按 0 计入，交给字节预算兜底 */
    }
    entries.push({ url, bytes, cachedAt });
  }
  const targets = selectEvictions(entries, now, limits);
  let removed = 0;
  let removedBytes = 0;
  const byUrl = new Map(entries.map((e) => [e.url, e]));
  for (const url of targets) {
    try {
      if (await cache.delete(url)) {
        removed += 1;
        removedBytes += Math.max(0, byUrl.get(url)?.bytes || 0);
      }
    } catch {
      /* 忽略单条失败 */
    }
  }
  const remain = entries.filter((e) => !targets.includes(e.url));
  return {
    removed,
    removedBytes,
    entries: remain.length,
    bytes: remain.reduce((sum, e) => sum + Math.max(0, e.bytes || 0), 0),
  };
}
