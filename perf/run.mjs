#!/usr/bin/env node
// LumiaChat 性能基线入口：
//   node perf/run.mjs --out perf/baseline.json
//   node perf/run.mjs --compare perf/baseline.json
//   node perf/run.mjs --only bundle
// 仅使用 Node 内置能力 + 本机 Chrome，不改业务代码；CI 默认只告警不阻塞。
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { buildBundle } from "./lib/bundle.mjs";
import { launchBrowser } from "./lib/browser.mjs";
import { createPerfServer } from "./lib/server.mjs";
import {
  measureLive2d,
  measureLongList,
  measureStartup,
  measureStreaming,
  prewarmLive2d,
} from "./lib/scenarios.mjs";
import { summarize } from "./lib/stats.mjs";
import { BUDGETS, evaluateBudgets, formatBudgetValue } from "./lib/budgets.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const VIEWPORT = { width: 1440, height: 900, deviceScaleFactor: 1 };
const ALL_SECTIONS = ["bundle", "startup", "longlist", "streaming", "live2d"];

function parseArgs(argv) {
  const args = {
    only: null,
    runs: 0,
    label: "baseline",
    out: "",
    compare: "",
    skipBuild: false,
    headful: false,
    failOnBudget: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    const [flag, inline] = item.includes("=") ? item.split(/=(.*)/s) : [item, undefined];
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === "--only") args.only = value().split(",").map((s) => s.trim()).filter(Boolean);
    else if (flag === "--runs") args.runs = Number(value());
    else if (flag === "--label") args.label = value();
    else if (flag === "--out") args.out = value();
    else if (flag === "--compare") args.compare = value();
    else if (flag === "--skip-build") args.skipBuild = true;
    else if (flag === "--headful") args.headful = true;
    else if (flag === "--fail-on-budget") args.failOnBudget = true;
    else if (flag === "--help" || flag === "-h") {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }
  if (!args.only) args.only = ALL_SECTIONS.slice();
  return args;
}

function printHelp() {
  console.log(`用法: node perf/run.mjs [选项]

  --out <file>        生成基线并写入（例：perf/baseline.json）
  --compare <file>    与已保存基线对比（不写文件）
  --only <sections>   仅跑指定场景，逗号分隔：bundle,startup,longlist,streaming,live2d
  --runs <n>          覆盖每个场景的重复次数（默认 startup=5，其余=3）
  --label <name>      基线标签（默认 baseline）
  --skip-build        复用现有 dist（默认每次用相同配置重新构建）
  --headful           显示浏览器窗口（调试用，结果不可作为基线）
  --fail-on-budget    预算超限时以非零码退出（CI 默认不启用）

建议：
  npm run perf:baseline
  npm run perf:compare
`);
}

function gitInfo() {
  try {
    const run = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
    return {
      branch: run(["branch", "--show-current"]) || "(detached)",
      commit: run(["rev-parse", "--short", "HEAD"]),
      subject: run(["log", "-1", "--pretty=%s"]),
      dirty: Boolean(run(["status", "--porcelain"])),
    };
  } catch {
    return { branch: null, commit: null, subject: null, dirty: null };
  }
}

function envInfo(browser, headful = false) {
  const cpu = os.cpus()[0];
  return {
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpu: cpu?.model || "unknown",
    cores: os.cpus().length,
    memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    chrome: browser?.version?.Browser || null,
    headless: !headful,
    viewport: `${VIEWPORT.width}x${VIEWPORT.height}@${VIEWPORT.deviceScaleFactor}x`,
    locale: "zh-CN",
    timezone: "Asia/Shanghai",
    externalFonts: "blocked (fonts.googleapis.com / fonts.gstatic.com)",
    live2dAssets: "bestdori via local proxy, in-memory cache prewarmed",
    note: "headless Chrome + SwiftShader 软件渲染；GPU 绝对帧率不代表 Windows WebView2，仅用于同口径回归。",
  };
}

