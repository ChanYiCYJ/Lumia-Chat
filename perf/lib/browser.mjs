// 启动本地 Chrome（headless）并用 CDP 驱动；不依赖 playwright/puppeteer。
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cdp, fetchJson } from "./cdp.mjs";

const CHROME_CANDIDATES = [
  process.env.PERF_CHROME,
  process.env.CHROME_PATH,
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  process.env.ProgramFiles && `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  process.env["ProgramFiles(x86)"] && `${process.env["ProgramFiles(x86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
  process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  process.env.ProgramFiles && `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  process.env["ProgramFiles(x86)"] && `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
  "google-chrome",
  "chromium",
  "msedge",
].filter(Boolean);

async function executableExists(p) {
  try {
    await access(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate.includes("/") ? await executableExists(candidate) : true) {
      return candidate;
    }
  }
  throw new Error(
    "未找到 Chrome/Chromium。请用 PERF_CHROME=/path/to/chrome 指定可执行文件。",
  );
}

function chromeArgs({ dir, headful }) {
  const args = [
    headful ? "--headed" : "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${dir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--disable-translate",
    "--disable-dev-shm-usage",
    "--disable-features=Translate,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion",
    "--enable-unsafe-swiftshader",
    "--force-device-scale-factor=1",
    "--window-size=1440,900",
    "--lang=zh-CN",
    "--no-sandbox",
    "about:blank",
  ];
  return args;
}

export async function launchBrowser({ headful = false, chromePath } = {}) {
  const executable = chromePath || (await findChrome());
  const dir = await mkdtemp(join(tmpdir(), "lumia-perf-"));
  const child = spawn(executable, chromeArgs({ dir, headful }), {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
  });
  child.on("error", (error) => {
    stderr += `spawn error: ${error.message}\n`;
  });

  let port = 0;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const text = await readFile(join(dir, "DevToolsActivePort"), "utf8");
      port = Number(text.split("\n")[0]);
      if (port > 0) break;
    } catch {
      /* 还没写出来 */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!port) {
    child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
    throw new Error(`Chrome 未启动成功。\n${stderr.slice(-2000)}`);
  }

  const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
  const cdp = await Cdp.connect(version.webSocketDebuggerUrl, 20_000);
  const contextIds = new Set();

  async function newContext() {
    const { browserContextId } = await cdp.send("Target.createBrowserContext", {
      disposeOnDetach: false,
    });
    contextIds.add(browserContextId);
    return browserContextId;
  }

  async function disposeContext(browserContextId) {
    contextIds.delete(browserContextId);
    await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  }

  async function close() {
    await Promise.all([...contextIds].map((id) => disposeContext(id)));
    cdp.close();
    child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 100));
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    cdp,
    port,
    version,
    newContext,
    disposeContext,
    close,
    stderr: () => stderr,
    pid: child.pid,
  };
}

/**
 * 在指定 browser context 中新建页面并启用常用 domain。
 * @returns {Promise<{sessionId:string,targetId:string,evaluate:Function,waitForFunction:Function,goto:Function,close:Function,on:Function,network:object}>}
 */
export async function newPage(
  browser,
  contextId,
  { initScript, viewport = { width: 1440, height: 900 }, blockFonts = true } = {},
) {
  const { targetId } = await browser.cdp.send(
    "Target.createTarget",
    { url: "about:blank", browserContextId: contextId },
    0,
    10_000,
  );
  const { sessionId } = await browser.cdp.send(
    "Target.attachToTarget",
    { targetId, flatten: true },
    0,
    10_000,
  );
  const send = (method, params = {}, timeout) =>
    browser.cdp.send(method, params, sessionId, timeout);

  await Promise.all([
    send("Page.enable"),
    send("Runtime.enable"),
    send("Network.enable", { maxTotalBufferSize: 50_000_000 }),
    send("Performance.enable"),
  ]);
  await send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
    mobile: false,
  });
  await send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Shanghai" }).catch(() => {});
  await send("Emulation.setLocaleOverride", { locale: "zh-CN" }).catch(() => {});
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  if (blockFonts) {
    // 外网字体在 CI/离线环境会挂起 load 事件，固定阻断以保证首屏口径稳定
    await send("Network.setBlockedURLs", {
      urls: ["*fonts.googleapis.com*", "*fonts.gstatic.com*"],
    });
  }
  if (initScript) {
    await send("Page.addScriptToEvaluateOnNewDocument", { source: initScript });
  }

  const network = {
    requests: new Map(),
    responses: [],
    finished: [],
    reset() {
      this.requests.clear();
      this.responses = [];
      this.finished = [];
    },
  };
  browser.cdp.on("Network.requestWillBeSent", (params, sid) => {
    if (sid !== sessionId) return;
    network.requests.set(params.requestId, {
      url: params.request.url,
      type: params.type,
      at: Date.now(),
    });
  });
  browser.cdp.on("Network.responseReceived", (params, sid) => {
    if (sid !== sessionId) return;
    network.responses.push({
      requestId: params.requestId,
      url: params.response.url,
      type: params.type,
      status: params.response.status,
      fromCache: params.response.fromDiskCache || params.response.fromMemoryCache,
    });
  });
  browser.cdp.on("Network.loadingFinished", (params, sid) => {
    if (sid !== sessionId) return;
    network.finished.push({
      requestId: params.requestId,
      encodedDataLength: params.encodedDataLength,
    });
  });

  async function evaluate(expression, { awaitPromise = false, timeout = 30_000 } = {}) {
    const result = await send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise,
        returnByValue: true,
        userGesture: true,
      },
      timeout,
    );
    if (result.exceptionDetails) {
      const detail =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "页面脚本异常";
      throw new Error(detail);
    }
    return result.result?.value;
  }

  async function waitForFunction(expression, { timeout = 30_000, interval = 50 } = {}) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(`Boolean(${expression})`)) return true;
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new Error(
      `等待页面条件超时: ${expression}${lastError ? ` (${lastError.message})` : ""}`,
    );
  }

  async function goto(url, { timeout = 30_000, waitLoad = true } = {}) {
    const loaded = waitLoad
      ? browser.cdp
          .waitEvent("Page.loadEventFired", { sessionId, timeout })
          .catch(() => null)
      : null;
    const result = await send("Page.navigate", { url }, timeout);
    if (result.errorText) throw new Error(`导航失败: ${url} ${result.errorText}`);
    if (loaded) await loaded;
  }

  async function close() {
    await browser.cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }

  function on(method, listener) {
    return browser.cdp.on(method, (params, sid) => {
      if (sid === sessionId) listener(params);
    });
  }

  return {
    sessionId,
    targetId,
    send,
    evaluate,
    waitForFunction,
    goto,
    close,
    on,
    network,
  };
}
