// ===== Live2D 显存/贴图回收（P0-3）=====
// 背景：pixi-live2d-display 通过 Texture.fromURL() 取贴图，pixi 以 URL 为 key 缓存到
// TextureCache。切角色时旧模型 destroy({texture:false}) 只销毁显示对象，贴图仍留在缓存里
// → 每切换一个新角色 +4~8MB VRAM（实测 10 个角色 40MB，见 docs/live2d-audit-round1.md）。
//
// 这里提供两个纯函数（PIXI 以参数注入，便于单测）：
//   estimateTextureBytes(PIXI)             —— 贴图显存估算（去重 baseTexture）
//   releaseTextures(PIXI, urls, keepUrls)  —— 按 URL 精确回收：先从缓存摘除再销毁，避免
//                                             「缓存里留 destroyed 纹理 → 再次 Texture.from 拿到坏纹理」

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