function summarizeRuns(runs) {
  if (!runs.length) return null;
  const first = runs[0];
  if (typeof first === "number") return summarize(runs);
  if (typeof first === "string" || typeof first === "boolean" || first == null) return first;
  if (Array.isArray(first)) {
    return first.map((_, index) => summarizeRuns(runs.map((run) => run?.[index])));
  }
  const keys = new Set();
  for (const run of runs) {
    if (run && typeof run === "object") for (const key of Object.keys(run)) keys.add(key);
  }
  const result = {};
  for (const key of keys) {
    const values = runs.map((run) => (run && typeof run === "object" ? run[key] : undefined));
    const nonNull = values.filter((v) => v != null);
    const numbers = nonNull.filter((v) => typeof v === "number");
    if (numbers.length === nonNull.length && numbers.length > 0) result[key] = summarize(numbers);
    else if (
      nonNull.length > 0 &&
      nonNull.every((v) => typeof v === "object" && !Array.isArray(v))
    ) {
      result[key] = summarizeRuns(nonNull);
    } else {
      result[key] = values[0] ?? null;
    }
  }
  return result;
}

function medianOf(summary) {
  return summary && typeof summary === "object" && "median" in summary ? summary.median : summary;
}

function metricIndex(metrics) {
  const index = {};
  if (metrics.bundle) {
    index["bundle.critical.js.gzipBytes"] = metrics.bundle.critical.js.gzipBytes;
    index["bundle.critical.total.gzipBytes"] = metrics.bundle.critical.total.gzipBytes;
  }
  if (metrics.startup) {
    const s = metrics.startup.summary;
    index["startup.interactiveMs"] = medianOf(s.interactiveMs);
    index["startup.totalBlockingTimeMs"] = medianOf(s.totalBlockingTimeMs);
    index["startup.fcpMs"] = medianOf(s.fcpMs);
    index["startup.lcpMs"] = medianOf(s.lcpMs);
    index["startup.idleFps"] = medianOf(s.idleFps);
  }
  for (const item of metrics.longList || []) {
    const s = item.summary;
    index[`longList.${item.messages}.interactiveMs`] = medianOf(s.interactiveMs);
    index[`longList.${item.messages}.contentReadyMs`] = medianOf(s.contentReadyMs);
    index[`longList.${item.messages}.fcpMs`] = medianOf(s.fcpMs);
    index[`longList.${item.messages}.domNodes`] = medianOf(s.domNodes);
    if (s.scroll) index[`longList.${item.messages}.scroll.fps`] = medianOf(s.scroll.fps);
  }
  for (const item of metrics.streaming || []) {
    const s = item.summary;
    index[`streaming.${item.variant}.firstTokenMs`] = medianOf(s.firstTokenMs);
    index[`streaming.${item.variant}.clientRenderAfterChunkMs`] = medianOf(s.clientRenderAfterChunkMs);
    index[`streaming.${item.variant}.streamDurationMs`] = medianOf(s.streamDurationMs);
    index[`streaming.${item.variant}.frames.fps`] = medianOf(s.frames?.fps);
  }
  if (metrics.live2d) {
    index["live2d.fps"] = medianOf(metrics.live2d.summary.fps);
    index["live2d.gpuCpuPct"] = medianOf(metrics.live2d.summary.gpuCpuPct);
    index["live2d.canvasReadyMs"] = medianOf(metrics.live2d.summary.canvasReadyMs);
  }
  return index;
}

function pad(text, width, align = "left") {
  const value = String(text);
  return align === "right" ? value.padStart(width) : value.padEnd(width);
}

function formatValue(key, value) {
  const unit = BUDGETS[key]?.unit;
  return formatBudgetValue(value, unit);
}

function printBudgetTable(results) {
  console.log("\n预算检查（本地 headless 口径，仅作回归护栏）");
  console.log(
    `${pad("指标", 30)} ${pad("当前", 14, "right")} ${pad("预算", 14, "right")}  ${pad("结果", 6)}`,
  );
  for (const item of results) {
    const status = item.ok == null ? "SKIP" : item.ok ? "PASS" : "FAIL";
    const budgetText =
      item.mode === "max"
        ? `≤ ${formatBudgetValue(item.budget, item.unit)}`
        : `≥ ${formatBudgetValue(item.budget, item.unit)}`;
    console.log(
      `${pad(item.label, 30)} ${pad(formatBudgetValue(item.value, item.unit), 14, "right")} ${pad(budgetText, 14, "right")}  ${pad(status, 6)}`,
    );
  }
}

