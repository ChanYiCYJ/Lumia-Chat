import { afterEach, describe, expect, it, vi } from "vitest";

// worker.js 是纯 JS（无 .d.ts），tsc 会报 TS7016；这里只用到 default.fetch。
// @ts-expect-error worker.js 没有类型声明，测试按运行时契约断言
import worker from "../../../worker.js";

// ── 测试替身 ────────────────────────────────────────────────────────────────
// worker.js 用全局 fetch 访问上游，按 URL 分发假响应，避免真实出网。

const BASE = "https://lumia.test";

interface ImageItem {
  title: string;
  url: string;
  thumbnail: string;
  source: string;
  type: string;
  width: number;
  height: number;
  tags: string[];
}

interface AnimeBody {
  items: ImageItem[];
  sources: Record<string, string>;
  error?: { code: string; message: string };
}

type Upstream = () => Response | Promise<Response>;

function jsonRes(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function failRes(status = 500): Response {
  return new Response("upstream boom", { status });
}

function requestAnime(query = "hatsune miku", limit = 3): Request {
  return new Request(
    `${BASE}/api/image/search?q=${encodeURIComponent(query)}&type=anime&limit=${limit}`,
  );
}

/** 装一个按 host 分发的 fetch 假实现，并返回调用记录 */
function stubUpstreams(routes: Record<string, Upstream>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const host = new URL(url).host;
    const route = routes[host];
    if (!route) throw new Error("unexpected upstream: " + host);
    return route();
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

async function callAnime(
  env: Record<string, unknown>,
  query = "hatsune miku",
  limit = 3,
): Promise<{ status: number; body: AnimeBody }> {
  const res = await worker.fetch(requestAnime(query, limit), env);
  return { status: res.status, body: (await res.json()) as AnimeBody };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── 用例 ────────────────────────────────────────────────────────────────────

describe("/api/image/search?type=anime · 降级链路", () => {
  it("无 PIXIV_REFRESH_TOKEN 时不请求 Pixiv，直接用 Danbooru", async () => {
    const { calls } = stubUpstreams({
      "danbooru.donmai.us": () =>
        jsonRes([
          {
            file_url: "https://cdn.donmai.us/a.jpg",
            preview_file_url: "https://cdn.donmai.us/a-preview.jpg",
            image_width: 1200,
            image_height: 1600,
            tag_string: "hatsune_miku vocaloid",
            tag_string_character: "hatsune_miku",
          },
        ]),
    });

    const { status, body } = await callAnime({});

    expect(status).toBe(200);
    expect(body.sources.pixiv).toBe("skipped");
    expect(body.sources.danbooru).toBe("ok");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].source).toBe("danbooru");
    expect(calls.some((u) => u.includes("oauth.secure.pixiv.net"))).toBe(false);
    expect(calls.some((u) => u.includes("app-api.pixiv.net"))).toBe(false);
  });

  it("Pixiv 换票失败（401）时降级 Danbooru，仍返回 200 并标记 pixiv=failed", async () => {
    stubUpstreams({
      "oauth.secure.pixiv.net": () => failRes(401),
      "danbooru.donmai.us": () =>
        jsonRes([{ file_url: "https://cdn.donmai.us/b.jpg" }]),
    });

    const { status, body } = await callAnime({ PIXIV_REFRESH_TOKEN: "rt-401" });

    expect(status).toBe(200);
    expect(body.sources.pixiv).toBe("failed");
    expect(body.sources.danbooru).toBe("ok");
    expect(body.items[0].source).toBe("danbooru");
  });

  it("有 token 时 Pixiv 优先，且 pximg 图片改写为 /api/image/raw 代理链接", async () => {
    const { calls } = stubUpstreams({
      "oauth.secure.pixiv.net": () =>
        jsonRes({ response: { access_token: "at-ok", expires_in: 3600 } }),
      "app-api.pixiv.net": () =>
        jsonRes({
          illusts: [
            {
              title: "ミク",
              width: 900,
              height: 1200,
              image_urls: {
                large: "https://i.pximg.net/img/large/1.jpg",
                medium: "https://i.pximg.net/img/medium/1.jpg",
                square_medium: "https://i.pximg.net/img/square/1.jpg",
              },
              tags: [{ name: "hatsune_miku" }, { name: "vocaloid" }],
            },
          ],
        }),
    });

    const { status, body } = await callAnime(
      { PIXIV_REFRESH_TOKEN: "rt-ok" },
      "hatsune miku",
      1,
    );

    expect(status).toBe(200);
    expect(body.sources.pixiv).toBe("ok");
    // limit=1 已由 Pixiv 满足 → 不再打 Danbooru / Safebooru
    expect(body.sources.danbooru).toBe("skipped");
    expect(body.sources.safebooru).toBe("skipped");
    expect(calls.some((u) => u.includes("danbooru.donmai.us"))).toBe(false);

    const item = body.items[0];
    expect(item.source).toBe("pixiv");
    expect(item.url).toBe(
      `${BASE}/api/image/raw?u=${encodeURIComponent("https://i.pximg.net/img/large/1.jpg")}`,
    );
    expect(item.thumbnail).toContain("/api/image/raw?u=");
    expect(item.tags).toEqual(["hatsune_miku", "vocaloid"]);
  });

  it("Pixiv 换票成功但搜索 500 时继续降级，并记录 pixiv=failed", async () => {
    stubUpstreams({
      "oauth.secure.pixiv.net": () =>
        jsonRes({ response: { access_token: "at-500", expires_in: 3600 } }),
      "app-api.pixiv.net": () => failRes(500),
      "danbooru.donmai.us": () =>
        jsonRes([{ file_url: "https://cdn.donmai.us/c.jpg" }]),
    });

    const { status, body } = await callAnime({ PIXIV_REFRESH_TOKEN: "rt-500" });

    expect(status).toBe(200);
    expect(body.sources.pixiv).toBe("failed");
    expect(body.items[0].source).toBe("danbooru");
  });

  it("Danbooru 无结果时继续用 Safebooru 兜底，并拼接绝对地址", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () => jsonRes([]),
      "safebooru.org": () =>
        jsonRes([
          {
            directory: "images/ab",
            image: "cd123.png",
            width: 800,
            height: 600,
            tags: "hatsune_miku",
          },
        ]),
    });

    const { status, body } = await callAnime({}, "miku", 2);

    expect(status).toBe(200);
    expect(body.sources.danbooru).toBe("ok");
    expect(body.sources.safebooru).toBe("ok");
    expect(body.items[0]).toMatchObject({
      url: "https://safebooru.org/images/ab/cd123.png",
      thumbnail: "https://safebooru.org/images/ab/cd123.png",
      source: "safebooru",
      type: "anime",
      width: 800,
      height: 600,
      tags: ["hatsune_miku"],
    });
  });

  it("Safebooru 优先用绝对 file_url / preview_url（实测 dapi json 字段）", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () => jsonRes([]),
      "safebooru.org": () =>
        jsonRes([
          {
            preview_url:
              "https://safebooru.org/thumbnails/4423/thumbnail_3287.jpg",
            file_url: "https://safebooru.org/images/4423/3287.jpeg",
            directory: "4423",
            image: "3287.jpeg",
            width: 2048,
            height: 1450,
            tags: "hatsune_miku vocaloid",
          },
        ]),
    });

    const { body } = await callAnime({}, "miku", 1);

    expect(body.items[0].url).toBe(
      "https://safebooru.org/images/4423/3287.jpeg",
    );
    expect(body.items[0].thumbnail).toBe(
      "https://safebooru.org/thumbnails/4423/thumbnail_3287.jpg",
    );
    expect(body.items[0].width).toBe(2048);
  });

  it("Safebooru 缺 file_url 时用 directory+image 拼出 /images/ 路径", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () => jsonRes([]),
      "safebooru.org": () =>
        jsonRes([{ directory: "4423", image: "abc.png", width: 10, height: 20 }]),
    });

    const { body } = await callAnime({}, "miku", 1);

    expect(body.items[0].url).toBe(
      "https://safebooru.org/images/4423/abc.png",
    );
    expect(body.items[0].thumbnail).toBe(body.items[0].url);
  });

  it("返回结构完整：字段与类型符合前端 ImageResult 约定", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () =>
        jsonRes([
          {
            file_url: "https://cdn.donmai.us/d.jpg",
            preview_file_url: "https://cdn.donmai.us/d-preview.jpg",
            image_width: 1000,
            image_height: 1400,
            tag_string: "a b",
            tag_string_character: "char",
          },
        ]),
    });

    const { body } = await callAnime({}, "miku", 1);

    expect(body.items[0]).toEqual({
      title: "char",
      url: "https://cdn.donmai.us/d.jpg",
      thumbnail: "https://cdn.donmai.us/d-preview.jpg",
      source: "danbooru",
      type: "anime",
      width: 1000,
      height: 1400,
      tags: ["a", "b"],
    });
  });

  it("Danbooru 中无 file_url 的受限 post 被跳过", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () =>
        jsonRes([
          { file_url: null, large_file_url: null },
          { file_url: "https://cdn.donmai.us/e.jpg" },
        ]),
      "safebooru.org": () => jsonRes([]),
    });

    const { status, body } = await callAnime({}, "miku", 2);

    expect(status).toBe(200);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].url).toBe("https://cdn.donmai.us/e.jpg");
  });
});

