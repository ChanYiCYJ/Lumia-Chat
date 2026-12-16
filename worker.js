// ===== Lumia 前端 — Cloudflare Workers 适配脚本 =====
// 职责：
//  1. /api/notion/* 代理 Notion API（解决浏览器 CORS）
//  2. /api/deepseek/search 代理 DeepSeek Search API（网页搜索，Key 走请求头）
//     /api/deepseek/fetch  代理 DeepSeek Fetch API（网页正文 → Markdown）
//  3. /api/image/search 图片搜索（Wikimedia / DuckDuckGo / Pixiv / Danbooru / Safebooru）
//  4. /api/image/raw    图片代理（Pixiv i.pximg.net 需要 Referer）
//  5. /api/live2d/asset|api  Live2D 资源反代 → bestdori.com（其无 CORS 头，需同源代理）
//  6. /api/v1/* 与 /static/* 反代到真实后端（API_BACKEND）
//  7. 其余请求交给 Cloudflare Assets 托管 dist 静态资源
//
// 环境变量：
//  - API_BACKEND           后端地址，不带尾部斜杠，例如 https://api.yogofor.top
//  - PIXIV_REFRESH_TOKEN   Pixiv OAuth refresh token（可选；配置后二次元图片优先走 Pixiv，
//                          缺失时自动降级 Danbooru / Safebooru，不报错）
//  - PIXIV_CLIENT_ID / PIXIV_CLIENT_SECRET  Pixiv OAuth 客户端凭据（可选，默认用官方 App 公开常量）
//  - DEEPSEEK_API_KEY      可选；配置后前端可不传 x-deepseek-key（共享部署兜底）
//  - CORS_ALLOWED_ORIGINS  可选；逗号分隔的额外跨源白名单（内置壳源见 src/lib/cors.ts）
//
// 本地预览：npx wrangler dev
// 部署：    npm run deploy:cf   （或 npx wrangler deploy）

// 代理目标/响应类型守卫（src/lib/proxyGuard.ts，带单测）
import {
  IMMUTABLE_CACHE,
  LIVE2D_META_CACHE,
  isProxyableUrl,
  proxyHeaders,
} from "./src/lib/proxyGuard.ts";
// CORS 白名单（src/lib/cors.ts，带单测）：同源不加头，壳协议回显具体 Origin
import { applyCors, preflightHeaders, resolveCors } from "./src/lib/cors.ts";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** 后端 TTS 故障短期熔断（避免每次朗读都白等超时；5 分钟后自动重试） */
let backendTtsDownUntil = 0;

/** 带超时的 fetch（第三方 API 统一限时，避免单个上游拖慢整体请求） */
async function fetchT(url, opts = {}, ms = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 统一 JSON 响应（带 CORS） */
function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/** 统一 CORS 预检响应（自定义请求头会触发 OPTIONS） */
function corsPreflight(allowedHeaders) {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": allowedHeaders,
      "Access-Control-Max-Age": "86400",
    },
  });
}

// ── 二次元图源：Pixiv / Danbooru / Safebooru ────────────────────────────────
// Pixiv app-api 换票需要 OAuth 客户端凭据；这里是 Pixiv 官方 App 的公开常量
// （pixivpy 等开源客户端同款，不是账号凭证），可用 env 覆盖。
// refresh token 只从 Secret 读，绝不写进仓库。
const PIXIV_CLIENT_ID = "MOBrBDS8blbauoSck0Zf";
const PIXIV_CLIENT_SECRET = "lsACyCD94FhDUtGTXi3QzcFE2uU1hqtDaKeqrdwj";

/** Pixiv access token 缓存（同一 Worker 实例内复用，提前 5 分钟过期；按 refresh token 区分） */
let pixivTokenCache = { key: "", token: "", exp: 0 };

/**
 * Pixiv refresh token → access token。
 * 未配置 PIXIV_REFRESH_TOKEN、换票失败、上游异常一律返回 ""：调用方据此降级到
 * Danbooru / Safebooru，保证「没配 token」不会变成 500。
 */