function printBundle(bundle) {
  console.log("\n首屏 bundle");
  const rows = bundle.critical.files.map((file) => [
    file.file,
    `${(file.rawBytes / 1024).toFixed(1)} KB`,
    `${(file.gzipBytes / 1024).toFixed(1)} KB`,
    `${(file.brotliBytes / 1024).toFixed(1)} KB`,
  ]);
  rows.push([
    "合计",
    `${(bundle.critical.total.rawBytes / 1024).toFixed(1)} KB`,
    `${(bundle.critical.total.gzipBytes / 1024).toFixed(1)} KB`,
    `${(bundle.critical.total.brotliBytes / 1024).toFixed(1)} KB`,
  ]);
  for (const [file, raw, gzip, br] of rows) {
    console.log(`  ${pad(file, 44)} ${pad(raw, 11, "right")} ${pad(gzip, 11, "right")} ${pad(br, 11, "right")}`);
  }
  console.log("\n首屏模块体积 Top 10（未压缩，来自 generateBundle.renderedLength）");
  for (const mod of bundle.topInitialModules.slice(0, 10)) {
    console.log(`  ${pad(mod.name, 60)} ${(mod.bytes / 1024).toFixed(1)} KB`);
  }
  console.log("\n最大的 chunk Top 8");
  for (const chunk of bundle.chunks.slice(0, 8)) {
    console.log(
      `  ${pad(chunk.file, 40)} ${pad(`${(chunk.rawBytes / 1024).toFixed(1)} KB`, 12, "right")} ${chunk.initial ? "initial" : "lazy"}`,
    );
  }
}

function printStartup(summary) {
  console.log("\n启动（空会话，Live2D 关闭）");
  const rows = [
    ["FCP", summary.fcpMs],
    ["LCP", summary.lcpMs],
    ["DOMContentLoaded", summary.domContentLoadedMs],
    ["load", summary.loadMs],
    ["root 挂载", summary.rootMountedMs],
    ["输入框可用", summary.composerReadyMs],
    ["可交互", summary.interactiveMs],
    ["TBT", summary.totalBlockingTimeMs],
    ["长任务总时长", summary.longTasks?.totalMs],
    ["空闲帧率", summary.idleFps],
    ["首屏传输", summary.network?.encodedKb],
    ["JS 堆", summary.jsHeapUsedMb],
  ];
  for (const [label, stat] of rows) {
    if (!stat) continue;
    const unit = label === "空闲帧率" ? "fps" : label === "首屏传输" ? "KB" : label === "JS 堆" ? "MB" : "ms";
    console.log(`  ${pad(label, 18)} ${pad(`${stat.median} ${unit}`, 14, "right")}  p95 ${stat.p95} / max ${stat.max}`);
  }
}

function printLongList(items) {
  console.log("\n长列表（Markdown 消息全量挂载）");
  for (const item of items) {
    const s = item.summary;
    const scroll = s.scroll ? `${s.scroll.fps.median} fps / p95 帧 ${s.scroll.p95FrameMs.median}ms` : "未测";
    console.log(
      `  ${pad(`messages=${item.messages}`, 16)} 可交互 ${pad(`${s.interactiveMs.median} ms`, 10, "right")}  Markdown ${pad(`${s.contentReadyMs?.median ?? "-"} ms`, 10, "right")}  资源 ${pad(`${s.markdownAssetEndMs?.median ?? "-"} ms`, 9, "right")}  DOM ${pad(s.domNodes.median, 7, "right")}  滚动 ${scroll}`,
    );
    if (s.longTasks) console.log(`  ${pad("", 16)} 长任务 ${s.longTasks.count.median} 个 / ${s.longTasks.totalMs.median} ms`);
  }
}

function printStreaming(items) {
  console.log("\n流式首字");
  for (const item of items) {
    const s = item.summary;
    console.log(
      `  ${pad(item.variant, 8)} 首字 ${pad(`${s.firstTokenMs.median} ms`, 10, "right")}  客户端渲染 ${pad(`${s.clientRenderAfterChunkMs.median} ms`, 9, "right")}  流时长 ${pad(`${s.streamDurationMs.median} ms`, 9, "right")}  帧率 ${s.frames?.fps.median ?? "n/a"} fps`,
    );
    console.log(
      `  ${pad("", 8)} 长任务 ${s.longTasks.count.median} 个 / ${s.longTasks.totalMs.median} ms，主线程 ${s.mainThreadTaskMs.median} ms，chunk ${s.chunksSent.median} 个`,
    );
  }
}

