// 性能预算：本地 headless / Linux 口径的回归护栏，不代表 Windows WebView2 的绝对值。
// max = 不超过；min = 不低于。超过只报警，CI 默认不阻塞。
export const BUDGETS = {
  "bundle.critical.js.gzipBytes": { max: 220 * 1024, unit: "bytes", label: "首屏 JS gzip" },
  "bundle.critical.total.gzipBytes": { max: 240 * 1024, unit: "bytes", label: "首屏 JS+CSS gzip" },
  "startup.interactiveMs": { max: 800, unit: "ms", label: "启动到可交互" },
  "startup.totalBlockingTimeMs": { max: 200, unit: "ms", label: "启动 TBT" },
  "streaming.normal.firstTokenMs": { max: 400, unit: "ms", label: "流式首字（含 250ms 模拟网络）" },
  "streaming.normal.clientRenderAfterChunkMs": { max: 50, unit: "ms", label: "首字到达后客户端渲染" },
  "streaming.burst.clientRenderAfterChunkMs": { max: 50, unit: "ms", label: "高频流首字客户端渲染" },
  "longList.1000.interactiveMs": { max: 2500, unit: "ms", label: "1000 条消息可交互" },
  "longList.1000.contentReadyMs": { max: 2500, unit: "ms", label: "1000 条消息 Markdown 就绪" },
  "longList.1000.scroll.fps": { min: 50, unit: "fps", label: "1000 条消息滚动帧率" },
  "live2d.fps": { min: 15, unit: "fps", label: "Live2D 帧率（SwiftShader 下限）" },
};

export function evaluateBudgets(index) {
  const results = [];
  for (const [key, spec] of Object.entries(BUDGETS)) {
    const value = index[key];
    if (!Number.isFinite(value)) {
      results.push({ metric: key, label: spec.label, value: null, budget: spec.max ?? spec.min, mode: spec.max != null ? "max" : "min", ok: null, unit: spec.unit });
      continue;
    }
    const ok = spec.max != null ? value <= spec.max : value >= spec.min;
    results.push({
      metric: key,
      label: spec.label,
      value,
      budget: spec.max ?? spec.min,
      mode: spec.max != null ? "max" : "min",
      unit: spec.unit,
      ok,
    });
  }
  return results;
}

export function formatBudgetValue(value, unit) {
  if (value == null) return "n/a";
  if (unit === "bytes") return `${(value / 1024).toFixed(1)} KB`;
  if (unit === "ms") return `${value.toFixed(0)} ms`;
  if (unit === "fps") return `${value.toFixed(1)} fps`;
  return String(value);
}
