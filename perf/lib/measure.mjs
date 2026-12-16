// 页面内注入的测量脚本：只在性能基线页面生效，不修改业务代码。
// 记录：DOM 挂载、可输入、可交互、长任务、LCP/CLS、流式首字、帧序列、滚动帧。

export const INIT_SCRIPT = String.raw`
(() => {
  if (window.__lumiaPerf) return;
  const P = (window.__lumiaPerf = {
    marks: {},
    longTasks: [],
    lcp: [],
    cls: 0,
    frames: [],
    streamUpdates: 0,
    lastUpdateAt: 0,
  });
  const now = () => performance.now();
  const mark = (name) => {
    if (!(name in P.marks)) P.marks[name] = now();
  };

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        P.longTasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        P.lcp.push({ start: entry.startTime, size: entry.size, tag: entry.element && entry.element.tagName });
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) P.cls += entry.value || 0;
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}

  const rootReady = () => {
    const root = document.getElementById("root");
    if (root && root.childElementCount > 0) {
      mark("rootMounted");
      return true;
    }
    return false;
  };
  if (!rootReady()) {
    const mo = new MutationObserver(() => {
      if (rootReady()) mo.disconnect();
    });
    mo.observe(document, { childList: true, subtree: true });
  }

  const composerReady = () => {
    const ta = document.querySelector("textarea");
    if (ta && !ta.disabled) {
      mark("composerReady");
      if (!P._interactiveScheduled) {
        P._interactiveScheduled = true;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => mark("interactive")),
        );
      }
      return true;
    }
    return false;
  };
  if (!composerReady()) {
    const mo = new MutationObserver(() => {
      if (composerReady()) mo.disconnect();
    });
    mo.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
  }

  const canvasReady = () => {
    const canvas = document.querySelector("canvas");
    if (canvas && canvas.clientWidth > 0) {
      mark("canvasReady");
      return true;
    }
    return false;
  };
  if (!canvasReady()) {
    const mo = new MutationObserver(() => {
      if (canvasReady()) mo.disconnect();
    });
    mo.observe(document, { childList: true, subtree: true });
  }

  const frameLoop = (ts) => {
    P.frames.push(ts);
    if (P.frames.length > 60000) P.frames.splice(0, 30000);
    requestAnimationFrame(frameLoop);
  };
  requestAnimationFrame(frameLoop);

  // 监听流式首字：等 .stream-caret 所在文本容器出现非空内容
  P.armFirstToken = () => {
    P._armedAt = now();
    const scan = () => {
      if (!P._armedAt || P.marks.firstTokenVisible) return;
      const caret = document.querySelector(".stream-caret");
      const host = caret && caret.parentElement;
      const text = host ? host.textContent.trim() : "";
      if (text) {
        P.marks.firstTokenVisible = now();
        P.streamUpdates++;
        P.lastUpdateAt = now();
      }
    };
    const mo = new MutationObserver(() => {
      if (!P.marks.firstTokenVisible) scan();
      else if (P._armedAt) {
        P.streamUpdates++;
        P.lastUpdateAt = now();
      }
    });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    scan();
  };

  P.sampleFrames = (durationMs = 3000) =>
    new Promise((resolve) => {
      const samples = [];
      const started = now();
      let raf = 0;
      const step = (ts) => {
        samples.push(ts);
        if (ts - started < durationMs) raf = requestAnimationFrame(step);
        else {
          cancelAnimationFrame(raf);
          resolve({ started, ended: now(), samples });
        }
      };
      raf = requestAnimationFrame(step);
    });

  P.scrollTest = (durationMs = 1500) =>
    new Promise((resolve) => {
      const candidates = Array.from(document.querySelectorAll("div,main,section"));
      const el = candidates.find((node) => {
        const style = getComputedStyle(node);
        return (
          node.scrollHeight > node.clientHeight + 120 &&
          (style.overflowY === "auto" || style.overflowY === "scroll")
        );
      });
      if (!el) {
        resolve({ found: false });
        return;
      }
      const max = el.scrollHeight - el.clientHeight;
      const samples = [];
      const started = now();
      let raf = 0;
      const step = (ts) => {
        samples.push(ts);
        const p = Math.min(1, (ts - started) / durationMs);
        el.scrollTop = max * (1 - p);
        if (p < 1) raf = requestAnimationFrame(step);
        else {
          cancelAnimationFrame(raf);
          resolve({
            found: true,
            started,
            ended: now(),
            samples,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            maxScrollTop: max,
          });
        }
      };
      raf = requestAnimationFrame(step);
    });
})();
`;

