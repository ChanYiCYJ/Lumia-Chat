// ===== Live2D 性能埋点（P0-1）=====
// 目标：为首帧、帧率、显存估算、失败恢复时间提供统一口径的可采集数据，且默认不产生任何生产噪音。
//
// 开关（满足任一即生效）：
//   1) dev 环境（vite dev）
//   2) URL 带 ?l2d_metrics=1
//   3) localStorage['kimo_l2d_metrics'] === '1'
// 关闭时所有记录函数立即返回（单次调用开销 = 一次布尔判断），不打 mark、不注册 window 钩子。
//
// 采集口径：
//   - 首帧：从 loadModel 开始到模型就绪后第一帧渲染完成（ticker 回调）
//   - 帧率：PIXI ticker 的 deltaMS 环形缓冲（默认 240 帧），输出 p50/p95 FPS 与 >50ms 长帧占比
//   - 显存：贴图像素 ×4（TextureCache 去重 baseTexture）+ framebuffer 尺寸 ×4
//   - 失败恢复：上下文丢失 → 恢复/重建完成的耗时
/** URL 开关名：?l2d_metrics=1 */
export const LIVE2D_METRICS_FLAG = "l2d_metrics";

export interface Live2dFrameStats {
  /** 采样帧数 */
  samples: number;
  p50Ms: number;
  p95Ms: number;
  p50Fps: number;
  p95Fps: number;
  /** >50ms 长帧占比（0~1） */
  longFrameRatio: number;
}

export interface Live2dVramStats {
  /** 贴图像素 ×4（TextureCache 去重） */
  textureBytes: number;
  textureCount: number;
  /** 渲染缓冲：宽 × 高 × 4 */
  framebufferBytes: number;
  totalBytes: number;
}

export interface Live2dRecoveryEvent {
  kind: string;
  ms: number;
  at: number;
}

export interface Live2dLoadEvent {
  model: string;
  ms: number;
  ok: boolean;
  at: number;
}

/** 场景化帧率（P1-1）：idle / active 两档的帧数与暂停时长 */
export interface Live2dSceneStats {
  /** 当前档位 */
  mode: string;
  /** 当前帧率上限（0 = 未设置） */
  fpsCap: number;
  /** 各档位累计帧数（用于「idle 帧量」前后对比） */
  idleFrames: number;
  activeFrames: number;
  /** 后台/遮挡累计暂停时长（ms） */
  pausedMs: number;
  /** 实际执行的 renderer.resize 次数（P1-4 去抖口径） */
  resizes: number;
}

/** 动作预取分层（P1-3）：只统计预热/按需预取读到的响应体字节 */
export interface Live2dPrefetchStats {
  bytes: number;
  requests: number;
  /** 分层标记 → 字节数（first-screen / emotion / expressions / ambient） */
  tiers: Record<string, number>;
}

/** Cache Storage 预缓存（P2-2）：命中率与库容量口径 */
export interface Live2dCacheStats {
  hits: number;
  misses: number;
  /** 命中率（0~1；无请求时为 0） */
  hitRatio: number;
  /** 命中读到的本地字节（这部分不再产生网络请求） */
  hitBytes: number;
  /** 当前缓存条目数与入库字节（trim 后回填） */
  entries: number;
  storedBytes: number;
  /** 分层访问次数（model / motion / expression / meta / prefetch） */
  tiers: Record<string, number>;
}

/** 渲染档位（P2-1）：移动端/低端降级参数的实际生效值 */
export interface Live2dRenderProfileStats {
  tier: string;
  resolution: number;
  dprCap: number;
  antialias: boolean;
  fpsIdle: number;
  fpsActive: number;
}

