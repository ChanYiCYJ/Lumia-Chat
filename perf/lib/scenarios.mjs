// 五个测量场景：启动、长列表、流式首字、Live2D 帧率；bundle 由 bundle.mjs 单独处理。
import {
  INIT_SCRIPT,
  diffMarks,
  frameStats,
  longTaskStats,
  round,
  snapshot,
  waitForMark,
} from "./measure.mjs";
import { newPage } from "./browser.mjs";

const PAGE_ID = 1;
const SESSION_KEY = `kimo_chat_sessions_${PAGE_ID}`;
const AGENT_STATE_KEY = `kimo_ai_agent_state_${PAGE_ID}`;

const VIEWPORT = { width: 1440, height: 900, deviceScaleFactor: 1 };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseSeeds(origin) {
  return {
    [`kimo_chat_consent_${PAGE_ID}`]: "1",
    [`kimo_ai_local_${PAGE_ID}`]: JSON.stringify({
      endpoint: `${origin}/mock/v1`,
      apiKey: "perf-key",
      model: "mock-stream",
      prompt: "",
    }),
    kimo_ai_agent_native_tools: "0",
    kimo_ai_net_mode: "auto",
    kimo_ai_search_speed: "standard",
    kimo_live2d_on: "0",
    kimo_ai_tts_on: "0",
    kimo_ai_sidebar_collapsed: "1",
    kimo_ai_fontsize: "base",
  };
}

function live2dSeeds(origin) {
  return {
    ...baseSeeds(origin),
    kimo_live2d_on: "1",
    kimo_live2d_model: "001_casual",
    // 避免 role 模式在启动时自动联网搜索/调用模型生成角色档案，污染帧率测量
    kimo_live2d_persona_mode: "prompt",
    [AGENT_STATE_KEY]: JSON.stringify({ open: true, tab: "live2d", url: "", edit: "" }),
  };
}

function markdownMessage(index, role) {
  if (role === "user") {
    return `第 ${index} 条：帮我对比一下流式渲染与虚拟列表在高频更新下的表现，重点看首字延迟和掉帧。`;
  }
  return [
    `### 第 ${index} 条回复`,
    "",
    "先给结论：**首字延迟**主要由网络与首帧渲染决定，长列表卡顿则来自一次性挂载过多 Markdown 节点。",
    "",
    `- 列表项 ${index}-1：渲染成本与 DOM 节点数近似线性`,
    `- 列表项 ${index}-2：代码块高亮是主要开销之一`,
    `- 列表项 ${index}-3：滚动时避免重复布局`,
    "",
    "```ts",
    `const index = ${index};`,
    "const cheap = index % 2 === 0 ? 'even' : 'odd';",
    "```",
    "",
    "| 指标 | 目标 | 说明 |",
    "| --- | --- | --- |",
    `| 首字 | < 200ms | 第 ${index} 条 |`,
    "| 帧率 | ≥ 55fps | 滚动/角色 |",
    "",
    "> 这段文本用于制造接近真实回复的 Markdown 结构，包含标题、列表、代码块、表格与引用。",
  ].join("\n");
}

