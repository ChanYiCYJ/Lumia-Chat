export function median(values) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

export function percentile(values, p) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const idx = Math.min(list.length - 1, Math.max(0, Math.ceil((p / 100) * list.length) - 1));
  return list[idx];
}

export function summarize(values, digits = 1) {
  const list = values.filter((v) => Number.isFinite(v));
  if (!list.length) return { n: 0, median: 0, min: 0, max: 0, p95: 0 };
  const round = (v) => Math.round(v * 10 ** digits) / 10 ** digits;
  return {
    n: list.length,
    median: round(median(list)),
    min: round(Math.min(...list)),
    max: round(Math.max(...list)),
    p95: round(percentile(list, 95)),
  };
}

/** 从多次运行结果中，对指定数值路径做汇总 */
export function collectNumeric(runs, pick) {
  return runs.map((run) => {
    try {
      return pick(run);
    } catch {
      return undefined;
    }
  });
}