export interface Live2dMetricsSnapshot {
  enabled: boolean;
  /** 阶段耗时（ms）：runtime / engine / settings / model / first-frame */
  timeline: Record<string, number>;
  frames: Live2dFrameStats;
  vram: Live2dVramStats;
  errors: Record<string, number>;
  recoveries: Live2dRecoveryEvent[];
  loads: Live2dLoadEvent[];
  /** P1-1 场景化帧率 */
  scene: Live2dSceneStats;
  /** P1-3 动作预取分层 */
  prefetch: Live2dPrefetchStats;
  /** P2-2 Cache Storage 命中 */
  cache: Live2dCacheStats;
  /** P2-1 实际生效的渲染档位 */
  profile: Live2dRenderProfileStats;
  /** P2-3 弱覆盖情绪回退次数（sleepy / wink 等无动作模型） */
  emotionFallbacks: Record<string, number>;
}

/** 帧 delta 环形缓冲容量（240 帧 ≈ 4s@60fps） */
const MAX_FRAMES = 240;
/** 长帧阈值（ms）：>50ms 视为掉帧 */
const LONG_FRAME_MS = 50;

const frameDeltas = new Float32Array(MAX_FRAMES);
let frameCount = 0;
let frameCursor = 0;

const timeline: Record<string, number> = {};
const errors: Record<string, number> = {};
const recoveries: Live2dRecoveryEvent[] = [];
const loads: Live2dLoadEvent[] = [];
let vram: Live2dVramStats = {
  textureBytes: 0,
  textureCount: 0,
  framebufferBytes: 0,
  totalBytes: 0,
};
let scene: Live2dSceneStats = {
  mode: "idle",
  fpsCap: 0,
  idleFrames: 0,
  activeFrames: 0,
  pausedMs: 0,
  resizes: 0,
};
let prefetch: Live2dPrefetchStats = { bytes: 0, requests: 0, tiers: {} };
let cache: Live2dCacheStats = {
  hits: 0,
  misses: 0,
  hitRatio: 0,
  hitBytes: 0,
  entries: 0,
  storedBytes: 0,
  tiers: {},
};
let profile: Live2dRenderProfileStats = {
  tier: "desktop",
  resolution: 1,
  dprCap: 2,
  antialias: true,
  fpsIdle: 30,
  fpsActive: 60,
};
let emotionFallbacks: Record<string, number> = {};

let enabledCache: boolean | null = null;
let hookInstalled = false;

/** 是否启用埋点（进程内缓存一次） */
export function metricsEnabled(): boolean {
  if (enabledCache != null) return enabledCache;
  let on = false;
  try {
    const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
    if (env?.DEV) on = true;
  } catch {
    /* 忽略 */
  }
  if (!on && typeof window !== "undefined") {
    try {
      if (window.location?.search?.includes(`${LIVE2D_METRICS_FLAG}=1`)) on = true;
    } catch {
      /* 忽略 */
    }
    if (!on) {
      try {
        if (window.localStorage?.getItem("kimo_l2d_metrics") === "1") on = true;
      } catch {
        /* 忽略 */
      }
    }
  }
  enabledCache = on;
  return on;
}

/** 记录阶段耗时（同一 key 覆盖为最新值） */
export function measure(stage: string, ms: number): void {
  if (!metricsEnabled()) return;
  if (!Number.isFinite(ms) || ms < 0) return;
  timeline[stage] = Math.round(ms);
  try {
    performance.measure(`l2d:${stage}`, { start: performance.now() - ms, duration: ms });
  } catch {
    /* 忽略 */
  }
}

/** 记录一帧的间隔（由 PIXI ticker 每帧调用） */
export function recordFrame(deltaMs: number): void {
  if (!metricsEnabled()) return;
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return;
  frameDeltas[frameCursor] = deltaMs;
  frameCursor = (frameCursor + 1) % MAX_FRAMES;
  if (frameCount < MAX_FRAMES) frameCount += 1;
}

export function recordError(kind: string): void {
  if (!metricsEnabled()) return;
  errors[kind] = (errors[kind] || 0) + 1;
}

