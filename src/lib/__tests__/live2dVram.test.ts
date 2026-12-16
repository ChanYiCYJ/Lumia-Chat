// Live2D 贴图显存回收单测（切角色 VRAM 增量 ≤ 8MB 的核心逻辑）
import { describe, expect, it } from "vitest";
import { estimateTextureBytes, releaseTextures } from "../live2dVram";

function fakePixi() {
  const cache: Record<string, unknown> = {};
  const destroyed: string[] = [];
  const PIXI = {
    utils: { TextureCache: cache },
    Texture: {
      removeFromCache: (key: string) => {
        delete cache[key];
      },
    },
  };
  const makeTexture = (url: string, w = 1024, h = 1024) => {
    const tex = {
      destroyed: false,
      width: w,
      height: h,
      baseTexture: {
        destroyed: false,
        width: w,
        height: h,
        realWidth: w,
        realHeight: h,
        resource: { url },
      },
      destroy(destroyBase?: boolean) {
        tex.destroyed = true;
        destroyed.push(`${url}${destroyBase ? "+base" : ""}`);
      },
    };
    return tex;
  };
  return { PIXI, cache, makeTexture, destroyed };
}

describe("live2dVram", () => {
  it("按 baseTexture 去重估算贴图显存", () => {
    const { PIXI, cache, makeTexture } = fakePixi();
    const a = makeTexture("https://x/a.png");
    const b = makeTexture("https://x/b.png", 512, 512);
    cache["https://x/a.png"] = a;
    cache["https://x/a.png#frame"] = { ...a, destroyed: false }; // 共享 baseTexture
    cache["https://x/b.png"] = b;
    const r = estimateTextureBytes(PIXI);
    expect(r.count).toBe(2);
    expect(r.bytes).toBe(1024 * 1024 * 4 + 512 * 512 * 4);
  });

  it("releaseTextures 先摘缓存再销毁，并从缓存移除 key", () => {
    const { PIXI, cache, makeTexture, destroyed } = fakePixi();
    cache["https://x/a.png"] = makeTexture("https://x/a.png");
    const r = releaseTextures(PIXI, ["https://x/a.png"]);
    expect(r.freed).toBe(1);
    expect(r.freedBytes).toBe(1024 * 1024 * 4);
    expect(cache["https://x/a.png"]).toBeUndefined();
    expect(destroyed).toEqual(["https://x/a.png+base"]);
  });

  it("跳过当前模型仍在使用的贴图（keepUrls）", () => {
    const { PIXI, cache, makeTexture, destroyed } = fakePixi();
    cache["https://x/a.png"] = makeTexture("https://x/a.png");
    const r = releaseTextures(PIXI, ["https://x/a.png"], ["https://x/a.png"]);
    expect(r.freed).toBe(0);
    expect(r.skipped).toBe(1);
    expect(cache["https://x/a.png"]).toBeDefined();
    expect(destroyed).toEqual([]);
  });

  it("缓存 key 被规范化时按 resource.url 反查并回收", () => {
    const { PIXI, cache, makeTexture } = fakePixi();
    const tex = makeTexture("https://x/a.png");
    cache["https://x/a.png?v=2"] = tex;
    const r = releaseTextures(PIXI, ["https://x/a.png"]);
    expect(r.freed).toBe(1);
    expect(Object.keys(cache)).toHaveLength(0);
  });

  it("缺失/已销毁的贴图安全跳过", () => {
    const { PIXI, cache, makeTexture } = fakePixi();
    const dead = makeTexture("https://x/dead.png");
    dead.destroyed = true;
    cache["https://x/dead.png"] = dead;
    // 不存在的 URL 先跳过；已销毁贴图仍会摘除缓存引用，避免残留坏纹理
    const r = releaseTextures(PIXI, ["https://x/none.png", "https://x/dead.png"]);
    expect(r.freed).toBe(1);
    expect(r.skipped).toBe(1);
    expect(cache["https://x/dead.png"]).toBeUndefined();
    // 二次释放幂等：缓存已无该 key，不再计入 freed
    expect(releaseTextures(PIXI, ["https://x/dead.png"]).freed).toBe(0);
  });

  it("无 PIXI（未初始化引擎）时安全返回", () => {
    expect(() => releaseTextures(null, ["https://x/a.png"])).not.toThrow();
    expect(estimateTextureBytes(null).bytes).toBe(0);
  });
});