function sessionPayload(count) {
  const messages = [];
  for (let i = 0; i < count; i++) {
    messages.push({
      id: `perf-msg-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: markdownMessage(i, i % 2 === 0 ? "user" : "assistant"),
    });
  }
  return JSON.stringify([
    {
      id: "perf-session",
      title: "性能基线会话",
      messages,
      createdAt: Date.now(),
    },
  ]);
}

async function applySeeds(page, seeds) {
  await page.evaluate(`(() => {
    localStorage.clear();
    const seeds = ${JSON.stringify(seeds)};
    for (const [key, value] of Object.entries(seeds)) localStorage.setItem(key, value);
    return Object.keys(seeds).length;
  })()`);
}

async function openApp(browser, server, seeds) {
  const contextId = await browser.newContext();
  const page = await newPage(browser, contextId, { initScript: INIT_SCRIPT, viewport: VIEWPORT });
  await page.goto(`${server.origin}/__perf/blank`);
  await applySeeds(page, seeds);
  await page.goto(`${server.origin}/`, { timeout: 40_000 });
  return { contextId, page };
}

async function closeApp(browser, contextId, page) {
  await page?.close().catch(() => {});
  if (contextId) await browser.disposeContext(contextId);
}

function networkSummary(page) {
  const byType = {};
  let totalBytes = 0;
  let totalRequests = 0;
  for (const finished of page.network.finished) {
    const info = page.network.requests.get(finished.requestId);
    const type = info?.type || "Other";
    const bytes = finished.encodedDataLength || 0;
    byType[type] = byType[type] || { requests: 0, bytes: 0 };
    byType[type].requests++;
    byType[type].bytes += bytes;
    totalBytes += bytes;
    totalRequests++;
  }
  return {
    requests: totalRequests,
    encodedBytes: totalBytes,
    encodedKb: round(totalBytes / 1024, 1),
    byType: Object.fromEntries(
      Object.entries(byType).map(([key, value]) => [
        key,
        { requests: value.requests, kb: round(value.bytes / 1024, 1) },
      ]),
    ),
  };
}

async function perfMetrics(page) {
  const { metrics } = await page.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

async function heap(page) {
  try {
    const usage = await page.send("Runtime.getHeapUsage");
    return {
      usedBytes: usage.usedSize,
      totalBytes: usage.totalSize,
      usedMb: round(usage.usedSize / 1024 / 1024, 1),
    };
  } catch {
    return null;
  }
}

function startupMetrics(snap, perf, net, idleFrames) {
  const marks = snap.marks || {};
  const paints = snap.paints || [];
  const fcp = paints.find((p) => p.name === "first-contentful-paint")?.start;
  const lcpEntry = (snap.lcp || []).reduce(
    (best, item) => (item.start > (best?.start || 0) ? item : best),
    null,
  );
  const interactive = marks.interactive || marks.composerReady || 0;
  const longTasks = longTaskStats(snap.longTasks, 0, interactive);
  const tbt = round(
    (snap.longTasks || [])
      .filter((t) => t.start <= interactive)
      .reduce((sum, t) => sum + Math.max(0, t.duration - 50), 0),
    1,
  );
  return {
    ttfbMs: round(snap.nav?.responseStart || 0, 1),
    fcpMs: round(fcp || 0, 1),
    lcpMs: round(lcpEntry?.start || 0, 1),
    domContentLoadedMs: round(snap.nav?.domContentLoaded || 0, 1),
    loadMs: round(snap.nav?.load || 0, 1),
    rootMountedMs: round(marks.rootMounted || 0, 1),
    composerReadyMs: round(marks.composerReady || 0, 1),
    interactiveMs: round(interactive, 1),
    installToInteractive: diffMarks(marks, "rootMounted", "interactive"),
    longTasks,
    totalBlockingTimeMs: tbt,
    cls: round(snap.cls || 0, 3),
    domNodes: snap.domNodes,
    heapMb: perf?.heap?.usedMb ?? null,
    jsHeapUsedMb: round((perf?.metrics?.JSHeapUsedSize || 0) / 1024 / 1024, 1),
    network: net,
    idleFps: idleFrames?.fps || 0,
    visibility: snap.visibility,
    dpr: snap.dpr,
    cores: snap.cores,
  };
}

export async function measureStartup(browser, server, { runLabel = "" } = {}) {
  const { contextId, page } = await openApp(browser, server, baseSeeds(server.origin));
  try {
    await waitForMark(page, "interactive", 40_000);
    await sleep(800);
    const snap = await snapshot(page);
    const metrics = await perfMetrics(page);
    const heapUsage = await heap(page);
    const idle = await page.evaluate("window.__lumiaPerf.sampleFrames(1200)", { awaitPromise: true });
    return {
      label: runLabel,
      ...startupMetrics(snap, { metrics, heap: heapUsage }, networkSummary(page), frameStats(idle.samples)),
    };
  } finally {
    await closeApp(browser, contextId, page);
  }
}

export async function measureLongList(browser, server, count, { runLabel = "" } = {}) {
  const seeds = { ...baseSeeds(server.origin), [SESSION_KEY]: sessionPayload(count) };
  const { contextId, page } = await openApp(browser, server, seeds);
  try {
    await waitForMark(page, "interactive", 45_000);
    // Markdown 管线按需加载：等待助手消息真正渲染为 Markdown，再做 DOM/滚动测量
    if (count > 0) {
      const expected = Math.ceil(count / 2);
      await page.waitForFunction(
        `document.querySelectorAll(".chat-md").length >= ${expected} && document.querySelectorAll("[data-md-pending]").length === 0`,
        { timeout: 30_000, interval: 30 },
      );
      await sleep(150);
    } else {
      await sleep(300);
    }
    const contentReadyMs = count > 0 ? await page.evaluate("performance.now()") : null;
    const markdownAssets = await page.evaluate(`performance.getEntriesByType("resource")
      .filter((r) => r.name.includes("FusionMarkdown") || /\\/assets\\/lib-/.test(r.name))
      .map((r) => ({ start: r.startTime, end: r.responseEnd }))`);
    const snap = await snapshot(page);
    const metrics = await perfMetrics(page);
    const heapUsage = await heap(page);
    let scroll = { found: false, frames: [] };
    if (count >= 50) {
      scroll = await page.evaluate("window.__lumiaPerf.scrollTest(1500)", { awaitPromise: true });
    }
    return {
      label: runLabel,
      messages: count,
      interactiveMs: round(snap.marks.interactive || 0, 1),
      contentReadyMs: contentReadyMs == null ? null : round(contentReadyMs, 1),
      markdownAssetEndMs: markdownAssets.length
        ? round(Math.max(...markdownAssets.map((r) => r.end)), 1)
        : null,
      composerReadyMs: round(snap.marks.composerReady || 0, 1),
      fcpMs: round(snap.paints.find((p) => p.name === "first-contentful-paint")?.start || 0, 1),
      longTasks: longTaskStats(
        snap.longTasks,
        0,
        contentReadyMs ?? snap.marks.interactive ?? Infinity,
      ),
      domNodes: snap.domNodes,
      messageNodes: snap.messageNodes,
      jsHeapUsedMb: round((metrics.JSHeapUsedSize || 0) / 1024 / 1024, 1),
      heapMb: heapUsage?.usedMb ?? null,
      scrollFound: !!scroll.found,
      scroll: scroll.found ? frameStats(scroll.samples) : null,
      scrollHeight: scroll.scrollHeight || 0,
    };
  } finally {
    await closeApp(browser, contextId, page);
  }
}

async function waitUntil(fn, timeout = 10_000, interval = 25) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(interval);
  }
  throw new Error("等待本地服务状态超时");
}

export async function measureStreaming(browser, server, variant, { runLabel = "" } = {}) {
  const { contextId, page } = await openApp(browser, server, baseSeeds(server.origin));
  try {
    await waitForMark(page, "interactive", 40_000);
    server.mock.configure({
      firstChunkDelayMs: variant.firstChunkDelayMs,
      chunkIntervalMs: variant.chunkIntervalMs,
      chunks: variant.chunks,
      chunkChars: variant.chunkChars,
    });
    server.mock.reset();
    const beforeMetrics = await perfMetrics(page);

    const sendInfo = await page.evaluate(
      `(async () => {
        const P = window.__lumiaPerf;
        P.armFirstToken();
        const ta = document.querySelector("textarea");
        if (!ta) throw new Error("找不到输入框");
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        setter.call(ta, "你好");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.focus();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const sendEpoch = Date.now();
        P.marks.sendAt = performance.now();
        const button = ta.nextElementSibling;
        if (!button) throw new Error("找不到发送按钮");
        button.click();
        return { sendAt: P.marks.sendAt, sendEpoch };
      })()`,
      { awaitPromise: true },
    );

    await waitUntil(() => server.mock.state.requests.length > 0, 10_000);
    const record = server.mock.state.requests[0];
    await page.waitForFunction("window.__lumiaPerf.marks.firstTokenVisible != null", {
      timeout: 20_000,
      interval: 16,
    });
    await waitUntil(() => record.finished || record.aborted, 30_000);
    await page.waitForFunction(
      `!document.querySelector(".stream-caret") && (() => { const t = document.querySelector("textarea"); return t && !t.disabled; })()`,
      { timeout: 20_000, interval: 50 },
    );
    await page.evaluate("window.__lumiaPerf.marks.streamEnd = performance.now()");
    await sleep(100);

    const snap = await snapshot(page);
    const afterMetrics = await perfMetrics(page);
    const marks = snap.marks;
    const firstTokenMs = round((marks.firstTokenVisible || marks.sendAt) - marks.sendAt, 1);
    const streamEnd = marks.streamEnd || marks.lastUpdateAt || marks.firstTokenVisible;
    const firstTokenEpoch = sendInfo.sendEpoch + firstTokenMs;
    const frames = (await page.evaluate("window.__lumiaPerf.frames.slice()")).filter(
      (ts) => ts >= marks.sendAt && ts <= streamEnd,
    );
    const taskDeltaMs = round(((afterMetrics.TaskDuration || 0) - (beforeMetrics.TaskDuration || 0)) * 1000, 1);
    const scriptDeltaMs = round(((afterMetrics.ScriptDuration || 0) - (beforeMetrics.ScriptDuration || 0)) * 1000, 1);

    return {
      label: runLabel,
      variant: variant.name,
      config: {
        firstChunkDelayMs: variant.firstChunkDelayMs,
        chunkIntervalMs: variant.chunkIntervalMs,
        chunks: variant.chunks,
        chunkChars: variant.chunkChars,
      },
      firstTokenMs,
      serverFirstChunkMs: record.firstChunkAt - record.at,
      requestDelayMs: record.at - sendInfo.sendEpoch,
      clientRenderAfterChunkMs: round(firstTokenEpoch - record.firstChunkAt, 1),
      streamDurationMs: round(streamEnd - marks.sendAt, 1),
      chunksSent: record.chunksSent,
      chunksReceivedBytes: record.bytesSent,
      mockAborted: !!record.aborted,
      messageNodes: snap.messageNodes,
      lastMessageTextLength: snap.lastMessageTextLength,
      streamDomMutations: snap.streamUpdates,
      frames: frameStats(frames),
      longTasks: longTaskStats(snap.longTasks, marks.sendAt, streamEnd),
      mainThreadTaskMs: taskDeltaMs,
      scriptMs: scriptDeltaMs,
    };
  } finally {
    await closeApp(browser, contextId, page);
  }
}

async function processCpu(browser) {
  try {
    const { processInfo } = await browser.cdp.send("SystemInfo.getProcessInfo");
    const map = {};
    for (const proc of processInfo || []) {
      const key = String(proc.type || "other").toLowerCase();
      map[key] = (map[key] || 0) + (proc.cpuTime || 0);
    }
    return map;
  } catch {
    return {};
  }
}

function cpuDelta(before, after, wallMs) {
  const result = {};
  for (const type of ["browser", "renderer", "gpu"]) {
    const delta = (after[type] || 0) - (before[type] || 0);
    result[`${type}CpuPct`] = round((delta * 1000 * 100) / wallMs, 1);
  }
  return result;
}

async function waitForLive2dReady(page) {
  await waitForMark(page, "canvasReady", 45_000);
  // 加载遮罩里的 TypeWriter 文本是逐字出现的，不能匹配完整中文；用静态行 "$ loading" 判断遮罩存在
  await page.waitForFunction(
    `!document.body.innerText.includes("$ loading") && !document.body.innerText.includes("加载失败")`,
    { timeout: 45_000, interval: 150 },
  );
  // 等 idle 动作/表情等后续资源也稳定下来，避免在模型只加载一半时采样
  const started = Date.now();
  let lastCount = -1;
  let stableSince = Date.now();
  while (Date.now() - started < 20_000) {
    const count = await page.evaluate(
      `performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/live2d/")).length`,
    );
    if (count !== lastCount) {
      lastCount = count;
      stableSince = Date.now();
    } else if (Date.now() - stableSince > 700) {
      break;
    }
    await sleep(100);
  }
  await sleep(1500);
  const errorText = await page.evaluate(
    `document.body.innerText.includes("加载失败") ? document.body.innerText.slice(-300) : ""`,
  );
  if (errorText) throw new Error(`Live2D 加载失败: ${errorText}`);
  return lastCount;
}

export async function measureLive2d(browser, server, { runLabel = "" } = {}) {
  const { contextId, page } = await openApp(browser, server, live2dSeeds(server.origin));
  try {
    await waitForMark(page, "composerReady", 40_000);
    await waitForLive2dReady(page);

    const snap = await snapshot(page);
    const resources = await page.evaluate(`performance.getEntriesByType("resource")
      .filter((r) => r.name.includes("/api/live2d/"))
      .map((r) => ({ name: r.name, start: r.startTime, end: r.responseEnd, bytes: r.transferSize || r.encodedBodySize || 0 }))`);
    const lastAssetEnd = resources.reduce((max, r) => Math.max(max, r.end || 0), 0);

    const m0 = await perfMetrics(page);
    const cpu0 = await processCpu(browser);
    const wallStart = Date.now();
    const sampled = await page.evaluate("window.__lumiaPerf.sampleFrames(3000)", { awaitPromise: true });
    const wallMs = Date.now() - wallStart;
    const m1 = await perfMetrics(page);
    const cpu1 = await processCpu(browser);

    const fps = frameStats(sampled.samples);
    return {
      label: runLabel,
      canvasReadyMs: round(snap.marks.canvasReady || 0, 1),
      composerReadyMs: round(snap.marks.composerReady || 0, 1),
      lastLive2dAssetMs: round(lastAssetEnd, 1),
      live2dRequests: resources.length,
      live2dTransferKb: round(resources.reduce((sum, r) => sum + (r.bytes || 0), 0) / 1024, 1),
      canvas: snap.canvas,
      ...fps,
      ...cpuDelta(cpu0, cpu1, wallMs),
      mainThreadTaskMs: round(((m1.TaskDuration || 0) - (m0.TaskDuration || 0)) * 1000, 1),
      scriptMs: round(((m1.ScriptDuration || 0) - (m0.ScriptDuration || 0)) * 1000, 1),
      domNodes: snap.domNodes,
      jsHeapUsedMb: round((m1.JSHeapUsedSize || 0) / 1024 / 1024, 1),
      proxy: {
        misses: server.proxyStats.misses,
        hits: server.proxyStats.hits,
        errors: server.proxyStats.errors,
      },
      visibility: snap.visibility,
      dpr: snap.dpr,
    };
  } finally {
    await closeApp(browser, contextId, page);
  }
}

/** 预热 Live2D 代理缓存，避免首个测量 run 混合真实外网抖动 */
export async function prewarmLive2d(browser, server, log = console.log) {
  const { contextId, page } = await openApp(browser, server, live2dSeeds(server.origin));
  try {
    await waitForLive2dReady(page);
    log("[live2d] 预热完成（代理缓存与浏览器上下文均丢弃）");
  } finally {
    await closeApp(browser, contextId, page);
  }
}