export function recordRecovery(kind: string, ms: number): void {
  if (!metricsEnabled()) return;
  recoveries.push({ kind, ms: Math.round(ms), at: Date.now() });
  if (recoveries.length > 20) recoveries.shift();
}

export function recordLoad(model: string, ms: number, ok: boolean): void {
  if (!metricsEnabled()) return;
  loads.push({ model, ms: Math.round(ms), ok, at: Date.now() });
  if (loads.length > 20) loads.shift();
}

export function setVram(next: Partial<Live2dVramStats>): void {
  if (!metricsEnabled()) return;
  vram = { ...vram, ...next };
  vram.totalBytes = vram.textureBytes + vram.framebufferBytes;
}

/** 记录当前渲染档位与帧率上限（场景化帧率切换时调用） */
export function setScene(mode: string, fpsCap: number): void {
  if (!metricsEnabled()) return;
  scene.mode = mode;
  scene.fpsCap = fpsCap;
}

/** 记录一帧所属档位（仅在埋点开启时由 ticker 调用） */
export function recordSceneFrame(mode: string): void {
  if (!metricsEnabled()) return;
  if (mode === "active") scene.activeFrames += 1;
  else scene.idleFrames += 1;
}

/** 记录一次因后台/遮挡导致的渲染暂停时长 */
export function recordPause(ms: number): void {
  if (!metricsEnabled() || ms <= 0) return;
  scene.pausedMs += Math.round(ms);
}

/** 记录一次实际执行的 renderer.resize（去抖效果口径） */
export function recordResize(): void {
  if (!metricsEnabled()) return;
  scene.resizes += 1;
}

/** 记录预取读到的字节（分层：first-screen / emotion / expressions / ambient） */
export function recordPrefetch(bytes: number, tier: string): void {
  if (!metricsEnabled()) return;
  if (!Number.isFinite(bytes) || bytes <= 0) return;
  prefetch.bytes += bytes;
  prefetch.requests += 1;
  prefetch.tiers[tier] = (prefetch.tiers[tier] || 0) + bytes;
}

/** 记录一次 Cache Storage 命中（bytes = 命中的本地响应体字节，未走网络） */
export function recordCacheHit(tier: string, bytes: number): void {
  if (!metricsEnabled()) return;
  cache.hits += 1;
  cache.tiers[tier] = (cache.tiers[tier] || 0) + 1;
  if (Number.isFinite(bytes) && bytes > 0) cache.hitBytes += bytes;
  cache.hitRatio = ratioOf(cache.hits, cache.hits + cache.misses);
}

/** 记录一次 Cache Storage 未命中（随后回源） */
export function recordCacheMiss(tier: string): void {
  if (!metricsEnabled()) return;
  cache.misses += 1;
  cache.tiers[tier] = (cache.tiers[tier] || 0) + 1;
  cache.hitRatio = ratioOf(cache.hits, cache.hits + cache.misses);
}

/** 回填 Cache Storage 当前容量（trim / 写入后统计） */
export function setCacheStore(entries: number, storedBytes: number): void {
  if (!metricsEnabled()) return;
  if (Number.isFinite(entries) && entries >= 0) cache.entries = Math.round(entries);
  if (Number.isFinite(storedBytes) && storedBytes >= 0) cache.storedBytes = Math.round(storedBytes);
}

/** 记录实际生效的渲染档位（P2-1：移动端/低端降级参数复核口径） */
export function setRenderProfile(next: Partial<Live2dRenderProfileStats>): void {
  if (!metricsEnabled()) return;
  profile = { ...profile, ...next };
}

/** 记录一次弱覆盖情绪回退（模型没有该情绪动作，改用相近动作/参数微动） */
export function recordEmotionFallback(emotion: string): void {
  if (!metricsEnabled() || !emotion) return;
  emotionFallbacks[emotion] = (emotionFallbacks[emotion] || 0) + 1;
}

