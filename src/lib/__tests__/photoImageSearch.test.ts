import { afterEach, describe, expect, it, vi } from "vitest";

// worker.js 的类型来自 worker.d.ts，这里只用到 default.fetch。
import worker from "../../../worker.js";

// ── 测试替身 ────────────────────────────────────────────────────────────────
// photo 分支走全局 fetch 访问 commons.wikimedia.org / duckduckgo.com，
// 按 host 分发假响应，覆盖上游失败、空结果、正常结果三种情况。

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

interface PhotoBody {
  items: ImageItem[];
  sources: Record<string, string>;
  failures: Record<string, string>;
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

/** Wikimedia generator=search 的正常响应体 */
function wikimediaBody() {
  return {
    batchcomplete: "",
    query: {
      pages: {
        "1": {
          title: "File:Cat 1.jpg",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/1.jpg",
              thumburl: "https://upload.wikimedia.org/1-thumb.jpg",
              width: 1600,
              height: 1200,
              mime: "image/jpeg",
            },
          ],
        },
        "2": {
          // 小图（<400 宽）应被过滤
          title: "File:Too small.png",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/small.png",
              width: 120,
              height: 90,
              mime: "image/png",
            },
          ],
        },
        "3": {
          // SVG 应被过滤
          title: "File:Icon.svg",
          imageinfo: [
            {
              url: "https://upload.wikimedia.org/icon.svg",
              width: 800,
              height: 800,
              mime: "image/svg+xml",
            },
          ],
        },
        "4": {
          // 缺 imageinfo 应被跳过
          title: "File:No info",
        },
      },
    },
  };
}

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

async function callPhoto(
  query = "cat",
  limit = 3,
): Promise<{ status: number; body: PhotoBody }> {
  const req = new Request(
    `${BASE}/api/image/search?q=${encodeURIComponent(query)}&type=photo&limit=${limit}`,
  );
  const res = await worker.fetch(req, {});
  return { status: res.status, body: (await res.json()) as PhotoBody };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── 用例 ────────────────────────────────────────────────────────────────────

describe("/api/image/search?type=photo · 正常结果", () => {
  it("Wikimedia 有结果时返回 items，并用 sources 标明来源状态", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () => jsonRes(wikimediaBody()),
    });

    const { status, body } = await callPhoto("cat", 1);

    expect(status).toBe(200);
    expect(body.sources).toEqual({ wikimedia: "ok", duckduckgo: "skipped" });
    expect(body.failures).toEqual({});
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toEqual({
      title: "File:Cat 1.jpg",
      url: "https://upload.wikimedia.org/1-thumb.jpg",
      thumbnail: "https://upload.wikimedia.org/1-thumb.jpg",
      source: "wikimedia",
      type: "photo",
      width: 1600,
      height: 1200,
      tags: [],
    });
  });

  it("过滤小图 / SVG / 缺 imageinfo 的条目", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () => jsonRes(wikimediaBody()),
      "duckduckgo.com": () => jsonRes({ results: [] }),
    });

    const { body } = await callPhoto("cat", 8);

    expect(body.items).toHaveLength(1);
    expect(body.items[0].title).toBe("File:Cat 1.jpg");
  });

  it("Wikimedia 无结果时用 DuckDuckGo 兜底", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () => jsonRes({ query: { pages: {} } }),
      "duckduckgo.com": () =>
        jsonRes({
          results: [
            {
              title: "cat photo",
              image: "https://img.example.com/cat.jpg",
              thumbnail: "https://img.example.com/cat-thumb.jpg",
              width: 800,
              height: 600,
            },
          ],
        }),
    });

    const { status, body } = await callPhoto("cat", 2);

    expect(status).toBe(200);
    expect(body.sources).toEqual({ wikimedia: "ok", duckduckgo: "ok" });
    expect(body.items[0]).toMatchObject({
      source: "duckduckgo",
      url: "https://img.example.com/cat.jpg",
      thumbnail: "https://img.example.com/cat-thumb.jpg",
    });
  });
});

describe("/api/image/search?type=photo · 空结果", () => {
  it("两路都成功但没有命中时返回 200 空列表（不误报 503）", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () => jsonRes({ query: { pages: {} } }),
      "duckduckgo.com": () => jsonRes({ results: [] }),
    });

    const { status, body } = await callPhoto("no-such-image-xyz", 3);

    expect(status).toBe(200);
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({ wikimedia: "ok", duckduckgo: "ok" });
    expect(body.failures).toEqual({});
    expect(body.error).toBeUndefined();
  });
});

describe("/api/image/search?type=photo · 上游失败", () => {
  it("Wikimedia 403 + DDG 500 时返回 503 + 错误体与 failures 原因", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () => failRes(403),
      "duckduckgo.com": () => failRes(500),
    });

    const { status, body } = await callPhoto("cat", 3);

    expect(status).toBe(503);
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({ wikimedia: "failed", duckduckgo: "failed" });
    expect(body.failures.wikimedia).toBe("http 403");
    expect(body.failures.duckduckgo).toBe("http 500");
    expect(body.error?.code).toBe("photo_sources_unavailable");
    expect(body.error?.message).toContain("暂不可用");
  });

  it("CirrusSearch 首次 too-busy、重试成功时仍返回结果", async () => {
    let calls = 0;
    stubUpstreams({
      "commons.wikimedia.org": () => {
        calls += 1;
        return calls === 1
          ? jsonRes({
              error: {
                code: "cirrussearch-too-busy-error",
                info: "Search is currently too busy. Please try again later.",
              },
            })
          : jsonRes(wikimediaBody());
      },
    });

    const { status, body } = await callPhoto("cat", 1);

    expect(calls).toBe(2);
    expect(status).toBe(200);
    expect(body.sources.wikimedia).toBe("ok");
    expect(body.items).toHaveLength(1);
  });

  it("CirrusSearch 持续 too-busy + DDG 反爬挑战时返回 503 并暴露原因", async () => {
    stubUpstreams({
      "commons.wikimedia.org": () =>
        jsonRes({ error: { code: "cirrussearch-too-busy-error" } }),
      "duckduckgo.com": () => jsonRes({ challenge: { cc: "sre" } }),
    });

    const { status, body } = await callPhoto("cat", 3);

    expect(status).toBe(503);
    expect(body.sources).toEqual({ wikimedia: "failed", duckduckgo: "failed" });
    expect(body.failures.wikimedia).toBe(
      "upstream cirrussearch-too-busy-error",
    );
    // 反爬挑战属于「被拒」，不能被当成「没结果」
    expect(body.failures.duckduckgo).toBe("bot challenge");
  });

  it("网络异常（fetch 抛错）时降级为 503，且不重试（避免双倍超时等待）", async () => {
    const { calls } = stubUpstreams({
      "commons.wikimedia.org": () => {
        throw new Error("network down");
      },
      "duckduckgo.com": () => {
        throw new Error("network down");
      },
    });

    const res = await worker.fetch(
      new Request(`${BASE}/api/image/search?q=cat&type=photo&limit=2`),
      {},
    );
    const body = (await res.json()) as PhotoBody;

    expect(res.status).toBe(503);
    expect(body.failures.wikimedia).toContain("network down");
    expect(body.failures.duckduckgo).toContain("network down");
    // 超时/网络错误不重试：Wikimedia 只被请求一次
    expect(calls.filter((u) => u.includes("commons.wikimedia.org"))).toHaveLength(
      1,
    );
  });
});