async function pixivToken(env) {
  const refreshToken = ((env && env.PIXIV_REFRESH_TOKEN) || "").trim();
  if (!refreshToken) return "";
  if (
    pixivTokenCache.key === refreshToken &&
    pixivTokenCache.token &&
    Date.now() < pixivTokenCache.exp
  ) {
    return pixivTokenCache.token;
  }
  try {
    const res = await fetchT(
      "https://oauth.secure.pixiv.net/auth/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": UA,
          "App-OS": "ios",
          "App-OS-Version": "13.0",
          "App-Language": "zh-cn",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id:
            String(env.PIXIV_CLIENT_ID || "").trim() || PIXIV_CLIENT_ID,
          client_secret:
            String(env.PIXIV_CLIENT_SECRET || "").trim() || PIXIV_CLIENT_SECRET,
        }).toString(),
      },
      8000,
    );
    if (!res.ok) return "";
    const payload = await res.json();
    const body = (payload && payload.response) || {};
    const token = String(body.access_token || "");
    if (!token) return "";
    const ttl = Number(body.expires_in) || 3600;
    pixivTokenCache = {
      key: refreshToken,
      token,
      exp: Date.now() + Math.max(60, ttl - 300) * 1000,
    };
    return token;
  } catch {
    return "";
  }
}

/**
 * Pixiv 插画搜索（app-api，需 Bearer token）。
 * 返回 { items, ok }：ok=false 表示上游失败（token 失效 / 限流 / 超时）。
 * 图片统一改写成 /api/image/raw 代理链接：i.pximg.net 校验 Referer，直链在浏览器会 403。
 */
async function pixivSearch(token, query, limit, proxyBase) {
  if (!token || limit <= 0) return { items: [], ok: true };
  const toProxy = (raw) => {
    const src = String(raw || "");
    if (!src) return "";
    return /^https?:\/\/i\.pximg\.net\//i.test(src)
      ? (proxyBase || "") + "/api/image/raw?u=" + encodeURIComponent(src)
      : src;
  };
  try {
    const res = await fetchT(
      "https://app-api.pixiv.net/v1/search/illust?word=" +
        encodeURIComponent(query) +
        "&search_target=partial_match_for_tags&sort=date_desc&filter=for_ios",
      {
        headers: {
          Authorization: "Bearer " + token,
          "User-Agent": UA,
          "App-OS": "ios",
          "App-OS-Version": "13.0",
          "App-Language": "zh-cn",
          Accept: "application/json",
        },
      },
      8000,
    );
    if (!res.ok) return { items: [], ok: false };
    const j = await res.json();
    const illusts = Array.isArray(j && j.illusts) ? j.illusts : [];
    const items = [];
    for (const it of illusts) {
      if (items.length >= limit) break;
      const imgs = (it && it.image_urls) || {};
      const url = toProxy(imgs.large || imgs.medium || imgs.square_medium);
      if (!url) continue;
      items.push({
        title: String((it && it.title) || ""),
        url,
        thumbnail:
          toProxy(imgs.medium || imgs.square_medium || imgs.large) || url,
        source: "pixiv",
        type: "anime",
        width: Number(it.width) || 0,
        height: Number(it.height) || 0,
        tags: Array.isArray(it.tags)
          ? it.tags.map((t) => String((t && t.name) || "")).filter(Boolean)
          : [],
      });
    }
    return { items, ok: true };
  } catch {
    return { items: [], ok: false };
  }
}