function printLive2d(summary) {
  console.log("\nLive2D");
  console.log(
    `  帧率 ${summary.fps.median} fps（p95 帧 ${summary.p95FrameMs.median} ms），GPU CPU ${summary.gpuCpuPct.median}%，渲染进程 CPU ${summary.rendererCpuPct.median}%`,
  );
  console.log(
    `  canvas 就绪 ${summary.canvasReadyMs.median} ms，资源 ${summary.live2dRequests.median} 个 / ${summary.live2dTransferKb.median} KB，主线程 ${summary.mainThreadTaskMs.median} ms`,
  );
}

async function loadBaseline(file) {
  const text = await readFile(resolve(ROOT, file), "utf8");
  return JSON.parse(text);
}

function compareIndexes(baselineIndex, currentIndex) {
  const rows = [];
  for (const key of Object.keys(BUDGETS)) {
    const base = baselineIndex[key];
    const current = currentIndex[key];
    if (!Number.isFinite(base) || !Number.isFinite(current)) continue;
    const delta = current - base;
    const pct = base === 0 ? 0 : (delta / base) * 100;
    rows.push({ key, label: BUDGETS[key].label, base, current, delta, pct, unit: BUDGETS[key].unit });
  }
  return rows;
}

function printCompare(rows, budgetResults) {
  console.log("\n与基线对比（负数 = 改善）");
  console.log(
    `${pad("指标", 30)} ${pad("基线", 12, "right")} ${pad("当前", 12, "right")} ${pad("变化", 12, "right")} ${pad("预算", 6)}`,
  );
  for (const row of rows) {
    const status = budgetResults.find((b) => b.metric === row.key);
    const mark = status?.ok == null ? "" : status.ok ? "PASS" : "FAIL";
    const deltaText = `${row.delta >= 0 ? "+" : ""}${formatBudgetValue(row.delta, row.unit)} (${row.pct >= 0 ? "+" : ""}${row.pct.toFixed(1)}%)`;
    console.log(
      `${pad(row.label, 30)} ${pad(formatValue(row.key, row.base), 12, "right")} ${pad(formatValue(row.key, row.current), 12, "right")} ${pad(deltaText, 24, "right")} ${pad(mark, 6)}`,
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const only = new Set(args.only);
  for (const section of only) {
    if (!ALL_SECTIONS.includes(section)) throw new Error(`未知场景: ${section}`);
  }
  const wantsBrowser = [...only].some((s) => s !== "bundle");
  const runsFor = (section) => (args.runs > 0 ? args.runs : section === "startup" ? 5 : 3);

  console.log(`LumiaChat perf  •  ${args.compare ? `compare ${args.compare}` : args.out ? `baseline -> ${args.out}` : "dry run"}`);
  console.log(`sections: ${[...only].join(", ")}  •  runs: startup=${runsFor("startup")} others=${runsFor("other")}`);

  const bundle = await buildBundle({
    root: ROOT,
    distDir: DIST,
    skipBuild: args.skipBuild,
    log: (msg) => console.log(msg),
  });
  if (only.has("bundle")) printBundle(bundle);

  const metrics = { bundle };
  let browser;
  let server;

  if (wantsBrowser) {
    server = await createPerfServer({ distDir: DIST });
    browser = await launchBrowser({ headful: args.headful });
    try {
      // 预热静态服务 gzip 缓存 + V8，避免第一个 recorded run 偏慢
      await measureStartup(browser, server, { runLabel: "warmup" }).catch((error) => {
        console.warn(`[warmup] 跳过: ${error.message}`);
      });

      if (only.has("startup")) {
        const runs = [];
        for (let i = 1; i <= runsFor("startup"); i++) {
          console.log(`[startup] run ${i}/${runsFor("startup")}`);
          runs.push(await measureStartup(browser, server, { runLabel: `startup#${i}` }));
        }
        metrics.startup = { runs: runs.length, summary: summarizeRuns(runs), samples: runs };
      }

      if (only.has("longlist")) {
        const counts = [0, 200, 1000];
        metrics.longList = [];
        for (const count of counts) {
          const runs = [];
          for (let i = 1; i <= runsFor("longlist"); i++) {
            console.log(`[longlist] ${count} messages run ${i}/${runsFor("longlist")}`);
            runs.push(await measureLongList(browser, server, count, { runLabel: `longlist-${count}#${i}` }));
          }
          metrics.longList.push({
            messages: count,
            runs: runs.length,
            summary: summarizeRuns(runs),
            samples: runs,
          });
        }
        printLongList(metrics.longList);
      }

      if (only.has("streaming")) {
        const variants = [
          { name: "normal", firstChunkDelayMs: 250, chunkIntervalMs: 24, chunks: 100, chunkChars: 12 },
          { name: "burst", firstChunkDelayMs: 250, chunkIntervalMs: 8, chunks: 180, chunkChars: 10 },
        ];
        metrics.streaming = [];
        for (const variant of variants) {
          const runs = [];
          for (let i = 1; i <= runsFor("streaming"); i++) {
            console.log(`[streaming] ${variant.name} run ${i}/${runsFor("streaming")}`);
            runs.push(await measureStreaming(browser, server, variant, { runLabel: `${variant.name}#${i}` }));
          }
          metrics.streaming.push({
            variant: variant.name,
            config: {
              firstChunkDelayMs: variant.firstChunkDelayMs,
              chunkIntervalMs: variant.chunkIntervalMs,
              chunks: variant.chunks,
              chunkChars: variant.chunkChars,
            },
            runs: runs.length,
            summary: summarizeRuns(runs),
            samples: runs,
          });
        }
        printStreaming(metrics.streaming);
      }

      if (only.has("live2d")) {
        console.log("[live2d] 预热模型资源…");
        await prewarmLive2d(browser, server, (msg) => console.log(msg));
        const runs = [];
        for (let i = 1; i <= runsFor("live2d"); i++) {
          console.log(`[live2d] run ${i}/${runsFor("live2d")}`);
          runs.push(await measureLive2d(browser, server, { runLabel: `live2d#${i}` }));
        }
        metrics.live2d = { runs: runs.length, summary: summarizeRuns(runs), samples: runs };
        printLive2d(metrics.live2d.summary);
      }

      if (only.has("startup") && metrics.startup) printStartup(metrics.startup.summary);
    } finally {
      await browser?.close();
      await server?.close();
    }
  }

  const index = metricIndex(metrics);
  const budgetResults = evaluateBudgets(index);
  if (!args.compare) printBudgetTable(budgetResults);

  if (args.compare) {
    const baselineFile = await loadBaseline(args.compare);
    const baselineIndex = metricIndex(baselineFile.metrics || {});
    printCompare(compareIndexes(baselineIndex, index), budgetResults);
    console.log(`\n基线：${baselineFile.generatedAt || "unknown"}  ${baselineFile.git?.commit || ""} ${baselineFile.git?.branch || ""}`);
  }

  if (args.out) {
    const output = {
      schemaVersion: 1,
      label: args.label,
      generatedAt: new Date().toISOString(),
      git: gitInfo(),
      env: envInfo(browser, args.headful),
      settings: {
        runs: { startup: runsFor("startup"), longlist: runsFor("longlist"), streaming: runsFor("streaming"), live2d: runsFor("live2d") },
        viewport: VIEWPORT,
        scenarios: [...only],
        build: "vite build（vite.config.ts，性能插件仅采集模块体积）",
        live2dModel: "001_casual",
        streamVariants: "normal=24ms/100chunk, burst=8ms/180chunk",
        externalFonts: "blocked",
      },
      metrics,
      budgets: BUDGETS,
      budgetCheck: budgetResults,
      commands: {
        compare: `node perf/run.mjs --compare ${args.out || "perf/baseline.json"}`,
        rerun: `node perf/run.mjs --label ${args.label} --out ${args.out || "perf/baseline.json"}`,
        single: "node perf/run.mjs --only bundle,startup --skip-build",
      },
    };
    const outPath = isAbsolute(args.out) ? args.out : join(ROOT, args.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(output, null, 2) + "\n");
    console.log(`\n已写入 ${outPath}`);
    console.log(`对比命令: node perf/run.mjs --compare ${args.out}`);
  }

  const failed = budgetResults.filter((item) => item.ok === false);
  if (failed.length) {
    console.log(`\n预算超限 ${failed.length} 项：${failed.map((f) => f.label).join("、")}`);
    if (args.failOnBudget) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`\n[perf] 失败: ${error.stack || error.message}`);
  process.exitCode = 1;
});
