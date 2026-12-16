import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../../worker.js";
import type { WorkerEnv } from "../../../worker.js";

const SITE = "https://lumia.example.com";
const BACKEND = "https://api.example.com";

function makeEnv(extra: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    API_BACKEND: BACKEND,
    ASSETS: { fetch: vi.fn(async () => new Response("asset")) },
    ...extra,
  };
}

/** 驱动 worker 的 /api 透传分支并记录后端请求 */
async function callWorker(
  path: string,
  init: RequestInit = {},
  env: WorkerEnv = makeEnv(),
  upstreamHeaders: Record<string, string> = { Vary: "Accept-Encoding" },
) {
  const upstream = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json", ...upstreamHeaders },
      }),
  );
  vi.stubGlobal("fetch", upstream);
  const res = await worker.fetch(new Request(SITE + path, init), env);
  return { res, upstream };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker /api 透传 — Web 同源行为", () => {
  it("forwards same-origin requests unchanged, without any CORS header", async () => {
    const { res, upstream } = await callWorker("/api/v1/ping?x=1", {
      headers: { Origin: SITE, Authorization: "Bearer t" },
    });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0][0]).toBe(BACKEND + "/api/v1/ping?x=1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Vary")).toBe("Accept-Encoding");
  });

  it("keeps server-to-server calls (no Origin) untouched", async () => {
    const { res } = await callWorker("/api/v1/ping");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("passes upstream CORS headers through untouched (no worker-side change)", async () => {
    const { res } = await callWorker(
      "/api/v1/ping",
      { headers: { Origin: SITE } },
      makeEnv(),
      { "Access-Control-Allow-Origin": "*", Vary: "Accept-Encoding" },
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Vary")).toBe("Accept-Encoding");
  });
});

describe("worker /api 透传 — 桌面 / Capacitor 跨源", () => {
  it("echoes tauri://localhost on the proxied response", async () => {
    const { res } = await callWorker("/api/v1/ping", {
      headers: { Origin: "tauri://localhost" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "tauri://localhost",
    );
    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("overrides an upstream wildcard with the whitelisted origin", async () => {
    const { res } = await callWorker(
      "/api/v1/ping",
      { headers: { Origin: "tauri://localhost" } },
      makeEnv(),
      { "Access-Control-Allow-Origin": "*" },
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "tauri://localhost",
    );
  });

  it("keeps bodyless 204 (e.g. DELETE) responses valid while adding CORS", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const res = await worker.fetch(
      new Request(SITE + "/api/v1/notes/1", {
        method: "DELETE",
        headers: { Origin: "tauri://localhost" },
      }),
      makeEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "tauri://localhost",
    );
  });

  it("covers capacitor://localhost and /static/* assets", async () => {
    const { res } = await callWorker("/static/a.png", {
      headers: { Origin: "capacitor://localhost" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "capacitor://localhost",
    );
    expect(res.status).toBe(200);
  });

  it("answers OPTIONS preflight without touching the backend", async () => {
    const { res, upstream } = await callWorker("/api/v1/ping", {
      method: "OPTIONS",
      headers: {
        Origin: "http://tauri.localhost",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type",
      },
    });
    expect(upstream).not.toHaveBeenCalled();
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://tauri.localhost",
    );
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe(
      "authorization, content-type",
    );
    expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
  });

  it("honours CORS_ALLOWED_ORIGINS as an extra whitelist", async () => {
    const env = makeEnv({ CORS_ALLOWED_ORIGINS: "https://desk.example.com" });
    const { res } = await callWorker(
      "/api/v1/ping",
      { headers: { Origin: "https://desk.example.com" } },
      env,
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://desk.example.com",
    );
  });
});

describe("worker /api 透传 — 拒绝路径", () => {
  it("rejects unknown origins with 403 and no CORS header", async () => {
    const { res, upstream } = await callWorker("/api/v1/ping", {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(upstream).not.toHaveBeenCalled();
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await res.json()).toMatchObject({
      error: { message: "Origin not allowed" },
    });
  });

  it("rejects opaque Origin: null", async () => {
    const { res } = await callWorker("/api/v1/ping", {
      headers: { Origin: "null" },
    });
    expect(res.status).toBe(403);
  });

  it("rejects unknown origin even for preflight", async () => {
    const { res, upstream } = await callWorker("/api/v1/ping", {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example.com",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(upstream).not.toHaveBeenCalled();
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