describe("/api/image/search?type=anime · 上游失败", () => {
  it("无 token 且 Danbooru / Safebooru 都 5xx 时返回 503 + 错误体", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () => failRes(503),
      "safebooru.org": () => failRes(500),
    });

    const res = await worker.fetch(requestAnime(), {});
    const body = (await res.json()) as AnimeBody;

    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(body.items).toEqual([]);
    expect(body.error?.code).toBe("anime_sources_unavailable");
    expect(body.error?.message).toContain("暂不可用");
    expect(body.sources).toEqual({
      pixiv: "skipped",
      danbooru: "failed",
      safebooru: "failed",
    });
  });

  it("三路上游全部抛异常（网络失败）时也只降级为 503，不再 500", async () => {
    const throwing: Record<string, Upstream> = {
      "oauth.secure.pixiv.net": () => {
        throw new Error("network down");
      },
      "danbooru.donmai.us": () => {
        throw new Error("network down");
      },
      "safebooru.org": () => {
        throw new Error("network down");
      },
    };
    stubUpstreams(throwing);

    const res = await worker.fetch(requestAnime(), {
      PIXIV_REFRESH_TOKEN: "rt-timeout",
    });
    const body = (await res.json()) as AnimeBody;

    expect(res.status).toBe(503);
    expect(body.sources.pixiv).toBe("failed");
    expect(body.sources.danbooru).toBe("failed");
    expect(body.sources.safebooru).toBe("failed");
  });

  it("上游可用但确实无结果时返回 200 空列表（不误报 503）", async () => {
    stubUpstreams({
      "danbooru.donmai.us": () => jsonRes([]),
      "safebooru.org": () => jsonRes([]),
    });

    const { status, body } = await callAnime({}, "no-such-character", 2);

    expect(status).toBe(200);
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({
      pixiv: "skipped",
      danbooru: "ok",
      safebooru: "ok",
    });
  });
});