function ratioOf(a: number, total: number): number {
  if (!total) return 0;
  return Math.round((a / total) * 1000) / 1000;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** 帧统计（对环形缓冲现有样本排序求分位） */
export function frameStats(): Live2dFrameStats {
  const n = Math.min(frameCount, MAX_FRAMES);
  if (!n) {
    return { samples: 0, p50Ms: 0, p95Ms: 0, p50Fps: 0, p95Fps: 0, longFrameRatio: 0 };
  }
  const arr: number[] = [];
  let long = 0;
  for (let i = 0; i < n; i++) {
    const v = frameDeltas[i];
    if (!Number.isFinite(v) || v <= 0) continue;
    arr.push(v);
    if (v > LONG_FRAME_MS) long += 1;
  }
  arr.sort((a, b) => a - b);
  const p50 = percentile(arr, 50);
  const p95 = percentile(arr, 95);
  return {
    samples: arr.length,
    p50Ms: Math.round(p50 * 10) / 10,
    p95Ms: Math.round(p95 * 10) / 10,
    p50Fps: p50 > 0 ? Math.round(1000 / p50) : 0,
    p95Fps: p95 > 0 ? Math.round(1000 / p95) : 0,
    longFrameRatio: arr.length ? Math.round((long / arr.length) * 1000) / 1000 : 0,
  };
}

/** 生成快照（供 window.__l2dStats() 与报告使用） */
export function snapshot(): Live2dMetricsSnapshot {
  return {
    enabled: metricsEnabled(),
    timeline: { ...timeline },
    frames: frameStats(),
    vram: { ...vram },
    errors: { ...errors },
    recoveries: recoveries.slice(),
    loads: loads.slice(),
    scene: { ...scene, pausedMs: Math.round(scene.pausedMs) },
    prefetch: { ...prefetch, tiers: { ...prefetch.tiers } },
    cache: { ...cache, tiers: { ...cache.tiers } },
    profile: { ...profile },
    emotionFallbacks: { ...emotionFallbacks },
  };
}

/**
 * 安装调试钩子（仅在埋点开启时；关闭时不挂任何全局变量）。
 * @param debugHandles 可选的脚本化句柄，挂到 window.__l2dDebug（便于本地复测，不进 __l2dStats 快照）
 */
export function installWindowHook(debugHandles?: () => Record<string, unknown>): void {
  if (!metricsEnabled() || hookInstalled) return;
  if (typeof window === "undefined") return;
  hookInstalled = true;
  const w = window as unknown as Record<string, unknown>;
  w.__l2dStats = () => snapshot();
  if (debugHandles) {
    try {
      w.__l2dDebug = debugHandles();
    } catch {
      /* 忽略 */
    }
  }
}

/** 仅供测试/复测：重置所有缓冲与开关缓存 */
export function _resetMetrics(): void {
  frameCount = 0;
  frameCursor = 0;
  frameDeltas.fill(0);
  for (const k of Object.keys(timeline)) delete timeline[k];
  for (const k of Object.keys(errors)) delete errors[k];
  recoveries.length = 0;
  loads.length = 0;
  vram = { textureBytes: 0, textureCount: 0, framebufferBytes: 0, totalBytes: 0 };
  scene = {
    mode: "idle",
    fpsCap: 0,
    idleFrames: 0,
    activeFrames: 0,
    pausedMs: 0,
    resizes: 0,
  };
  prefetch = { bytes: 0, requests: 0, tiers: {} };
  cache = {
    hits: 0,
    misses: 0,
    hitRatio: 0,
    hitBytes: 0,
    entries: 0,
    storedBytes: 0,
    tiers: {},
  };
  profile = {
    tier: "desktop",
    resolution: 1,
    dprCap: 2,
    antialias: true,
    fpsIdle: 30,
    fpsActive: 60,
  };
  emotionFallbacks = {};
  enabledCache = null;
  hookInstalled = false;
}
