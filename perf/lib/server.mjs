// 性能基线专用本地服务：
//  - 静态托管 dist（gzip，模拟生产传输）
//  - /api/live2d/* 反代 bestdori（与 vite.config.ts 规则一致，带内存缓存）
//  - POST /mock/v1/chat/completions 可编程 SSE，用于测量「流式首字」
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
  ".asset": "application/octet-stream",
  ".bytes": "application/octet-stream",
  ".mtn": "application/octet-stream",
  ".moc": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".map"]);
const LIVE2D_CACHE_LIMIT = 256 * 1024 * 1024;

/**
 * Node 内置 fetch 不读取 HTTP(S)_PROXY 环境变量；本机/CI 需要代理时用 undici.ProxyAgent。
 * 没有代理或 undici 不可用时退回直连。
 */
async function resolveUpstreamFetch() {
  const proxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (!proxy) return fetch;
  try {
    const { ProxyAgent } = await import("undici");
    const dispatcher = new ProxyAgent(proxy);
    return (url, options = {}) => fetch(url, { ...options, dispatcher });
  } catch {
    return fetch;
  }
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function createMockController() {
  const state = {
    config: {
      firstChunkDelayMs: 250,
      chunkIntervalMs: 24,
      chunks: 120,
      chunkChars: 14,
    },
    requests: [],
    active: null,
    last: null,
  };
  return {
    state,
    configure(patch) {
      state.config = { ...state.config, ...patch };
    },
    reset() {
      state.requests = [];
      state.active = null;
      state.last = null;
    },
  };
}

function mockText(chunkChars, chunks) {
  const sentence =
    "流式性能基线：每一帧都只追加少量文本，用来测量首字延迟、渲染节奏和长任务。";
  let text = "";
  while (text.length < chunkChars * chunks) text += sentence;
  return text.slice(0, chunkChars * chunks);
}

async function handleMock(req, res, mock, url) {
  if (!url.pathname.endsWith("/chat/completions")) {
    sendJson(res, 404, { error: "mock route not found" });
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  let body = {};
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    /* 保持空对象 */
  }
  const cfg = mock.state.config;
  const startedAt = Date.now();
  const record = {
    at: startedAt,
    stream: body.stream === true,
    bodyBytes: raw.length,
    model: body.model || "",
    firstChunkAt: 0,
    lastChunkAt: 0,
    chunksSent: 0,
    bytesSent: 0,
    aborted: false,
    finished: false,
  };
  mock.state.requests.push(record);
  mock.state.active = record;

  if (body.stream !== true) {
    record.firstChunkAt = Date.now();
    record.lastChunkAt = record.firstChunkAt;
    record.finished = true;
    mock.state.active = null;
    mock.state.last = record;
    sendJson(res, 200, {
      id: "mock-cmpl",
      object: "chat.completion",
      model: body.model || "mock",
      choices: [
        { index: 0, message: { role: "assistant", content: "（mock 非流式回复）" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const text = mockText(cfg.chunkChars, cfg.chunks);
  let offset = 0;
  let closed = false;
  res.on("close", () => {
    closed = true;
    if (!record.finished) record.aborted = true;
  });

  const writeChunk = () => {
    if (closed) return;
    const piece = text.slice(offset, offset + cfg.chunkChars);
    offset += cfg.chunkChars;
    if (!piece) return finish();
    const payload = JSON.stringify({
      id: "mock-chunk",
      object: "chat.completion.chunk",
      model: body.model || "mock",
      choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
    });
    res.write(`data: ${payload}\n\n`);
    record.firstChunkAt ||= Date.now();
    record.lastChunkAt = Date.now();
    record.chunksSent++;
    record.bytesSent += Buffer.byteLength(piece);
    if (offset >= text.length) return finish();
    setTimeout(writeChunk, cfg.chunkIntervalMs);
  };

  const finish = () => {
    if (closed || record.finished) return;
    record.finished = true;
    record.lastChunkAt = Date.now();
    res.write("data: [DONE]\n\n");
    res.end();
    mock.state.active = null;
    mock.state.last = record;
  };

  setTimeout(writeChunk, cfg.firstChunkDelayMs);
}

export async function createPerfServer({ distDir, platform = process.platform }) {
  const root = resolve(distDir);
  const gzipCache = new Map();
  const brotliCache = new Map();
  const live2dCache = new Map();
  let live2dCacheBytes = 0;
  const mock = createMockController();
  const proxyStats = { hits: 0, misses: 0, bytes: 0, errors: 0, upstreamMs: [], lastError: "" };
  const fetchUpstream = await resolveUpstreamFetch();

  async function serveStatic(req, res, url) {
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/__perf/blank") {
      const body = "<!doctype html><meta charset=utf-8><title>perf blank</title>";
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }
    if (pathname === "/__perf/health") {
      sendJson(res, 200, { ok: true, platform });
      return;
    }
    if (pathname.endsWith("/")) pathname += "index.html";
    let filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    let info;
    try {
      info = await stat(filePath);
    } catch {
      // 带扩展名的资源缺失必须 404，否则会把 index.html 当 JS/CSS 返回，掩盖构建问题
      if (extname(pathname)) {
        res.writeHead(404).end("not found");
        return;
      }
      // SPA 回退
      filePath = join(root, "index.html");
      info = await stat(filePath).catch(() => null);
      if (!info) {
        res.writeHead(404).end("not found");
        return;
      }
    }
    if (info.isDirectory()) {
      filePath = join(filePath, "index.html");
      info = await stat(filePath).catch(() => null);
      if (!info) {
        res.writeHead(404).end("not found");
        return;
      }
    }
    const ext = extname(filePath).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      Vary: "Accept-Encoding",
    };
    const accepts = String(req.headers["accept-encoding"] || "");
    if (COMPRESSIBLE.has(ext) && accepts.includes("gzip")) {
      let buf = gzipCache.get(filePath);
      if (!buf) {
        buf = gzipSync(await readFile(filePath), { level: 6 });
        gzipCache.set(filePath, buf);
      }
      headers["Content-Encoding"] = "gzip";
      headers["Content-Length"] = buf.length;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : buf);
      return;
    }
    if (COMPRESSIBLE.has(ext) && accepts.includes("br")) {
      let buf = brotliCache.get(filePath);
      if (!buf) {
        buf = brotliCompressSync(await readFile(filePath));
        brotliCache.set(filePath, buf);
      }
      headers["Content-Encoding"] = "br";
      headers["Content-Length"] = buf.length;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : buf);
      return;
    }
    headers["Content-Length"] = info.size;
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    createReadStream(filePath).pipe(res);
  }

  function resolveLive2dTarget(url) {
    if (url.pathname.startsWith("/api/live2d/asset/")) {
      return "https://bestdori.com/assets/" + url.pathname.slice("/api/live2d/asset/".length) + url.search;
    }
    if (url.pathname.startsWith("/api/live2d/api/")) {
      return "https://bestdori.com/api/" + url.pathname.slice("/api/live2d/api/".length) + url.search;
    }
    if (url.pathname === "/api/live2d/proxy") {
      const target = url.searchParams.get("url");
      return target && /^https?:\/\//i.test(target) ? target : null;
    }
    return null;
  }

  async function proxyLive2d(req, res, url) {
    const target = resolveLive2dTarget(url);
    if (!target) {
      sendJson(res, 404, { error: "live2d proxy route not found" });
      return;
    }
    let entry = live2dCache.get(target);
    if (!entry) {
      proxyStats.misses++;
      const started = Date.now();
      try {
        const upstream = await fetchUpstream(target, {
          redirect: "follow",
          headers: { "user-agent": "LumiaChat-PerfProbe/1.0" },
        });
        const body = Buffer.from(await upstream.arrayBuffer());
        proxyStats.upstreamMs.push(Date.now() - started);
        entry = {
          status: upstream.status,
          type: upstream.headers.get("content-type") || "application/octet-stream",
          body,
        };
        if (live2dCacheBytes + body.length <= LIVE2D_CACHE_LIMIT) {
          live2dCache.set(target, entry);
          live2dCacheBytes += body.length;
        }
        proxyStats.bytes += body.length;
      } catch (error) {
        proxyStats.errors++;
        proxyStats.lastError = `${target}: ${error?.message || error}`;
        sendJson(res, 502, { error: proxyStats.lastError });
        return;
      }
    } else {
      proxyStats.hits++;
    }
    res.writeHead(entry.status, {
      "Content-Type": entry.type,
      "Content-Length": entry.body.length,
      "Cache-Control": "public, max-age=3600",
    });
    res.end(req.method === "HEAD" ? undefined : entry.body);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (url.pathname.startsWith("/mock/v1/")) {
        if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
        return await handleMock(req, res, mock, url);
      }
      if (url.pathname.startsWith("/api/live2d/")) {
        return await proxyLive2d(req, res, url);
      }
      return await serveStatic(req, res, url);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: String(error?.message || error) });
      else res.end();
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    server,
    mock,
    proxyStats,
    async close() {
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}