/** Danbooru 公共 API（无需 key）；返回 { items, ok } */
async function danbooruSearch(query, limit) {
  if (limit <= 0) return { items: [], ok: true };
  try {
    const res = await fetchT(
      "https://danbooru.donmai.us/posts.json?limit=" +
        Math.min(20, limit) +
        "&tags=" +
        encodeURIComponent(query),
      { headers: { Accept: "application/json", "User-Agent": UA } },
      8000,
    );
    if (!res.ok) return { items: [], ok: false };
    const arr = await res.json();
    if (!Array.isArray(arr)) return { items: [], ok: true };
    const items = [];
    for (const p of arr) {
      if (items.length >= limit) break;
      // 受限/已删除的 post 没有 file_url，跳过以免返回 403 死链
      const url = String((p && (p.file_url || p.large_file_url)) || "");
      if (!/^https?:\/\//i.test(url)) continue;
      items.push({
        title: String((p && p.tag_string_character) || ""),
        url,
        thumbnail: String(
          (p && (p.preview_file_url || p.large_file_url)) || url,
        ),
        source: "danbooru",
        type: "anime",
        width: Number(p && p.image_width) || 0,
        height: Number(p && p.image_height) || 0,
        tags: String((p && p.tag_string) || "").split(" ").filter(Boolean),
      });
    }
    return { items, ok: true };
  } catch {
    return { items: [], ok: false };
  }
}

/** Safebooru 公共 API（dapi json，无需 key）；返回 { items, ok } */
async function safebooruSearch(query, limit) {
  if (limit <= 0) return { items: [], ok: true };
  try {
    const res = await fetchT(
      "https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=" +
        Math.min(20, limit) +
        "&tags=" +
        encodeURIComponent(query),
      { headers: { Accept: "application/json", "User-Agent": UA } },
      8000,
    );
    if (!res.ok) return { items: [], ok: false };
    const arr = await res.json();
    if (!Array.isArray(arr)) return { items: [], ok: true };
    const items = [];
    for (const p of arr) {
      if (items.length >= limit) break;
      // 实测 dapi&json=1 会直接给绝对 file_url / preview_url；缺失时才用 directory+image 拼
      const abs = String((p && p.file_url) || "");
      const image = String((p && p.image) || "");
      const dir = String((p && p.directory) || "")
        .replace(/^\/+|\/+$/g, "")
        .replace(/^images\/?/, "");
      let url = "";
      if (/^https?:\/\//i.test(abs)) url = abs;
      else if (/^https?:\/\//i.test(image)) url = image;
      else if (image) {
        url = "https://safebooru.org/images/" + (dir ? dir + "/" : "") + image;
      }
      if (!url) continue;
      const preview = String((p && p.preview_url) || "");
      items.push({
        title: "",
        url,
        thumbnail: /^https?:\/\//i.test(preview) ? preview : url,
        source: "safebooru",
        type: "anime",
        width: Number(p && p.width) || 0,
        height: Number(p && p.height) || 0,
        tags: String((p && p.tags) || "").split(" ").filter(Boolean),
      });
    }
    return { items, ok: true };
  } catch {
    return { items: [], ok: false };
  }
}

// ── 普通图源：Wikimedia Commons / DuckDuckGo ────────────────────────────────
// Wikimedia 的 CirrusSearch 高峰会返回 HTTP 200 + { error: { code:
// "cirrussearch-too-busy-error" } }（限流信息在响应体里，状态码仍是 200），
// 旧实现把这种响应当成「没搜到图」静默返回空列表；这里短退避重试一次。
// UA 带项目地址，符合 Wikimedia 的 User-Agent 政策（描述性标识）。
const WIKI_UA =
  "LumiaChat/1.0 (https://lumia.yogofor.top; image search proxy; +https://github.com/ChanYiCYJ/lumia-chat)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wikimedia Commons 图片搜索；返回 { items, ok, reason? } */
async function wikimediaSearch(query, limit, type) {
  if (limit <= 0) return { items: [], ok: true };
  const target =
    "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=" +
    encodeURIComponent(query) +
    "&gsrnamespace=6&gsrlimit=" +
    Math.min(30, limit * 3) +
    "&prop=imageinfo&iiprop=url%7Csize%7Cmime&iiurlwidth=640&format=json&origin=*";
  let reason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    // 只有「已收到响应且属于限流/繁忙」才值得重试；网络超时重试只会白等一个超时周期
    let retryable = false;
    try {
      const res = await fetchT(
        target,
        { headers: { Accept: "application/json", "User-Agent": WIKI_UA } },
        8000,
      );
      if (!res.ok) {
        reason = "http " + res.status;
        retryable = res.status === 429 || res.status >= 500;
      } else {
        const j = await res.json();
        if (j && j.error) {
          // 限流/后端繁忙藏在 200 响应体的 error 字段里，必须显式识别
          reason = "upstream " + (j.error.code || "error");
          retryable = /too-busy|ratelimit|rate limit|timeout|busy/i.test(
            String(j.error.code || j.error.info || ""),
          );
        } else {
          const pages = (j && j.query && j.query.pages) || {};
          const items = [];
          for (const p of Object.values(pages)) {
            if (items.length >= limit) break;
            const ii = (p.imageinfo && p.imageinfo[0]) || {};
            if (!ii.url) continue;
            if (ii.mime && ii.mime.startsWith("image/svg")) continue;
            if ((ii.width || 0) < 400) continue;
            items.push({
              title: p.title || "",
              url: ii.thumburl || ii.url,
              thumbnail: ii.thumburl || ii.url,
              source: "wikimedia",
              type,
              width: ii.width || 0,
              height: ii.height || 0,
              tags: [],
            });
          }
          return { items, ok: true };
        }
      }
    } catch (e) {
      reason = String((e && e.message) || e);
    }
    if (!retryable) break;
    await sleep(150);
  }
  return { items: [], ok: false, reason };
}

/** DuckDuckGo i.js 图片搜索（无 key；数据中心 IP 会被反爬挑战）；返回 { items, ok, reason? } */
async function duckduckgoSearch(query, limit, type) {
  if (limit <= 0) return { items: [], ok: true };
  try {
    const res = await fetchT(
      "https://duckduckgo.com/i.js?o=json&q=" +
        encodeURIComponent(query) +
        "&f=,,,&p=1&s=0",
      {
        headers: {
          Accept: "application/json",
          "User-Agent": UA,
          Referer: "https://duckduckgo.com/",
        },
      },
      8000,
    );
    if (!res.ok) return { items: [], ok: false, reason: "http " + res.status };
    const j = await res.json();
    // DDG 对数据中心出口返回 {"challenge":{...}} 而不是结果，属于被拒而非无结果
    if (j && j.challenge) return { items: [], ok: false, reason: "bot challenge" };
    const results = Array.isArray(j && j.results) ? j.results : [];
    const items = [];
    for (const r of results) {
      if (items.length >= limit) break;
      if (!r.image || r.image.startsWith("data:")) continue;
      items.push({
        title: r.title || "",
        url: r.image,
        thumbnail: r.thumbnail || r.image,
        source: "duckduckgo",
        type,
        width: r.width || 0,
        height: r.height || 0,
        tags: [],
      });
    }
    return { items, ok: true };
  } catch (e) {
    return { items: [], ok: false, reason: String((e && e.message) || e) };
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const backend = (env.API_BACKEND || "").trim().replace(/\/+$/, "");

    // ── 1) DeepSeek 搜索 / 抓取代理：/api/deepseek/{search,fetch} → api.deepseek.com ──
    // 前端把 DeepSeek API Key 放 x-deepseek-key 头（避免进 URL/日志）；
    // api.deepseek.com 未放行浏览器 CORS，必须由服务端转发并补 CORS 头。
    if (
      pathname === "/api/deepseek/search" ||
      pathname === "/api/deepseek/fetch"
    ) {
      if (request.method === "OPTIONS")
        return corsPreflight("Content-Type, x-deepseek-key");
      if (request.method !== "POST")
        return jsonRes({ error: { message: "Method Not Allowed" } }, 405);

      const isFetch = pathname.endsWith("/fetch");
      // Key 优先请求头（多用户各自 Key），回落 Worker Secret（共享部署）
      const key =
        (request.headers.get("x-deepseek-key") || "").trim() ||
        (env.DEEPSEEK_API_KEY || "").trim();
      if (!key)
        return jsonRes(
          {
            error: {
              message: "Missing DeepSeek API key",
              code: "missing_key",
            },
          },
          401,
        );

      // 请求体解析后重建，过滤未知字段（上游本身也会忽略未知字段）
      let bodyText = "";
      try {
        const parsed = JSON.parse((await request.text()) || "{}");
        bodyText = JSON.stringify(
          isFetch ? { url: String(parsed.url || "") } : parsed,
        );
      } catch {
        return jsonRes({ error: { message: "Invalid JSON body" } }, 400);
      }

      try {
        const res = await fetchT(
          "https://api.deepseek.com/v1/tools/" + (isFetch ? "fetch" : "search"),
          {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: bodyText,
          },
          isFetch ? 15000 : 20000,
        );
        // 上游状态码与错误体原样透传（401/402/429 等前端可精确提示）
        const text = await res.text();
        return new Response(text, {
          status: res.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      } catch (e) {
        return jsonRes(
          { error: { message: String((e && e.message) || e) } },
          502,
        );
      }
    }

    // ── 2.5) Notion 代理：/api/notion/* → api.notion.com（解决浏览器 CORS）──
    // 前端把 Notion Integration Token 放 x-notion-token 头（避免进 URL/日志），
    // 本代理服务端转发（Notion API 无 CORS 头，浏览器直连必被拦），返回时补 CORS。
    if (pathname.startsWith("/api/notion/")) {
      // 预检（自定义头触发 OPTIONS）：放行 CORS
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, x-notion-token",
            "Access-Control-Max-Age": "86400",
          },
        });
      }
      const rest = pathname.slice("/api/notion/".length);
      const token = request.headers.get("x-notion-token") || "";
      if (!token)
        return new Response(JSON.stringify({ error: "Missing Notion token" }), {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      const method = request.method;
      const hasBody =
        method === "POST" || method === "PATCH" || method === "PUT";
      const bodyText = hasBody ? await request.text() : undefined;
      try {
        const res = await fetchT(
          "https://api.notion.com/v1/" + rest + url.search,
          {
            method,
            headers: {
              Authorization: "Bearer " + token,
              "Notion-Version": "2022-06-28",
              "Content-Type": "application/json",
            },
            // 请求体必须在 fetch init 顶层（不在 headers 里），否则 POST body 不转发
            ...(bodyText !== undefined ? { body: bodyText } : {}),
          },
          12000,
        );
        const text = await res.text();
        return new Response(text, {
          status: res.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      } catch (e) {
        return new Response(
          JSON.stringify({ error: String((e && e.message) || e) }),
          {
            status: 502,
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            },
          },
        );
      }
    }

    // ── 2.6) TTS 代理：/api/tts?text=&voice= ────────────────────────────────
    // 前端朗读需要「同源 + 带 CORS」的音频（Web Audio 读波形驱动 Live2D 口型），
    // 而免费第三方 TTS 都不带 CORS 头 → 统一由本 Worker 转发。
    // 音源优先级：自有后端 edge-tts（音色最好）→ 有道 dictvoice → Google translate_tts，
    // 后两者免 key；任一路失败自动降级，保证「有声音」。
    if (pathname === "/api/tts") {
      if (request.method === "OPTIONS") return corsPreflight("Content-Type");
      const text = (url.searchParams.get("text") || "").trim().slice(0, 2000);
      const voice = url.searchParams.get("voice") || "zh-CN-XiaoxiaoNeural";
      if (!text) return jsonRes({ error: "Missing text" }, 400);
      const isZh = /[\u4e00-\u9fff]/.test(text);

      const audioRes = (buf, from) =>
        new Response(buf, {
          status: 200,
          headers: {
            "Content-Type": "audio/mpeg",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=86400",
            "X-TTS-Source": from,
          },
        });

      // 1) 自有后端 edge-tts（未配置 API_BACKEND / 故障熔断中 → 自动跳过）
      if (backend && Date.now() > backendTtsDownUntil) {
        try {
          const r = await fetchT(
            backend +
              "/api/v1/tts?text=" +
              encodeURIComponent(text) +
              "&voice=" +
              encodeURIComponent(voice),
            { headers: { Accept: "audio/mpeg" } },
            8000,
          );
          if (r.ok) {
            const b = await r.arrayBuffer();
            if (b.byteLength > 512) return audioRes(b, "backend");
          }
          backendTtsDownUntil = Date.now() + 5 * 60 * 1000;
        } catch {
          backendTtsDownUntil = Date.now() + 5 * 60 * 1000;
        }
      }

      // 2) 免费音源并发竞速（有道 dictvoice / Google translate_tts，均免 key）
      //    任一路先成功即返回，避免串行等待把首次合成拖到 5s+
      const tryFetchAudio = async (u, from) => {
        const r = await fetchT(
          u,
          { headers: { Accept: "audio/mpeg", "User-Agent": UA } },
          8000,
        );
        if (!r.ok) throw new Error(from + " http " + r.status);
        const b = await r.arrayBuffer();
        if (b.byteLength <= 512) throw new Error(from + " empty");
        return { b, from };
      };
      const youdaoUrl =
        "https://dict.youdao.com/dictvoice?audio=" +
        encodeURIComponent(text.slice(0, 500)) +
        "&le=" +
        (isZh ? "zh" : "en");
      const googleUrl =
        "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=" +
        (isZh ? "zh-CN" : "en") +
        "&q=" +
        encodeURIComponent(text.slice(0, 200));
      try {
        const first = await Promise.any([
          tryFetchAudio(youdaoUrl, "youdao"),
          tryFetchAudio(googleUrl, "google"),
        ]);
        return audioRes(first.b, first.from);
      } catch {
        return jsonRes({ error: "TTS 暂不可用（后端与备用音源均失败）" }, 502);
      }
    }

    // ── 2) 网页正文抓取已改由 DeepSeek Fetch API 承担（/api/deepseek/fetch）──

    // ── 2.5) 图片搜索代理：/api/image/search → Wikimedia Commons + DuckDuckGo i.js ──
    if (pathname === "/api/image/search") {
      const query = url.searchParams.get("q") || "";
      const limit = parseInt(url.searchParams.get("limit") || "8", 10);
      const type = url.searchParams.get("type") || "photo";
      if (!query) return new Response("Missing q parameter", { status: 400 });
      const json = (data, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      const out = [];
      const seen = new Set();
      const push = (r) => {
        if (r && r.url && !seen.has(r.url)) {
          seen.add(r.url);
          out.push(r);
        }
      };

      // ── 二次元（anime）：Pixiv（有 token 时）→ Danbooru → Safebooru ──
      // 逐个降级，任何单源失败都只记 sources 状态、不抛错；若三路无一成功且确实
      // 有上游失败，则返回 503 + 错误体，避免前端把「上游全挂」当成「没有这张图」。
      if (type === "anime") {
        const sources = {
          pixiv: "skipped",
          danbooru: "skipped",
          safebooru: "skipped",
        };
        const token = await pixivToken(env);
        if (token) {
          const pix = await pixivSearch(token, query, limit, url.origin);
          sources.pixiv = pix.ok ? "ok" : "failed";
          for (const r of pix.items) push(r);
        } else if (String((env && env.PIXIV_REFRESH_TOKEN) || "").trim()) {
          // 配了 refresh token 但换票失败（过期/被吊销/上游异常）：标 failed 便于排查
          sources.pixiv = "failed";
        }
        if (out.length < limit) {
          const dan = await danbooruSearch(query, limit - out.length);
          sources.danbooru = dan.ok ? "ok" : "failed";
          for (const r of dan.items) push(r);
        }
        if (out.length < limit) {
          const safe = await safebooruSearch(query, limit - out.length);
          sources.safebooru = safe.ok ? "ok" : "failed";
          for (const r of safe.items) push(r);
        }
        const statuses = Object.values(sources);
        if (
          !out.length &&
          !statuses.includes("ok") &&
          statuses.includes("failed")
        ) {
          return json(
            {
              items: [],
              sources,
              error: {
                code: "anime_sources_unavailable",
                message:
                  "二次元图源暂不可用（Pixiv / Danbooru / Safebooru 均失败），请稍后重试",
              },
            },
            503,
          );
        }
        return json({ items: out, sources });
      }

      // ── 普通图（photo/product）：Wikimedia Commons → DuckDuckGo 兜底 ──
      // 两路都记录 sources / failures：上游限流、反爬挑战、真的没结果要能区分，
      // 不再用空 catch 把真实错误吞成「没搜到图」。
      const sources = { wikimedia: "skipped", duckduckgo: "skipped" };
      const failures = {};
      const wm = await wikimediaSearch(query, limit, type);
      sources.wikimedia = wm.ok ? "ok" : "failed";
      if (!wm.ok) failures.wikimedia = wm.reason;
      for (const r of wm.items) push(r);
      if (out.length < limit) {
        const ddg = await duckduckgoSearch(query, limit - out.length, type);
        sources.duckduckgo = ddg.ok ? "ok" : "failed";
        if (!ddg.ok) failures.duckduckgo = ddg.reason;
        for (const r of ddg.items) push(r);
      }
      const statuses = Object.values(sources);
      if (
        !out.length &&
        !statuses.includes("ok") &&
        statuses.includes("failed")
      ) {
        return json(
          {
            items: [],
            sources,
            failures,
            error: {
              code: "photo_sources_unavailable",
              message:
                "图片源暂不可用（Wikimedia / DuckDuckGo 均失败），请稍后重试",
            },
          },
          503,
        );
      }
      return json({ items: out, sources, failures });
    }

    // ── 2.6) 图片代理：/api/image/raw?u=...（Pixiv i.pximg.net 需 Referer）──
    if (pathname === "/api/image/raw") {
      const imgPath = url.searchParams.get("u") || "";
      const target = /^https?:\/\//i.test(imgPath)
        ? imgPath
        : "https://i.pximg.net/" + imgPath.replace(/^\/+/, "");
      if (!imgPath) return new Response("Missing u parameter", { status: 400 });
      if (!isProxyableUrl(target))
        return new Response("Blocked proxy target", { status: 400 });
      try {
        const res = await fetch(target, {
          headers: {
            Referer: "https://www.pixiv.net/",
            "User-Agent": UA,
          },
          redirect: "follow",
        });
        if (!res.ok)
          return new Response("Image fetch failed: " + res.status, {
            status: 502,
          });
        const headers = proxyHeaders(
          res.headers.get("content-type"),
          "image/jpeg",
        );
        if (!headers)
          return new Response("Unsupported content type", { status: 415 });
        return new Response(res.body, { headers });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    // ── 2.7) Live2D 资源反代：/api/live2d/asset/* → bestdori.com/assets/* 、/api/live2d/api/* → bestdori.com/api/* ──
    // bestdori 不返回 CORS 头，浏览器无法跨域直连加载 Live2D 模型，必须经此同源代理。
    // 边缘缓存（P1-5）：asset 下的贴图/moc/动作/物理在 bestdori 上内容不变 → `immutable` 长缓存，
    // 用 Cache API 在边缘留存，命中时 0 次回源（省一次跨洋 RTT，bestdori 抖动时也能出图）；
    // api 下的 buildData/model.json 可能随版本变化 → 1 小时缓存。
    if (
      pathname.startsWith("/api/live2d/asset/") ||
      pathname.startsWith("/api/live2d/api/")
    ) {
      const isApi = pathname.startsWith("/api/live2d/api/");
      const rest = pathname.replace(
        isApi ? /^\/api\/live2d\/api\// : /^\/api\/live2d\/asset\//,
        "",
      );
      const base = isApi
        ? "https://bestdori.com/api"
        : "https://bestdori.com/assets";
      const target = base + "/" + rest + url.search;
      const cacheControl = isApi ? LIVE2D_META_CACHE : IMMUTABLE_CACHE;
      const cache =
        request.method === "GET" && typeof caches !== "undefined"
          ? caches.default
          : null;
      const cacheKey = cache ? new Request(url.toString(), { method: "GET" }) : null;
      if (cache && cacheKey) {
        try {
          const hit = await cache.match(cacheKey);
          if (hit) return hit;
        } catch {
          /* 边缘缓存不可用时直接回源 */
        }
      }
      try {
        const res = await fetch(target, {
          headers: {
            "User-Agent": UA,
            Accept: "*/*",
          },
          redirect: "follow",
        });
        if (!res.ok)
          return new Response("Live2D fetch failed: " + res.status, {
            status: 502,
          });
        const headers = proxyHeaders(
          res.headers.get("content-type"),
          "application/octet-stream",
          cacheControl,
        );
        if (!headers)
          return new Response("Unsupported content type", { status: 415 });
        const out = new Response(res.body, {
          headers: { ...headers, "X-L2D-Cache": "miss" },
        });
        if (cache && cacheKey) {
          try {
            // 写边缘缓存不阻塞响应（cache.put 需要独立 Response 副本）
            const put = cache.put(cacheKey, out.clone());
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
            else await put;
          } catch {
            /* 写缓存失败不影响响应 */
          }
        }
        return out;
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), {
          status: 502,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    // ── 2.8) Live2D 通用代理：/api/live2d/proxy?url=... → 任意 URL（第三方模型导入用）──
    // 第三方 Live2D model.json 通常无 CORS 头，浏览器需经此同源代理拉取模型/贴图/动作。
    if (pathname.startsWith("/api/live2d/proxy")) {
      const target = url.searchParams.get("url") || "";
      if (!isProxyableUrl(target)) {
        return new Response("bad proxy url", { status: 400 });
      }
      try {
        const res = await fetch(target, {
          headers: {
            "User-Agent": UA,
            Accept: "*/*",
          },
          redirect: "follow",
        });
        if (!res.ok)
          return new Response("proxy fetch failed: " + res.status, {
            status: 502,
          });
        const headers = proxyHeaders(
          res.headers.get("content-type"),
          "application/octet-stream",
        );
        if (!headers)
          return new Response("Unsupported content type", { status: 415 });
        return new Response(res.body, { headers });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    // ── 3) API / 静态资源反代到后端 ──
    // CORS：Web 部署同源 → 不加任何头（行为不变）；桌面/移动壳（tauri://localhost、
    // capacitor://localhost…）跨源 → 按白名单回显 Origin，否则 WebView 读不到响应体；
    // 白名单外的 Origin 直接 403 且不转发。白名单 = src/lib/cors.ts 内置壳源 +
    // 环境变量 CORS_ALLOWED_ORIGINS（逗号分隔，可选追加）。
    if (pathname.startsWith("/api/") || pathname.startsWith("/static/")) {
      const cors = resolveCors(
        request.headers.get("Origin"),
        url.origin,
        env.CORS_ALLOWED_ORIGINS,
      );
      if (cors.kind === "denied") {
        return new Response(
          JSON.stringify({ error: { message: "Origin not allowed" } }),
          {
            status: 403,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          },
        );
      }
      if (!backend) {
        const msg = "API_BACKEND not configured";
        if (cors.kind !== "allowed")
          return new Response(msg, { status: 502 });
        return new Response(msg, {
          status: 502,
          headers: applyCors(new Headers(), cors.origin),
        });
      }
      // 预检：仅白名单内的跨源请求需要，直接答复，不转发到后端
      if (request.method === "OPTIONS" && cors.kind === "allowed") {
        return new Response(null, {
          status: 204,
          headers: preflightHeaders(
            cors.origin,
            request.headers.get("Access-Control-Request-Headers"),
          ),
        });
      }
      const target = backend + pathname + url.search;
      const headers = new Headers(request.headers);
      headers.set("Host", new URL(backend).host);
      const upstream = await fetch(target, {
        method: request.method,
        headers,
        body: ["GET", "HEAD"].includes(request.method)
          ? undefined
          : request.body,
        redirect: "follow",
      });
      if (cors.kind !== "allowed") return upstream;
      // 回传响应补 CORS（上游自带的 ACAO 会被白名单值覆盖）
      // 204/205/304 属「无响应体状态」，重建时必须传 null，否则 Response 构造抛错
      const noBody =
        upstream.body === null || [204, 205, 304].includes(upstream.status);
      return new Response(noBody ? null : upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: applyCors(new Headers(upstream.headers), cors.origin),
      });
    }

    // ── 4) 静态资源 / SPA 回退 ──
    // 实测口径（wrangler dev + workerd 4.118.0）：wrangler.jsonc 的
    // run_worker_first 目前只匹配 `/api/*` 与 `/static/*`，因此 `/`、`/chat` 等
    // HTML 请求由 Asset 层直接返回，响应头是 `Cache-Control: public, max-age=0,
    // must-revalidate` + ETag（浏览器每次回源校验，部署后 ETag 变化即取新 HTML）。
    // 下面这段 no-store 只在 Worker 接管 HTML 时生效（例如把 run_worker_first 改成
    // true）。改配置前请先用 `curl -sI <URL> | grep -i cache-control` 确认线上实际头。
    const res = await env.ASSETS.fetch(request);
    const ctype = res.headers.get("content-type") || "";
    if (ctype.includes("text/html")) {
      const headers = new Headers(res.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("CDN-Cache-Control", "no-store");
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  },
};