export function frameStats(samples, expectedFps = 60) {
  if (!Array.isArray(samples) || samples.length < 3) {
    return { frames: samples?.length || 0, fps: 0, p95FrameMs: 0, maxFrameMs: 0, longFrames: 0, droppedFrames: 0 };
  }
  const intervals = [];
  for (let i = 1; i < samples.length; i++) intervals.push(samples[i] - samples[i - 1]);
  intervals.sort((a, b) => a - b);
  const span = samples[samples.length - 1] - samples[0];
  const fps = span > 0 ? ((samples.length - 1) * 1000) / span : 0;
  const p95 = intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))];
  const expected = 1000 / expectedFps;
  return {
    frames: samples.length,
    fps: round(fps, 1),
    p95FrameMs: round(p95, 1),
    maxFrameMs: round(intervals[intervals.length - 1], 1),
    longFrames: intervals.filter((v) => v > 50).length,
    droppedFrames: intervals.filter((v) => v > expected * 1.5).length,
  };
}

export function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0;
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

const SNAPSHOT_EXPR = `(() => {
  const P = window.__lumiaPerf || { marks: {}, longTasks: [], lcp: [], cls: 0, frames: [] };
  const nav = performance.getEntriesByType("navigation")[0];
  const paints = performance.getEntriesByType("paint").map((e) => ({ name: e.name, start: e.startTime }));
  const canvas = document.querySelector("canvas");
  return {
    marks: { ...P.marks },
    longTasks: P.longTasks.slice(),
    lcp: P.lcp.slice(),
    cls: P.cls,
    paints,
    nav: nav
      ? {
          responseStart: nav.responseStart,
          domContentLoaded: nav.domContentLoadedEventEnd,
          load: nav.loadEventEnd,
          transferSize: nav.transferSize,
          encodedBodySize: nav.encodedBodySize,
        }
      : null,
    domNodes: document.getElementsByTagName("*").length,
    messageNodes: document.querySelectorAll(".chat-md").length,
    lastMessageTextLength: (() => {
      const list = document.querySelectorAll(".chat-md");
      const last = list[list.length - 1];
      return last ? last.textContent.length : 0;
    })(),
    bodyText: document.body ? document.body.innerText.slice(0, 400) : "",
    canvas: canvas ? { width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight } : null,
    visibility: document.visibilityState,
    streamUpdates: P.streamUpdates || 0,
    lastUpdateAt: P.lastUpdateAt || 0,
    dpr: window.devicePixelRatio,
    cores: navigator.hardwareConcurrency,
  };
})()`;

export async function snapshot(page) {
  return page.evaluate(SNAPSHOT_EXPR);
}

export async function waitForMark(page, name, timeout = 30_000) {
  await page.waitForFunction(`window.__lumiaPerf && window.__lumiaPerf.marks[${JSON.stringify(name)}] != null`, {
    timeout,
    interval: 30,
  });
  return page.evaluate(`window.__lumiaPerf.marks[${JSON.stringify(name)}]`);
}

export function longTaskStats(longTasks, from = 0, to = Infinity) {
  const list = (longTasks || []).filter((t) => t.start >= from && t.start <= to);
  const total = list.reduce((sum, t) => sum + t.duration, 0);
  return {
    count: list.length,
    totalMs: round(total, 1),
    maxMs: round(Math.max(0, ...list.map((t) => t.duration)), 1),
  };
}

export function diffMarks(marks, start, end) {
  if (marks[start] == null || marks[end] == null) return null;
  return round(marks[end] - marks[start], 1);
}
