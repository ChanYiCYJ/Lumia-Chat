// ===== Live2D Agent — 单例控制器（唯一 PIXI 实例）=====
// 职责：
//  - 动态注入 Cubism2 运行时（/lib/live2dcubismcore.min.js + /lib/live2d.min.js）
//  - 动态 import pixi.js + pixi-live2d-display/cubism2（避免把 ~1MB 打进主 bundle）
//  - 持有唯一 PIXI.Application + Live2DModel；canvas 可 re-parent 到不同容器
//  - 表情平滑过渡（easeInOutCubic 插值 setParamFloat）+ 自动复位（借鉴 SoulLink）
//  - 纹理 404 探测 → 透明 PNG 兜底（防破图）
// AgentPanel 桌面 + 移动双实例时，靠「最后 attach 的容器」获得 canvas（只有一个 PIXI app）。

import {
  EMOTION_MOTIONS,
  EMOTION_PRESETS,
  buildLive2dSettings,
  fetchBuildData,
  fetchThirdPartyModelSafe,
  parseActionCommands,
  pickTapReaction,
  resolveHitRegion,
  smoothMouth,
  fluxToMouthWidth,
  lowRatioToMouthRound,
  rmsToMouthScale,
  analyzeSpeechBreaks,
  analyzeFrequencyBands,
  bandEnergiesToMouthParams,
  adaptiveRmsGain,
  LOOK_TARGETS,
  type Emotion,
  type LookDirection,
  type SpeechBreak,
} from "./live2d";
import {
  DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
  fallbackCharacterHeadAnchor,
  type CharacterHeadAnchor,
  type CharacterHeadAnchorRatios,
} from "./live2dAnchor";
// 低性能设备检测：用于降分辨率/限帧率/流式期间暂停渲染等降级策略
import { isLowPerfDevice } from "./perf";
// 埋点（默认关闭，dev / ?l2d_metrics=1 / localStorage 开启时才采集）
import * as metrics from "./live2dMetrics";
// 贴图显存回收（切角色/丢弃模型时精确回收 TextureCache）
import { estimateTextureBytes, releaseTextures, textureUrlOf } from "./live2dVram";

export type Live2dStatus = "idle" | "loading" | "ready" | "error";

export interface Live2dCoreState {
  status: Live2dStatus;
  error?: string;
  /** 失败发生阶段（runtime/engine/settings/renderer/model/fit），用于错误态与日志定位 */
  errorStage?: string;
  /** 原始错误详情（控制台同一份），UI 可折叠展示，禁止只显示“加载失败” */
  errorDetail?: string;
  emotion: Emotion;
  modelName: string;
  /**
   * 静态兜底图：必须是**成功渲染后的角色帧**（data:image/...），
   * 不能用 bestdori 贴图（textures[0] 是拆散的部件图集）。
   */
  poster?: string;
  /** 是否处于静态兜底态（上下文丢失恢复中 / 已锁定静态） */
  degraded?: boolean;
}

/**
 * 运行时脚本按模型路径懒加载（P1-2）：
 *  - Cubism2 模型（bestdori 全部为 .moc）只需 live2d.min.js；
 *  - live2dcubismcore.min.js 仅 Cubism3/4（.model3.json）需要，等到真的加载这类模型时再拉。
 * 之前把 cubismcore 前置注入：首次开启多 1 个 RTT、多 ~61 kB gzip，对 Cubism2 模型完全无用。
 */
const CUBISM2_RUNTIME_SCRIPT = "/lib/live2d.min.js";
const CUBISM4_CORE_SCRIPT = "/lib/live2dcubismcore.min.js";
const RUNTIME_SCRIPTS = [CUBISM2_RUNTIME_SCRIPT];
const RUNTIME_LOAD_TIMEOUT_MS = 20_000;
/**
 * 模型加载总预算：引擎 + buildData + 贴图探测 + moc + 首帧。
 * 弱网/冷缓存下 30s 很容易误判超时（超时后 late model 会被丢弃，只剩兜底图），
 * 因此放宽到 60s；具体失败仍由分阶段错误信息定位。
 */
const MODEL_LOAD_TIMEOUT_MS = 60_000;
/** 上下文丢失后的恢复预算：超时未恢复则重建渲染器（≤1.5s 是产品验收指标，重建本身约 0.2s） */
const CONTEXT_RESTORE_BUDGET_MS = 1000;
/** 上下文丢失最多重建次数：超过则锁定静态立绘（避免无限重建抖动） */
const MAX_CONTEXT_REBUILDS = 2;

// ---- 模块级单例状态 ----
let app: any = null; // PIXI.Application
let model: any = null; // Live2DModel
let canvas: HTMLCanvasElement | null = null;
let attachedEl: HTMLElement | null = null;
let engineCache: { PIXI: any; Live2DModel: any } | null = null;
let runtimePromise: Promise<void> | null = null;
let modelLoadId = 0;
let state: Live2dCoreState = {
  status: "idle",
  emotion: "neutral",
  modelName: "",
};
const listeners = new Set<() => void>();
let animationId = 0;
let resetTimer: number | null = null;
let ro: ResizeObserver | null = null;
/** 低性能设备（进程内缓存）：创建 PIXI 时决定分辨率/抗锯齿/帧率降级 */
let lowPerf = false;
/** 主线程繁忙（AI 流式生成）时的渲染暂停标记 */
let busy = false;
/** 当前模型真实存在的表情参数集合（getParamIndex 探测），null=未探测 */
let availableParams: Set<string> | null = null;
/** 当前模型自带动作名集合（settings.motions 的 key） */
let motionNames: Set<string> | null = null;
/** 当前模型基础（未缩放）尺寸：model.width 会随 scale 变化，直接用它算缩放会反馈漂移 */
let modelBaseW = 1;
let modelBaseH = 1; /** 模型本地边界顶部偏移（loadModel 时缓存一次——拖拽中模型播动作会改变 getLocalBounds，若每帧重算会让 model.y 跳动导致“一闪一闪”） */
let baseTopOffset = 0;
/** 角色垂直居中模式（手机沉浸全屏用）：默认顶部对齐（dock/面板防裁头），沉浸时垂直居中避免顶到导航栏 */
let centerVertically = false;
/** 设置垂直居中模式（手机沉浸背景挂载时开启、卸载时复位），强制重新 fit */
export function setLive2dVerticalCenter(v: boolean): void {
  if (centerVertically === v) return;
  centerVertically = v;
  lastFitW = 0;
  lastFitH = 0;
  scheduleFit();
}
/** 上次 fit 的画布尺寸（尺寸未变时跳过，减少拖拽中每帧无谓 resize/闪烁） */
let lastFitW = 0;
let lastFitH = 0; /** 角色切换淡入动画 id */
let fadeId = 0;
/** 当前模型占用的贴图 URL（切角色/丢弃时据此精确回收显存） */
let currentTextureUrls: string[] = [];
/** WebGL 上下文丢失起始时间（0 = 未丢失）与恢复 watchdog */
let contextLostAt = 0;
let contextRecoverTimer: number | null = null;
/** 上下文重建次数（成功恢复后归零）与永久静态兜底标记 */
let contextRebuilds = 0;
let staticOnly = false;
/** 帧率/首帧埋点是否已挂到 ticker（每个 app 实例挂一次） */
let frameMetricsBound = false;
/** 本次加载起始时间（首帧埋点口径） */
let loadStartedAt = 0;
/** 等待首帧标记（模型 ready 后的第一帧渲染） */
let firstFramePending = false;
/** 上次刷新显存估算的时间（避免每帧遍历 TextureCache） */
let vramRefreshedAt = 0;
/** 正在淡出（等待销毁）的旧模型——切换角色交叉淡化，避免瞬间消失的突兀空窗 */
let fadingModel: any = null;
/** 眨眼 / 随机小动作（让角色更"活"，不像木偶） */
let blinkTimer: number | null = null;
let ambientTimer: number | null = null;
let blinkId = 0;
/** 上次情绪表达时间（ambient 给情绪让位） */
let lastEmotionAt = 0;
/** 表情防抖：记录上次 setEmotion 调用的名称与时间，防止流式回复中频繁切换导致表情抽搐 */
let lastSetEmotionName = "" as string;
let lastSetEmotionTime = 0;
/** 上次 ambient 播的动作（避免连续重复） */
let lastAmbientMotion = "";
/** 强情绪连播第二个动作的定时器（换情绪/卸载时清理） */
let sequenceTimer: number | null = null;
/**
 * 动作优先级（pixi-live2d-display MotionPriority：IDLE=1 / NORMAL=2 / FORCE=3）。
 * 情绪与 AI 动作指令用 FORCE（永不被 ambient 打断）；ambient 随机小动作用 NORMAL
 * （让位给情绪）——避免"点一下角色，眨眼小动作把情绪动作顶掉"的抢播。
 */
const MOTION_PRIORITY_NORMAL = 2;
const MOTION_PRIORITY_FORCE = 3;

function setState(patch: Partial<Live2dCoreState>): void {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

export function getState(): Live2dCoreState {
  return state;
}

/**
 * 触发订阅者通知（不改 state）：供「角色档案生成完成」等外部事件强制刷新订阅组件
 * （如 LoreDetail 需要重新读 loadLore 显示新档案）。
 */
export function emitLive2dState(): void {
  listeners.forEach((fn) => fn());
}
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// ---- 运行时注入 ----
function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-live2d-src="${src}"]`)) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.dataset.live2dSrc = src;
    s.async = true;
    const timer = window.setTimeout(() => {
      s.remove();
      reject(new Error(`Live2D 运行时加载超时: ${src}`));
    }, RUNTIME_LOAD_TIMEOUT_MS);
    s.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    s.onerror = () => {
      window.clearTimeout(timer);
      s.remove();
      reject(new Error(`Live2D 运行时加载失败: ${src}`));
    };
    document.head.appendChild(s);
  });
}

async function ensureRuntime(): Promise<void> {
  if (runtimePromise) return runtimePromise;
  const pending = (async () => {
    for (const src of RUNTIME_SCRIPTS) {
      await loadScript(src);
    }
  })();
  runtimePromise = pending;
  try {
    await pending;
  } catch (error) {
    if (runtimePromise === pending) runtimePromise = null;
    throw error;
  }
}

/** Cubism3/4 才需要的 core（懒加载：Cubism2 模型全程不下载） */
let cubism4CorePromise: Promise<void> | null = null;
async function ensureCubism4Core(): Promise<void> {
  if ((window as any).Live2DCubismCore) return;
  if (!cubism4CorePromise) {
    cubism4CorePromise = loadScript(CUBISM4_CORE_SCRIPT).catch((e) => {
      cubism4CorePromise = null;
      throw e;
    });
  }
  await cubism4CorePromise;
}

async function ensureEngine(): Promise<{ PIXI: any; Live2DModel: any }> {
  if (engineCache) return engineCache;
  await ensureRuntime();
  const PIXI: any = await import("pixi.js");
  // pixi-live2d-display 依赖 window.PIXI 全局
  (window as any).PIXI = PIXI;
  // 注意：默认入口（index，含 cubism2+cubism4）当前在线上渲染为空白（双运行时注册被
  // 树摇/注册时序影响），bestdori 全部为 Cubism2 .moc，故固定用 cubism2 子路径（稳定渲染）。
  // Cubism3/4 加载链路（buildLive2dSettingsFromModel3/fetchThirdPartyModelSafe）已就绪，
  // 待 index bundle 渲染问题解决后可切回：import("pixi-live2d-display")
  const mod: any = await import("pixi-live2d-display/cubism2");
  engineCache = { PIXI, Live2DModel: mod.Live2DModel };
  return engineCache;
}

// ---- 工具 ----
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function canLoadImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

/** 把任意错误归一成可读文案（Error / string / 事件 / 对象） */
function errorText(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const anyE = e as { message?: unknown; reason?: unknown; type?: unknown };
    if (typeof anyE.message === "string" && anyE.message) return anyE.message;
    if (typeof anyE.reason === "string" && anyE.reason) return anyE.reason;
    try {
      return JSON.stringify(e);
    } catch {
      /* 忽略 */
    }
  }
  return String(e);
}

/**
 * 加载失败统一出口：把阶段与原始错误同时写进 state 和控制台。
 * 禁止静默回退（尤其禁止把 textures[0] 当立绘），否则用户只能看到空白/贴图集。
 */
function failLoad(
  loadId: number,
  stage: string,
  error: unknown,
  extra?: Record<string, unknown>,
): void {
  if (loadId !== modelLoadId) return;
  const detail = errorText(error);
  const labels: Record<string, string> = {
    runtime: "运行时",
    engine: "引擎",
    settings: "模型配置",
    texture: "贴图",
    renderer: "渲染器",
    model: "模型",
    fit: "布局",
  };
  const label = labels[stage] || stage;
  const url = typeof extra?.url === "string" && extra.url ? `（${extra.url}）` : "";
  // 控制台保留最完整的现场：阶段、错误对象、额外上下文（URL/尺寸/WebGL 等）
  console.error(`[live2d][${stage}] 加载失败`, error, {
    stage,
    model: state.modelName,
    ...extra,
  });
  metrics.recordError(`stage-${stage}`);
  setState({
    status: "error",
    error: `${label}阶段：${detail}${url}`,
    errorStage: stage,
    errorDetail: detail,
  });
}

/** 只接受“渲染帧”类型的 poster；历史数据里的贴图 URL 一律不展示 */
export function isPreviewPoster(url: string | undefined): boolean {
  return typeof url === "string" && url.startsWith("data:image/");
}

/** 把当前舞台渲染结果截成 poster（成功渲染后调用，绝不使用 textures[0]） */
function capturePoster(loadId: number): void {
  if (!app || !model || !canvas || loadId !== modelLoadId) return;
  if (canvas.width < 2 || canvas.height < 2) return;
  try {
    // 注意：不能 extract(model)——PIXI 会按模型局部坐标重绘，角色会缩在左上角；
    // 必须提取整个 stage，才能拿到“当前容器里适配后的构图”。
    const source: HTMLCanvasElement = app.renderer.extract.canvas(app.stage);
    if (!source || !source.width || !source.height) return;
    const maxW = 512;
    const ratio = Math.min(1, maxW / source.width);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(source.width * ratio));
    out.height = Math.max(1, Math.round(source.height * ratio));
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(source, 0, 0, out.width, out.height);
    const dataUrl = out.toDataURL("image/webp", 0.86);
    if (!isPreviewPoster(dataUrl)) return;
    setState({ poster: dataUrl });
  } catch (e) {
    // 截帧失败不是致命错误：保留中性占位，不再退回贴图集
    console.warn("[live2d][poster] 渲染帧截取失败，将使用中性占位", e);
  }
}

function getCoreModel(): any {
  return model?.internalModel?.coreModel || null;
}

/** 启动前探测 WebGL：失败时给出明确原因，而不是等 PIXI 抛一句无法理解的错误 */
function assertWebGL(): void {
  const probe = document.createElement("canvas");
  let gl: WebGLRenderingContext | null = null;
  try {
    gl =
      (probe.getContext("webgl", { failIfMajorPerformanceCaveat: false }) as
        | WebGLRenderingContext
        | null) ||
      (probe.getContext("experimental-webgl") as WebGLRenderingContext | null);
  } catch (e) {
    throw new Error(`WebGL 上下文创建异常：${errorText(e)}`);
  }
  if (!gl) {
    throw new Error(
      "WebGL 不可用：浏览器/显卡驱动/远程桌面可能禁用了硬件加速，或当前设备不支持 WebGL",
    );
  }
  // 探测用的上下文立即释放，避免占用浏览器 WebGL 上下文配额
  try {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    /* 忽略 */
  }
}

// ---- 显存/贴图回收 + 渲染器重建 + 上下文丢失恢复（P0-3 / P0-4）----

/** 取模型实际持有的贴图 URL（Live2DModel.textures → baseTexture.resource） */
function collectTextureUrls(m: any): string[] {
  const list = (m?.textures || []) as unknown[];
  const urls: string[] = [];
  for (const t of list) {
    const url = textureUrlOf(t as never);
    if (url) urls.push(url);
  }
  return urls;
}

/**
 * 释放一批贴图（跳过当前模型仍在用的）。
 * 只回收「模型自己的贴图 URL」，不做全缓存清理，避免误伤其他页面复用的纹理。
 */
function releaseOwnTextures(urls: readonly string[]): void {
  if (!urls.length) return;
  const PIXI = engineCache?.PIXI;
  const keep = currentTextureUrls;
  try {
    releaseTextures(PIXI, urls, keep);
  } catch {
    /* 回收失败不影响渲染 */
  }
  refreshVram();
}

/** 刷新显存估算（贴图去重 + framebuffer），供埋点读取 */
function refreshVram(): void {
  try {
    const PIXI = engineCache?.PIXI;
    const tex = estimateTextureBytes(PIXI);
    const r = app?.renderer;
    // 渲染缓冲按真实 backing store（canvas.width×height）计：它已经含 resolution，
    // 再乘 resolution² 会把显存算大（P0 口径 bug，P1-4 按真实 framebuffer 校准）。
    const w = (canvas?.width || r?.width || 0) as number;
    const h = (canvas?.height || r?.height || 0) as number;
    const framebufferBytes = Math.round(w * h * 4);
    metrics.setVram({
      textureBytes: tex.bytes,
      textureCount: tex.count,
      framebufferBytes,
    });
  } catch {
    /* 忽略 */
  }
  vramRefreshedAt = performance.now();
}

/** 把帧率/首帧埋点挂到渲染 ticker（每个 app 实例一次） */
function bindFrameMetrics(application: any): void {
  if (frameMetricsBound) return;
  if (!metrics.metricsEnabled()) return;
  frameMetricsBound = true;
  try {
    application.ticker.add(() => {
      const dt = (application.ticker?.deltaMS || 0) as number;
      metrics.recordFrame(dt);
      metrics.recordSceneFrame(sceneMode);
      if (firstFramePending) {
        firstFramePending = false;
        metrics.measure("first-frame", performance.now() - loadStartedAt);
      }
      const now = performance.now();
      if (now - vramRefreshedAt > 1000) refreshVram();
    });
  } catch {
    frameMetricsBound = false;
  }
}

/** 安装 window.__l2dStats()（仅在埋点开启时；生产默认不挂任何全局变量） */
function ensureMetricsHook(): void {
  metrics.installWindowHook(() => ({
    state: getState(),
    getState,
    loadModel,
    dispose,
    refreshVram,
    // 本地复测用：确认挂载点/可见性/ticker 档位（仅埋点开启时存在）
    debug: {
      attachedId: () => attachedEl?.id || "",
      elementVisible: () => elementVisible,
      documentVisible: () => documentVisible,
      tickerRunning: () => tickerRunning,
      sceneMode: () => sceneMode,
      hasObserver: () => !!io,
    },
  }));
}

/** 进入静态立绘兜底（不改 status，避免前端把画面切回 loading 骨架） */
function enterStaticFallback(): void {
  if (staticOnly) {
    setState({ degraded: true });
    return;
  }
  setState({ degraded: true });
}

/** 上下文丢失：立刻切立绘 + 停渲染 + 启动 1.5s 恢复 watchdog */
function onContextLost(e: Event): void {
  try {
    e.preventDefault();
  } catch {
    /* 忽略 */
  }
  if (contextLostAt) return;
  contextLostAt = performance.now();
  metrics.recordError("context-lost");
  enterStaticFallback();
  stopAmbient();
  stopGaze();
  try {
    app?.ticker?.stop();
  } catch {
    /* 忽略 */
  }
  if (contextRecoverTimer) clearTimeout(contextRecoverTimer);
  contextRecoverTimer = window.setTimeout(() => {
    contextRecoverTimer = null;
    void rebuildRenderer("context-lost");
  }, CONTEXT_RESTORE_BUDGET_MS);
}

/** 上下文恢复：撤下立绘、恢复渲染与待机 */
function onContextRestored(): void {
  if (!contextLostAt) return;
  const ms = performance.now() - contextLostAt;
  contextLostAt = 0;
  contextRebuilds = 0;
  if (contextRecoverTimer) {
    clearTimeout(contextRecoverTimer);
    contextRecoverTimer = null;
  }
  metrics.recordRecovery("context-restored", ms);
  setState({ degraded: false });
  lastFitW = 0;
  lastFitH = 0;
  scheduleFit();
  syncTicker();
  if (attachedEl && documentVisible) {
    startAmbient();
    startGaze();
  }
}

/** 给 canvas 绑上下文事件（canvas 每次重建都会重新绑定） */
function bindContextEvents(cv: HTMLCanvasElement): void {
  try {
    cv.addEventListener("webglcontextlost", onContextLost, false);
    cv.addEventListener("webglcontextrestored", onContextRestored, false);
  } catch {
    /* 忽略 */
  }
}

/** 销毁渲染器与模型（保留 state/attachedEl，供上下文丢失后原地重建） */
function teardownRenderer(): void {
  if (fadingModel) {
    const urls = collectTextureUrls(fadingModel);
    try {
      app?.stage?.removeChild(fadingModel);
    } catch {
      /* 忽略 */
    }
    try {
      fadingModel.destroy({ texture: false, baseTexture: false });
    } catch {
      /* 忽略 */
    }
    fadingModel = null;
    releaseOwnTextures(urls);
  }
  if (model) {
    const urls = collectTextureUrls(model);
    try {
      model.destroy({ texture: false, baseTexture: false });
    } catch {
      /* 忽略 */
    }
    model = null;
    // 先清空"在用贴图"再回收：否则 releaseOwnTextures 会把它们当成 keep 全部跳过（显存不释放）
    currentTextureUrls = [];
    releaseOwnTextures(urls);
  }
  currentTextureUrls = [];
  if (canvas) {
    try {
      canvas.removeEventListener("webglcontextlost", onContextLost, false);
      canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
      canvas.parentElement?.removeChild(canvas);
    } catch {
      /* 忽略 */
    }
    canvas = null;
  }
  if (app) {
    try {
      app.destroy(true, { children: true, texture: false, baseTexture: false });
    } catch {
      /* 忽略 */
    }
    app = null;
  }
  frameMetricsBound = false;
  availableParams = null;
  motionNames = null;
  refreshVram();
}

/**
 * 上下文无法恢复时重建渲染器（≤1.5s 验收口径）。
 * 重建期间保持立绘可见；连续失败超过上限 → 本会话锁定静态立绘。
 */
async function rebuildRenderer(reason: string): Promise<void> {
  if (!state.modelName) return;
  if (staticOnly) return;
  if (contextRebuilds >= MAX_CONTEXT_REBUILDS) {
    staticOnly = true;
    metrics.recordError(`${reason}-permanent`);
    setState({ degraded: true });
    return;
  }
  contextRebuilds += 1;
  metrics.recordError(`${reason}-rebuild`);
  const name = state.modelName;
  const started = contextLostAt || performance.now();
  teardownRenderer();
  contextLostAt = 0;
  // 直接调用内部加载（跳过 loadModel 的「loading/幂等」早退，否则永远重建不出来）
  setState({ status: "loading", error: undefined, degraded: true });
  try {
    await startLoad(name);
    metrics.recordRecovery(`${reason}-rebuilt`, performance.now() - started);
    setState({ degraded: false });
  } catch {
    metrics.recordError(`${reason}-rebuild-failed`);
    setState({ degraded: true });
  }
}

// ---- 尺寸适配（去抖 + 像素预算，避免拖动面板时连续 resize/渲染开销）----
/** resize 去抖窗口：连续拖动/旋转窗口只做最后一次适配（15 次 → 1 次） */
const FIT_DEBOUNCE_MS = 150;
/** framebuffer 像素预算（P1-4）：逻辑像素 × resolution² × 4B ≤ 6.4 MB */
const FRAMEBUFFER_BUDGET_BYTES = 6.4 * 1024 * 1024;
let fitPending = false;
let fitTimer: number | null = null;

/**
 * 按像素预算钳制渲染分辨率：大窗口（桌面全屏）自动降 DPR，小面板（手机 dock）保留高清。
 * 保证 framebuffer ≤ FRAMEBUFFER_BUDGET_BYTES，避免 Retina 大窗口下显存爆掉。
 */
function clampResolution(desired: number, w: number, h: number): number {
  const area = Math.max(1, w * h);
  const maxRes = Math.sqrt(FRAMEBUFFER_BUDGET_BYTES / 4 / area);
  const capped = Math.min(desired, maxRes);
  // 下限 0.5（超大窗口宁可略糊也不超预算），保留 2 位小数减少无谓抖动
  return Math.max(0.5, Math.floor(capped * 100) / 100);
}

/** 期望分辨率（设备 DPR，低端设备固定 1x，沉浸全屏钳制 ≤1.5） */
function desiredResolution(): number {
  if (lowPerf) return 1;
  return Math.min(Math.max(1, window.devicePixelRatio || 1), centerVertically ? 1.5 : 2);
}

/**
 * 按预算设置渲染尺寸，并用真实 backing store（canvas.width×height×4）二次校验：
 * 浮点缩放/取整可能让实际 framebuffer 略超预算，超出则继续降一档。
 */
function applyRenderSize(w: number, h: number): void {
  if (!app) return;
  const r = app.renderer;
  let res = clampResolution(desiredResolution(), w, h);
  try {
    if (Math.abs(res - (r.resolution || 1)) > 0.01) r.resolution = res;
    metrics.recordResize();
    r.resize(w, h);
    for (
      let i = 0;
      i < 3 &&
      canvas &&
      canvas.width * canvas.height * 4 > FRAMEBUFFER_BUDGET_BYTES &&
      res > 0.51;
      i++
    ) {
      const scale = Math.sqrt(
        FRAMEBUFFER_BUDGET_BYTES / (canvas.width * canvas.height * 4),
      );
      res = Math.max(0.5, Math.floor(res * scale * 100) / 100);
      r.resolution = res;
      metrics.recordResize();
      r.resize(w, h);
    }
  } catch {}
}

/**
 * 请求一次尺寸适配。
 * @param immediate 立即执行（模型就绪/上下文恢复时必须，避免首帧停在旧尺寸）；
 *                  默认走 150ms 去抖（ResizeObserver 连续回调只触发最后一次）
 */
function scheduleFit(immediate = false): void {
  if (immediate) {
    if (fitTimer) {
      window.clearTimeout(fitTimer);
      fitTimer = null;
    }
    fitPending = false;
    fitModel();
    return;
  }
  if (fitPending) return;
  fitPending = true;
  if (fitTimer) window.clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    fitTimer = null;
    fitPending = false;
    fitModel();
  }, FIT_DEBOUNCE_MS);
}

function fitModel(): void {
  if (!app || !model || !attachedEl) return;
  const w = attachedEl.clientWidth;
  const h = attachedEl.clientHeight;
  // 拖动/收起瞬间容器可能为 0 或极小，跳过以免画布/模型异常
  if (!w || !h || w < 24 || h < 24) return;
  // 尺寸未变则跳过（避免重复 resize/闪烁）
  if (w === lastFitW && h === lastFitH) return;
  lastFitW = w;
  lastFitH = h;
  // 像素预算：分辨率随容器尺寸重算（大窗口降 DPR，framebuffer ≤6.4 MB）
  applyRenderSize(w, h);
  if (canvas) {
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
  }
  const mw0 = modelBaseW || 1;
  const mh0 = modelBaseH || 1;
  let mw = mw0;
  let mh = mh0;
  // 基础（未缩放）尺寸异常时（如模型刚就绪 internalModel 尺寸未暴露 → 回落为 1），
  // 用当前显示尺寸反推真实基础尺寸，避免缩放算出微小模型导致"空白"。
  if (mw < 10 || mh < 10) {
    try {
      const sx = model.scale?.x || 1;
      const sy = model.scale?.y || 1;
      if (model.width && model.width > 10 && sx > 0) mw = model.width / sx;
      if (model.height && model.height > 10 && sy > 0) mh = model.height / sy;
      if (mw > 10 && mh > 10) {
        modelBaseW = mw;
        modelBaseH = mh;
      }
    } catch {}
  }
  let s = Math.min(w / mw, h / mh) * 0.88;
  if (centerVertically) {
    // 手机沉浸：Live2D 作为整页背景，尽量铺满屏幕（宽度接近占满，高度略超出底部，
    // 腿部会被消息/卡片遮挡，头部完整保留）。
    const fit = Math.min(w / mw, h / mh);
    const zoom = 1.12;
    s = Math.max(fit, Math.min((w * 1.04) / mw, fit * zoom));
  }
  if (!Number.isFinite(s) || s <= 0) s = 1;
  // 只保留上限钳制（防极小容器比例爆炸）；不要设下限——大纹理模型在窄面板下计算出的
  // 合理缩放会 <0.2，强行抬到 0.2 会让角色超出容器被裁（电脑版"生硬/有极限"根因）
  if (s > 3) s = 3;
  model.scale.set(s, s);
  // 水平居中
  model.x = w / 2;
  const displayH = mh * s;
  if (centerVertically) {
    if (displayH < h * 0.78) {
      // 宽幅模型：整体居中，避免全部挤在顶部
      model.y = h * 0.5 - baseTopOffset * s;
    } else {
      // 高模型：顶部留 2% 余量，底部自然裁切（腿部可超出展示区）
      model.y = h * 0.02 + displayH / 2 - baseTopOffset * s;
    }
  } else {
    // 默认：让角色可见区顶部留 ~5% 边距（Live2D 角色头部常贴近画布顶，
    // 垂直居中会在小窗如手机 dock 裁头——故 dock/面板用顶部对齐）
    const topMargin = Math.max(4, h * 0.05);
    model.y = topMargin + (mh * s) / 2 - baseTopOffset * s;
  }
  // 安全钳制：角色中心始终保持在画布内（防止拖拽/尺寸异常时角色被“拖到画布外”消失）
  const halfH = (mh * s) / 2;
  if (Number.isFinite(halfH) && halfH > 0) {
    const minCy = halfH * 0.4;
    const maxCy = h - halfH * 0.4;
    if (model.y < minCy) model.y = minCy;
    else if (model.y > maxCy) model.y = maxCy;
  }
}

/** 播放情感对应的模型自带动作（真实动作控制）；返回是否播了动作 */
function playEmotionMotion(emotion: Emotion): boolean {
  if (!model) return false;
  const names = motionNames;
  if (!names) return false;
  const candidates = (EMOTION_MOTIONS[emotion] || []).filter((n) =>
    names.has(n),
  );
  if (!candidates.length) {
    // 模型没有该情绪动作时，至少播 idle，避免「表情变了但人不动」
    const idle = (EMOTION_MOTIONS.neutral || []).filter((n) => names.has(n));
    if (idle.length)
      candidates.push(idle[Math.floor(Math.random() * idle.length)]);
  }
  if (!candidates.length || typeof model.motion !== "function") return false;
  // 从可用动作里随机选一个：同一种情绪每次动作不同，避免"只会一个动作"
  const a = candidates[Math.floor(Math.random() * candidates.length)];
  // 强情绪连播第二个不同动作，更生动（neutral 不连播）
  let b: string | null = null;
  if (candidates.length > 1 && emotion !== "neutral") {
    let other = candidates[Math.floor(Math.random() * candidates.length)];
    if (other === a)
      other = candidates[(candidates.indexOf(a) + 1) % candidates.length];
    b = other;
  }
  try {
    // FORCE：情绪动作永不被 ambient（NORMAL）打断
    model.motion(a, 0, MOTION_PRIORITY_FORCE).catch(() => {});
    // 动效窗口：动作播放期间保持 60fps（动作本身 1s 左右，结束后自动回落 idle）
    markActive(1200);
    if (b) {
      if (sequenceTimer) clearTimeout(sequenceTimer);
      const target = b;
      sequenceTimer = window.setTimeout(() => {
        sequenceTimer = null;
        try {
          model?.motion(target, 0, MOTION_PRIORITY_FORCE).catch(() => {});
          markActive(1200);
        } catch {}
      }, 500);
    }
    return true;
  } catch {
    return false;
  }
}

/** 表情（播放动作 + 参数微调 + 自动复位） */
export function setEmotion(emotion: Emotion): void {
  // 防抖保护：同情绪 500ms 内去重，不同情绪至少 200ms 间隔（防止流式回复中频繁切换导致表情抽搐）
  const now = Date.now();
  if (
    (emotion === lastSetEmotionName && now - lastSetEmotionTime < 500) ||
    (emotion !== lastSetEmotionName && now - lastSetEmotionTime < 200)
  ) {
    return;
  }
  lastSetEmotionName = emotion;
  lastSetEmotionTime = now;
  setState({ emotion });
  lastEmotionAt = now;
  if (sequenceTimer) {
    clearTimeout(sequenceTimer);
    sequenceTimer = null;
  }
  const core = getCoreModel();
  playEmotionMotion(emotion);
  // 按需预取：只预热当前情绪的动作候选（P1-3）
  prefetchEmotionMotions(emotion);
  // 自动复位（thinking 持续到回复结束；wink/neutral 不复位）
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  if (emotion !== "neutral" && emotion !== "wink" && emotion !== "thinking") {
    resetTimer = window.setTimeout(() => {
      resetTimer = null;
      setEmotion("neutral");
    }, 3000);
  }
  if (!core) return; // 参数微调始终执行（配合动作让面部表情更明显，动作+表情叠加更灵动）
  const preset = EMOTION_PRESETS[emotion];
  const entries = Object.entries(preset.params);
  // 只对模型真实存在的参数做表情（防止 setParamFloat 静默失败）
  const params = availableParams;
  const targets = params ? entries.filter(([id]) => params.has(id)) : entries;
  if (targets.length === 0) return;
  const from: Record<string, number> = {};
  for (const [id] of targets) {
    try {
      const v = core.getParamFloat ? core.getParamFloat(id) : 0;
      from[id] = typeof v === "number" && Number.isFinite(v) ? v : 0;
    } catch {
      from[id] = 0;
    }
  }
  const duration = Math.max(120, preset.duration);
  const start = performance.now();
  // Mouth form cross-fade: after speech ends, blend lipSync-neutral to emotion ~300ms
  const lipEnd = lastLipSyncEnd;
  const mouthW =
    lipEnd && Date.now() - lipEnd < 300
      ? Math.min(1, (Date.now() - lipEnd) / 300)
      : 1;
  if (animationId) cancelAnimationFrame(animationId);
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    const k = easeInOutCubic(t);
    for (const [id, to] of targets) {
      // 朗读（lipSync 驱动）中：所有嘴部参数（开合 + 嘴型）由 lipSync 接管，表情不覆盖——
      // 否则 happy 的 ParamMouthForm=0.8 微笑嘴型会盖过张嘴（视觉“微笑、嘴巴没张开”）
      if (lipSyncActive && MOUTH_LIP_PARAMS.includes(id)) continue;
      const fromV = from[id] ?? 0;
      try {
        const w = MOUTH_LIP_PARAMS.includes(id) ? mouthW : 1;
        core.setParamFloat(id, fromV + (to - fromV) * k * w);
      } catch {}
    }
    if (t < 1) {
      animationId = requestAnimationFrame(step);
    } else {
      animationId = 0;
    }
  };
  animationId = requestAnimationFrame(step);
  // 表情参数补间期间也需要 60fps（30fps 下过渡能看出阶梯）
  markActive(duration + 120);
}

export function randomEmotion(): Emotion {
  const list: Emotion[] = [
    "happy",
    "sad",
    "angry",
    "surprised",
    "shy",
    "thinking",
    "sleepy",
    "wink",
  ];
  return list[Math.floor(Math.random() * list.length)];
}

// ---- 模型加载 ----
export async function loadModel(name: string): Promise<void> {
  const clean = (name || "").trim();
  if (!clean) return;
  // 同一个模型正在加载/已就绪时幂等返回；不同模型（切换角色）必须放行——
  // 旧实现只要 status==="loading" 就丢弃请求，加载期间点选的新角色永远不会生效。
  if (state.modelName === clean && (state.status === "loading" || state.status === "ready"))
    return;
  await startLoad(clean);
}

/** 当前是否有可显示的模型帧（用于区分「首次加载」与「切换角色」，避免加载态盖住已有画面） */
export function hasRenderedModel(): boolean {
  return !!model;
}

/**
 * 头部命中区域（Cubism2 hitAreas.Head）的可见包围盒，换算到挂载容器 CSS 像素。
 * 模型包围盒含大量透明留白，直接用 boundsTop 会把胶囊压到脸上；命中区域是真实头部。
 */
function headBoundsInContainer(): {
  x: number;
  y: number;
  width: number;
  height: number;
} | null {
  try {
    const im: any = (model as any)?.internalModel;
    const world: any = (model as any)?.transform?.worldTransform;
    if (!im || !world || !im.hitAreas || !im.localTransform) return null;
    if (typeof im.getDrawableBounds !== "function") return null;
    const key = Object.keys(im.hitAreas as Record<string, unknown>).find((k) =>
      /head|頭|头/i.test(k),
    );
    if (!key) return null;
    const index = (im.hitAreas as Record<string, { index?: number }>)[key]?.index;
    if (typeof index !== "number") return null;
    const b = im.getDrawableBounds(index) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    if (!b || !(b.width > 4) || !(b.height > 4)) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const corners = [
      [b.x, b.y],
      [b.x + b.width, b.y],
      [b.x, b.y + b.height],
      [b.x + b.width, b.y + b.height],
    ];
    for (const [x, y] of corners) {
      // 模型画布 → 模型本地 → 舞台（容器 CSS 像素）
      const local = im.localTransform.apply({ x, y });
      const screen = world.apply(local);
      minX = Math.min(minX, screen.x);
      minY = Math.min(minY, screen.y);
      maxX = Math.max(maxX, screen.x);
      maxY = Math.max(maxY, screen.y);
    }
    const width = maxX - minX;
    const height = maxY - minY;
    if (!(width > 4) || !(height > 4)) return null;
    return { x: minX, y: minY, width, height };
  } catch {
    return null;
  }
}

/**
 * 可见几何包围盒（不含模型画布的透明留白），换算到挂载容器 CSS 像素。
 * bestdori 的 buildData 没有 hitAreas，只能遍历 drawable 顶点取并集；
 * 动画/表情会让顶点变化，调用方只在窗口/缩放/状态变化时取，不做逐帧跟随。
 */
function visibleBoundsInContainer(): {
  x: number;
  y: number;
  width: number;
  height: number;
} | null {
  try {
    const im: any = (model as any)?.internalModel;
    const world: any = (model as any)?.transform?.worldTransform;
    if (!im || !world || !im.localTransform) return null;
    let count = 0;
    try {
      const ids = im.getDrawableIDs?.();
      if (Array.isArray(ids)) count = ids.length;
    } catch {
      /* 继续用 drawDataCount */
    }
    if (!count && typeof im.drawDataCount === "number") count = im.drawDataCount;
    if (!count || typeof im.getDrawableBounds !== "function") return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const b = im.getDrawableBounds(i) as {
        x: number;
        y: number;
        width: number;
        height: number;
      } | null;
      if (!b || !(b.width > 0) || !(b.height > 0)) continue;
      for (const [x, y] of [
        [b.x, b.y],
        [b.x + b.width, b.y],
        [b.x, b.y + b.height],
        [b.x + b.width, b.y + b.height],
      ]) {
        const local = im.localTransform.apply({ x, y });
        const screen = world.apply(local);
        minX = Math.min(minX, screen.x);
        minY = Math.min(minY, screen.y);
        maxX = Math.max(maxX, screen.x);
        maxY = Math.max(maxY, screen.y);
      }
    }
    const width = maxX - minX;
    const height = maxY - minY;
    if (!Number.isFinite(minX) || !(width > 4) || !(height > 4)) return null;
    return { x: minX, y: minY, width, height };
  } catch {
    return null;
  }
}

/**
 * 角色头部锚点：优先读模型 Head 命中区域；bestdori 模型没有 hitAreas 时，
 * 用可见几何包围盒估算头部（顶部 = 发型上沿，高度按胸像比例收敛），
 * 全部换算成容器 CSS 像素，随缩放、DPR、窗口与安全区变化。
 * 模型未就绪时用可配置比例兜底（默认值见 DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS）。
 */
export function getCharacterHeadAnchor(
  ratios: CharacterHeadAnchorRatios = DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
): CharacterHeadAnchor {
  const rect = attachedEl?.getBoundingClientRect();
  const cw = Math.max(1, rect?.width || 0);
  const ch = Math.max(1, rect?.height || 0);
  const fallback = fallbackCharacterHeadAnchor(cw, ch, ratios);
  if (!attachedEl || !model || state.status !== "ready") return fallback;

  const hitAreaHead = headBoundsInContainer();
  const head = hitAreaHead ?? visibleBoundsInContainer();
  if (head) {
    // 命中区域直接是头部；可见包围盒是全身，按「头宽 × 1.45」估算下巴，
    // 宁可把说话胶囊放到胸口，也不压住眼睛/嘴。
    const isFullBody = !hitAreaHead;
    const headWidth = isFullBody
      ? Math.min(Math.max(head.width * 0.55, 96), cw)
      : Math.min(head.width, cw);
    const headHeight = isFullBody
      ? Math.min(Math.max(headWidth * 1.45, 120), ch * 0.45)
      : Math.min(head.height, ch);
    const centerX = head.x + head.width / 2;
    const x = Math.min(Math.max(centerX, headWidth / 2), cw - headWidth / 2);
    const y = Math.min(Math.max(head.y, 0), ch - headHeight);
    return {
      x,
      y,
      width: headWidth,
      height: headHeight,
      containerWidth: cw,
      containerHeight: ch,
      source: "model",
      basis: hitAreaHead ? "hit" : "visible",
    };
  }

  const s = model.scale?.x ?? 1;
  const displayW = modelBaseW * s;
  const displayH = modelBaseH * s;
  if (!(displayW > 10) || !(displayH > 10)) return fallback;

  // 模型包围盒顶部：fit() 写入 model.y = topMargin + displayH/2 - baseTopOffset*s，
  // 反推得到可见顶部；不使用实时 bounds，避免动作/拖拽让锚点抖动。
  const boundsTop = model.y - displayH / 2 + baseTopOffset * s;
  // 胸像模型头部约占显示高度 1/3；宽度按模型宽度收敛，避免宽幅模型把锚点拉出画面。
  const headHeight = Math.min(Math.max(displayH * 0.32, 72), ch * 0.45);
  const headWidth = Math.min(Math.max(displayW * 0.55, 72), cw);
  const x = Math.min(Math.max(model.x, headWidth / 2), cw - headWidth / 2);
  const y = Math.min(Math.max(boundsTop + displayH * 0.01, 0), ch - headHeight);
  return {
    x,
    y,
    width: headWidth,
    height: headHeight,
    containerWidth: cw,
    containerHeight: ch,
    source: "model",
    basis: "bounds",
  };
}

/** 实际加载流程（loadModel 与上下文重建共用，后者需跳过上面的幂等早退） */
async function startLoad(clean: string): Promise<void> {
  const loadId = ++modelLoadId;
  const startedAt = performance.now();
  loadStartedAt = startedAt;
  ensureMetricsHook();
  // 切换模型时先撤掉旧 poster：poster 必须是“当前模型渲染帧”，
  // 不能把上一个模型/贴图集的图继续挂在错误态里。
  setState({
    status: "loading",
    error: undefined,
    errorStage: undefined,
    errorDetail: undefined,
    modelName: clean,
    poster: undefined,
  });
  let loadStage = "engine";
  /** 当前阶段实际请求的 URL，失败时随错误一起暴露（控制台 + 错误态） */
  let loadUrl = clean;
  const timeout = window.setTimeout(() => {
    if (loadId !== modelLoadId) return;
    modelLoadId += 1;
    metrics.recordError("model-timeout");
    setState({
      status: "error",
      error: `加载超时（${loadStage} 阶段）：已等待 ${Math.round(
        MODEL_LOAD_TIMEOUT_MS / 1000,
      )}s，请检查网络后重试（${loadUrl}）`,
      errorStage: loadStage,
      errorDetail: `timeout at ${loadStage} after ${MODEL_LOAD_TIMEOUT_MS}ms`,
    });
    console.error("[live2d][timeout] 模型加载超时", {
      stage: loadStage,
      model: clean,
      elapsedMs: performance.now() - startedAt,
      container: attachedEl
        ? { w: attachedEl.clientWidth, h: attachedEl.clientHeight }
        : null,
    });
  }, MODEL_LOAD_TIMEOUT_MS);
  availableParams = null;
  motionNames = null;
  stopAmbient();
  if (sequenceTimer) {
    clearTimeout(sequenceTimer);
    sequenceTimer = null;
  }
  modelBaseW = 1;
  modelBaseH = 1;
  try {
    loadStage = "runtime";
    const { PIXI, Live2DModel } = await ensureEngine();
    // 运行时脚本是 window 全局注入：如果被 CSP/缓存/路径问题拦掉，
    // pixi-live2d-display 会抛非常模糊的错误，这里提前给出可定位的原因。
    const w = window as unknown as {
      Live2D?: unknown;
      Live2DModelWebGL?: unknown;
    };
    if (!w.Live2D && !w.Live2DModelWebGL) {
      throw new Error(
        "Live2D 运行时未初始化（window.Live2DModelWebGL 缺失）：/lib/live2d.min.js 可能加载失败或被 CSP 拦截",
      );
    }
    loadStage = "engine";
    metrics.measure("engine-ready", performance.now() - startedAt);
    if (loadId !== modelLoadId) return;
    // 第三方 model.json/model3.json 网址 → 走第三方加载；否则 bestdori 模型名
    loadStage = "settings";
    loadUrl = /^https?:\/\//i.test(clean)
      ? clean
      : `/api/live2d/asset/jp/live2d/chara/${clean}_rip/buildData.asset`;
    const settings = /^https?:\/\//i.test(clean)
      ? await fetchThirdPartyModelSafe(clean)
      : buildLive2dSettings(clean, await fetchBuildData(clean));
    if (loadId !== modelLoadId) return;
    metrics.measure("settings-ready", performance.now() - startedAt);
    // Cubism3/4（.model3.json）才需要 cubismcore：按实际模型路径懒加载，Cubism2 不下载
    if (/\.model3\.json$/i.test(clean)) {
      await ensureCubism4Core();
      if (loadId !== modelLoadId) return;
    }
    // 结构性校验：缺 model/textures 的 settings 直接报错，避免后面静默空白
    if (!settings.model) throw new Error("buildData 缺少 model（.moc）路径");
    if (!settings.textures?.length) throw new Error("buildData 缺少 textures");
    loadUrl = settings.model || settings.url || clean;
    // 注意：绝对不能把 settings.textures[0] 当立绘。bestdori 的贴图是拆散部件图集，
    // poster 只能由“成功渲染后的角色帧”生成（见 capturePoster）。

    // 纹理探测：失败必须留痕，不能再静默映射成透明图后当没事发生
    loadStage = "texture";
    const checks = await Promise.all(
      (settings.textures || []).map((u) => canLoadImage(u)),
    );
    if (loadId !== modelLoadId) return;
    const failedTextures = (settings.textures || []).filter((_, i) => !checks[i]);
    if (failedTextures.length) {
      console.warn("[live2d][texture] 贴图加载失败", {
        model: clean,
        failed: failedTextures,
      });
      metrics.recordError("texture-load");
    }
    const idx = checks.findIndex(Boolean);
    if (idx < 0) {
      throw new Error(`贴图全部加载失败：${settings.textures.join(", ")}`);
    }
    const firstValid = settings.textures[idx];
    settings.textures = (settings.textures || []).map((u, i) =>
      checks[i] ? u : firstValid,
    );

    if (!app) {
      loadStage = "renderer";
      canvas = document.createElement("canvas");
      // 用当前容器尺寸初始化，避免 PIXI 默认 800×600 撑爆窄容器（配合容器 min-w-0/overflow-hidden）。
      // 面板展开动画/移动 sheet 首帧可能拿到 0 尺寸：等一帧再取，仍为 0 就明确报错，
      // 不要用 1×1 画布硬启动（那会得到“模型加载成功但永远看不见”的假成功）。
      let cw = attachedEl ? Math.max(0, attachedEl.clientWidth) : 0;
      let ch = attachedEl ? Math.max(0, attachedEl.clientHeight) : 0;
      for (let i = 0; attachedEl && (cw < 2 || ch < 2) && i < 12; i++) {
        await new Promise((r) => window.setTimeout(r, 50));
        cw = Math.max(0, attachedEl.clientWidth);
        ch = Math.max(0, attachedEl.clientHeight);
      }
      if (attachedEl && (cw < 2 || ch < 2)) {
        throw new Error(
          `舞台尺寸为 0（canvas 容器 ${cw}×${ch}）：面板未展开/父级 display:none 时无法初始化 WebGL`,
        );
      }
      if (!attachedEl) {
        console.warn("[live2d][renderer] 未 attach 容器，先以 1×1 初始化，attach 后 fit");
      }
      cw = Math.max(1, cw || 1);
      ch = Math.max(1, ch || 1);
      // 低性能设备降级：分辨率固定 1x（不跟随 devicePixelRatio）+ 关闭抗锯齿，显著降低 GPU/CPU 负载
      lowPerf = isLowPerfDevice();
      app = new PIXI.Application({
        view: canvas,
        transparent: true,
        antialias: !lowPerf,
        autoStart: true,
        // 关键：必须与 pixi-live2d-display 的 Live2DModel.update（内部注册在
        // PIXI.Ticker.shared）共用同一 ticker。否则渲染跑在独立的 app.ticker 上，
        // 与 Ticker.shared 是两个各自 rAF 的循环——每帧交替执行，渲染经常读到
        // 「模型 idle 刚把口型置 0、lipSync 还没来得及设值」的中间态 → 口型闪烁
        // （实测 draw 探针相邻帧跳变最大 0.634，朗读时嘴大幅抖动）。
        // sharedTicker 后同一循环内顺序固定：render(读上一帧 lipSync 值)→模型
        // update→lipSync(设新值)，渲染始终读到平滑连续的口型值。
        sharedTicker: true,
        width: cw,
        height: ch,
        resolution: clampResolution(
          lowPerf
            ? 1
            : Math.min(
                Math.max(1, window.devicePixelRatio || 1),
                // 沉浸全屏（centerVertically）钳制 ≤1.5 减 GPU 负载；其余 ≤2x（Retina 足够）
                centerVertically ? 1.5 : 2,
              ),
          cw,
          ch,
        ),
        autoDensity: true,
      });
      app.stage.sortableChildren = true;
      // 像素预算二次校验（P1-4）：真实 backing store 必须 ≤6.4 MB
      applyRenderSize(cw, ch);
      // 场景化帧率（P1-1）：idle 30fps / 动效 60fps（低端设备恒定 30fps）
      applySceneMode();
      if (attachedEl) attachedEl.appendChild(canvas);
      // WebGL 上下文丢失恢复（P0-4）与帧率/首帧埋点（P0-1）
      bindContextEvents(canvas);
      bindFrameMetrics(app);
      // 同步 ticker 状态：app 是 autoStart 起来的，这里把「运行中」标记与档位写实，
      // 否则遮挡/隐藏时 syncTicker 会以为 ticker 没在跑，暂停不生效（P1-1）。
      tickerRunning = true;
      syncTicker();
      metrics.measure("renderer-ready", performance.now() - startedAt);
    }

    loadStage = "model";
    let m: any = null;
    let modelError: unknown = null;
    // 弱网/边缘缓存冷启动时偶发一次 XHR 断连：自动重试一次，仍失败才进入错误态。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        m = await Live2DModel.from(settings);
        modelError = null;
        break;
      } catch (e) {
        modelError = e;
        if (attempt === 0 && loadId === modelLoadId) {
          console.warn("[live2d][model] 首次加载失败，600ms 后重试一次", e, {
            model: clean,
            url: settings.model,
          });
          await new Promise((r) => window.setTimeout(r, 600));
          if (loadId !== modelLoadId) return;
        }
      }
    }
    if (!m && modelError) throw modelError;
    if (loadId !== modelLoadId) {
      // 丢弃的中间态模型：先摘贴图 URL 再销毁并回收显存（否则缓存常驻）
      const staleUrls = collectTextureUrls(m);
      m.destroy({ texture: false, baseTexture: false });
      releaseOwnTextures(staleUrls);
      return;
    }
    // 模型实例完整性：pixi-live2d-display 在资源损坏/CORS/运行时缺失时可能 resolve 一个空壳，
    // 只靠后续 fit 会得到“状态 ready 但画面空白”，这里直接判失败。
    if (!m || !m.internalModel) {
      throw new Error("Live2DModel.from 返回空模型（internalModel 缺失）");
    }
    if (!Number.isFinite(m.width) || !Number.isFinite(m.height)) {
      throw new Error("模型尺寸不是有效数字（width/height 无效）");
    }
    // 旧模型在新模型就绪后才淡出（不“啪”地消失，也不在下载期间留白）→ 交叉淡化，无突兀空窗
    const hadPrevious = !!model;
    fadeOutOldModel();
    model = m;
    // 记录本模型贴图 URL：切角色/丢弃时据此精确回收 TextureCache
    currentTextureUrls = collectTextureUrls(m);
    metrics.measure("model-ready", performance.now() - startedAt);
    metrics.recordLoad(clean, performance.now() - startedAt, true);
    // 新模型未 hook 过 internalModel.update：下次朗读时重新 hook（旧模型的 hook 随其销毁失效）
    lipSyncUpdateHooked = false;
    // 记录基础（未缩放）尺寸：model.width 会随 scale 变化，用它算缩放会产生反馈漂移（拖拽占比出错根因）
    modelBaseW = m.internalModel?.width || m.width || 1;
    modelBaseH = m.internalModel?.height || m.height || 1;
    try {
      m.autoInteract = false;
      m.interactive = false;
    } catch {}
    m.anchor.set(0.5, 0.5);
    // 切换角色/重载时重置用户拖拽旋转（新模型姿态从 0 开始）
    userRot = 0;
    try {
      m.rotation = 0;
    } catch {}
    // 缓存模型本地边界顶部偏移（拖拽中动作变形不再导致 model.y 跳动闪烁）
    try {
      const b = m.getLocalBounds ? m.getLocalBounds() : null;
      if (b && Number.isFinite(b.top)) baseTopOffset = b.top || 0;
    } catch {
      baseTopOffset = 0;
    }
    lastFitW = 0; // 强制下次 fit 执行（新模型按新尺寸适配）
    lastFitH = 0;
    // 首次加载：直接以不透明加入（加载态撤下的同一帧就能看到角色，避免 340ms 淡入造成“空白闪烁”）；
    // 切换角色：alpha 0 淡入，与旧模型交叉淡化。
    try {
      m.alpha = hadPrevious ? 0 : 1;
    } catch {}
    app.stage.addChild(m);
    if (hadPrevious) fadeModelIn(m);

    // 禁用自动空闲动作：否则空闲动画每帧覆盖表情参数，表情看不出变化
    try {
      const mm = m?.internalModel?.motionManager;
      if (mm) {
        mm.stopAllMotions?.();
        if (mm.groups) mm.groups.idle = undefined;
      }
    } catch {}
    // 探测模型真实存在的表情参数（Cubism2 getParamIndex），表情只作用于存在的参数
    try {
      const core = m?.internalModel?.coreModel;
      if (core && typeof core.getParamIndex === "function") {
        const set = new Set<string>();
        for (const p of Object.values(EMOTION_PRESETS)) {
          for (const id of Object.keys(p.params)) {
            try {
              if (core.getParamIndex(id) >= 0) set.add(id);
            } catch {}
          }
        }
        availableParams = set;
      }
    } catch {}

    // 记录模型自带动作名（用于情感→动作播放的真实控制）
    motionNames = new Set(Object.keys(settings.motions));
    // 后台预取常用动作文件（降低首次播放动作的网络延迟；低性能设备跳过）
    prefetchMotions(settings, motionNames);
    // 预取表情文件（如有），降低首次切换表情的网络延迟
    prefetchExpressions(settings);

    loadStage = "fit";
    // 模型就绪后立即适配（不要只依赖 150ms 去抖：首帧必须落在正确尺寸上）
    scheduleFit(true);
    if (!modelBaseW || !modelBaseH || modelBaseW < 10 || modelBaseH < 10) {
      throw new Error(
        `模型基础尺寸异常（${modelBaseW}×${modelBaseH}）：可能是 .moc 损坏或模型没有可绘制区域`,
      );
    }
    setState({
      status: "ready",
      error: undefined,
      errorStage: undefined,
      errorDetail: undefined,
      modelName: clean,
    });
    // 首帧埋点：下一帧渲染完成后记录（口径见 live2dMetrics）
    firstFramePending = true;
    refreshVram();
    startAmbient();
    if (state.emotion !== "neutral") setEmotion(state.emotion);
    console.info("[live2d][ready] 模型渲染就绪", {
      model: clean,
      size: `${Math.round(modelBaseW)}×${Math.round(modelBaseH)}`,
      canvas: canvas ? `${canvas.width}×${canvas.height}` : null,
      container: attachedEl
        ? `${attachedEl.clientWidth}×${attachedEl.clientHeight}`
        : null,
      elapsedMs: Math.round(performance.now() - startedAt),
    });
    // poster 必须是“渲染帧”：等渲染器真正画完一帧再截，避免截到空画面。
    // 成功渲染后才有 poster，加载中/失败时只有中性占位，绝不会出现 textures 图集。
    const posterLoadId = loadId;
    const capture = () => capturePoster(posterLoadId);
    try {
      app.renderer.once("postrender", capture);
    } catch {
      /* 忽略 */
    }
    window.setTimeout(capture, 400);
    // ready 之后的空画面 watchdog：状态 ready 但模型没有可绘制尺寸时，
    // 直接把真实原因暴露出来，而不是让用户看一块空白 canvas。
    window.setTimeout(() => {
      if (loadId !== modelLoadId || model !== m || state.status !== "ready") return;
      const w = typeof m.width === "number" ? m.width : 0;
      const h = typeof m.height === "number" ? m.height : 0;
      if (w < 2 || h < 2) {
        failLoad(loadId, "fit", new Error(`模型已加载但显示尺寸为 ${w}×${h}`), {
          model: clean,
          baseSize: `${modelBaseW}×${modelBaseH}`,
        });
      }
    }, 1500);
  } catch (e) {
    if (loadId === modelLoadId) {
      metrics.recordError("model-load");
      metrics.recordLoad(clean, performance.now() - startedAt, false);
      // 只有渲染器创建失败时才额外探测 WebGL，避免在成功路径上创建/销毁探测上下文
      let error: unknown = e;
      let webglOk = true;
      if (loadStage === "renderer") {
        try {
          assertWebGL();
        } catch (webglError) {
          webglOk = false;
          error = webglError;
        }
      }
      failLoad(loadId, loadStage, error, {
        url: loadUrl,
        elapsedMs: Math.round(performance.now() - startedAt),
        container: attachedEl
          ? { w: attachedEl.clientWidth, h: attachedEl.clientHeight }
          : null,
        webgl: webglOk,
      });
    }
  } finally {
    window.clearTimeout(timeout);
  }
}

// ---- 让角色更"活"：眨眼 + 随机小动作（情绪表达中自动让位）----
const AMBIENT_MOTIONS = [
  "idle01",
  "idle02",
  "idle03",
  "nod01",
  "nod02",
  "eeto01",
  "jaan01",
  "wink01",
  "wink02",
  "niyaniya01",
  "smile01",
  "sing01",
  "bye01",
  "shame01",
  "shame02",
  "look01",
  "look02",
];

function startAmbient(): void {
  if (blinkTimer) clearTimeout(blinkTimer);
  if (ambientTimer) clearTimeout(ambientTimer);
  const scheduleBlink = () => {
    blinkTimer = window.setTimeout(
      () => {
        blinkTimer = null;
        blink();
        scheduleBlink();
      },
      2000 + Math.random() * 4000,
    );
  };
  const scheduleMove = () => {
    ambientTimer = window.setTimeout(
      () => {
        ambientTimer = null;
        playAmbientMotion();
        scheduleMove();
      },
      3000 + Math.random() * 4000, // 3~7s 一个随机小动作，更活泼灵动
    );
  };
  scheduleBlink();
  scheduleMove();
}

function stopAmbient(): void {
  if (blinkTimer) clearTimeout(blinkTimer);
  if (ambientTimer) clearTimeout(ambientTimer);
  blinkTimer = null;
  ambientTimer = null;
  if (blinkId) cancelAnimationFrame(blinkId);
  blinkId = 0;
}

// ---- 说话模式环境动画（朗读期间保留眨眼+身体微动，不让角色"死站着"）----
let speakBlinkTimer: number | null = null;
let speakSwayId = 0;

function startSpeakingAmbient(): void {
  // 说话期间眨眼继续（保持角色灵动，不像木偶）
  const scheduleBlink = () => {
    speakBlinkTimer = window.setTimeout(
      () => {
        speakBlinkTimer = null;
        blink();
        scheduleBlink();
      },
      2000 + Math.random() * 4000,
    );
  };
  scheduleBlink();
  // 身体微摇摆：模拟真人说话时重心微调（±2° ParamBodyAngleZ，~3s 周期）
  startSpeakingSway();
}

function stopSpeakingAmbient(): void {
  if (speakBlinkTimer) clearTimeout(speakBlinkTimer);
  speakBlinkTimer = null;
  stopSpeakingSway();
}

function startSpeakingSway(): void {
  if (speakSwayId) cancelAnimationFrame(speakSwayId);
  const core = getCoreModel();
  if (!core) return;
  // 借鉴官方 Cubism2InternalModel.updateNaturalMovements：呼吸+多角度正弦联动
  const hasBreath = paramExists(core, "ParamBreath");
  const hasAngleX = paramExists(core, "ParamAngleX");
  const hasAngleY = paramExists(core, "ParamAngleY");
  const hasAngleZ = paramExists(core, "ParamAngleZ");
  const hasBodyX = paramExists(core, "ParamBodyAngleX");
  if (!hasBreath && !hasAngleX && !hasAngleY && !hasAngleZ && !hasBodyX) return;
  // Randomized phase offsets +-20% amplitude jitter per session (not robotic)
  const px = Math.random() * Math.PI * 2;
  const py = Math.random() * Math.PI * 2;
  const pz = Math.random() * Math.PI * 2;
  const pb = Math.random() * Math.PI * 2;
  const pr = Math.random() * Math.PI * 2;
  const aj = 0.8 + Math.random() * 0.4;
  const start = performance.now();
  const step = (now: number) => {
    if (!lipSyncActive) {
      speakSwayId = 0;
      if (hasAngleX)
        try {
          core.setParamFloat("ParamAngleX", 0);
        } catch {}
      if (hasAngleY)
        try {
          core.setParamFloat("ParamAngleY", 0);
        } catch {}
      if (hasAngleZ)
        try {
          core.setParamFloat("ParamAngleZ", 0);
        } catch {}
      if (hasBodyX)
        try {
          core.setParamFloat("ParamBodyAngleX", 0);
        } catch {}
      if (hasBreath)
        try {
          core.setParamFloat("ParamBreath", 0.5);
        } catch {}
      return;
    }
    const t = ((now - start) / 1000) * 2 * Math.PI;
    const a = 0.7 * aj;
    if (hasAngleX)
      try {
        core.setParamFloat("ParamAngleX", 15 * Math.sin(t / 6.53 + px) * a);
      } catch {}
    if (hasAngleY)
      try {
        core.setParamFloat("ParamAngleY", 8 * Math.sin(t / 3.53 + py) * a);
      } catch {}
    if (hasAngleZ)
      try {
        core.setParamFloat("ParamAngleZ", 10 * Math.sin(t / 5.53 + pz) * a);
      } catch {}
    if (hasBodyX)
      try {
        core.setParamFloat("ParamBodyAngleX", 4 * Math.sin(t / 15.53 + pb) * a);
      } catch {}
    if (hasBreath)
      try {
        core.setParamFloat("ParamBreath", 0.5 + 0.5 * Math.sin(t / 3.23 + pr));
      } catch {}
    speakSwayId = requestAnimationFrame(step);
  };
  speakSwayId = requestAnimationFrame(step);
}

function stopSpeakingSway(): void {
  if (speakSwayId) cancelAnimationFrame(speakSwayId);
  speakSwayId = 0;
  const core = getCoreModel();
  if (!core) return;
  if (paramExists(core, "ParamAngleX"))
    try {
      core.setParamFloat("ParamAngleX", 0);
    } catch {}
  if (paramExists(core, "ParamAngleY"))
    try {
      core.setParamFloat("ParamAngleY", 0);
    } catch {}
  if (paramExists(core, "ParamAngleZ"))
    try {
      core.setParamFloat("ParamAngleZ", 0);
    } catch {}
  if (paramExists(core, "ParamBodyAngleX"))
    try {
      core.setParamFloat("ParamBodyAngleX", 0);
    } catch {}
  if (paramExists(core, "ParamBreath"))
    try {
      core.setParamFloat("ParamBreath", 0.5);
    } catch {}
}

/** 快速眨眼（ParamEyeLOpen/ParamEyeROpen），仿官方 Live2DEyeBlink 状态机：
 *  Idle(2-6s)→Closing(100ms)→Closed(50ms)→Opening(150ms)→Idle */
function blink(): void {
  if (!attachedEl) return;
  const core = getCoreModel();
  if (!core || !availableParams) return;
  const hasL = availableParams.has("ParamEyeLOpen");
  const hasR = availableParams.has("ParamEyeROpen");
  if (!hasL && !hasR) return;
  const getV = (id: string): number => {
    try {
      const v = core.getParamFloat ? core.getParamFloat(id) : 1;
      return typeof v === "number" && Number.isFinite(v) ? v : 1;
    } catch {
      return 1;
    }
  };
  const fromL = hasL ? getV("ParamEyeLOpen") : 1;
  const fromR = hasR ? getV("ParamEyeROpen") : 1;
  const CLOSE = 100,
    SHUT = 50,
    OPEN = 150;
  const total = CLOSE + SHUT + OPEN;
  const start = performance.now();
  if (blinkId) cancelAnimationFrame(blinkId);
  const step = (now: number) => {
    const el = Math.min(total, now - start);
    let v: number;
    if (el < CLOSE) {
      v = 1 - el / CLOSE;
    } else if (el < CLOSE + SHUT) {
      v = 0;
    } else {
      v = (el - CLOSE - SHUT) / OPEN;
    }
    if (hasL) {
      try {
        core.setParamFloat("ParamEyeLOpen", fromL * v);
      } catch {}
    }
    if (hasR) {
      try {
        core.setParamFloat("ParamEyeROpen", fromR * v);
      } catch {}
    }
    if (el < total) blinkId = requestAnimationFrame(step);
    else blinkId = 0;
  };
  blinkId = requestAnimationFrame(step);
}

/** 情绪空闲时随机播一个小动作（让角色不像木偶） */
function playAmbientMotion(): void {
  if (!attachedEl || !model) return;
  const names = motionNames;
  if (!names) return;
  if (state.emotion !== "neutral") return; // 情绪表达中不打扰
  if (Date.now() - lastEmotionAt < 2500) return; // 情绪刚复位，给点安静
  const pool = AMBIENT_MOTIONS.filter((n) => names.has(n));
  if (!pool.length) return;
  // 避免连续两次同一个动作（看起来只会一个动作）
  let name = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1 && name === lastAmbientMotion) {
    name = pool[(pool.indexOf(name) + 1) % pool.length];
  }
  lastAmbientMotion = name;
  try {
    // NORMAL：ambient 小动作让位给情绪（FORCE）与 AI 指令（FORCE）
    model.motion(name, 0, MOTION_PRIORITY_NORMAL).catch(() => {});
    markActive(900);
  } catch {}
}

/**
 * 动作预取分层（P1-3）：
 *  - 首屏层：只预取 neutral（idle）动作，最多 3 个文件——模型刚出现时可能立刻要播；
 *  - 按需层：切换情绪时只预取「该情绪」的动作候选，其它情绪/环境动作一律等真正播放时再拉。
 * 之前一次把全部情绪 + 环境动作（486 KB）在加载完成瞬间全部预热，首屏白付 300+ KB 流量，
 * 且大量动作整个会话都不会用到。
 */
/** 当前模型的 motions 表（按需预取用；换模型时更新） */
let modelMotions: Record<string, { file: string }[]> | null = null;
/** 已预热过的 URL（同一 URL 不重复请求） */
const warmedUrls = new Set<string>();
/** 预热并发上限（避免和模型/贴图抢带宽） */
const PREFETCH_CONCURRENCY = 2;
/** 首屏层最多预取的动作文件数 */
const FIRST_SCREEN_MOTION_MAX = 3;

/** 预热单个 URL 并记录实际字节（同源代理可读响应体；失败静默） */
function warmUrl(u: string, tier: string): Promise<void> {
  if (!u || warmedUrls.has(u)) return Promise.resolve();
  warmedUrls.add(u);
  try {
    return fetch(u)
      .then(async (res) => {
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        metrics.recordPrefetch(buf.byteLength, tier);
      })
      .catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/** 并发受限的批量预热 */
function warmBatch(urls: string[], tier: string): void {
  const list = urls.filter(Boolean);
  let i = 0;
  const next = () => {
    if (i >= list.length) return;
    const u = list[i++];
    warmUrl(u, tier).finally(next);
  };
  for (let k = 0; k < PREFETCH_CONCURRENCY && k < list.length; k++) next();
}

/** 首屏层：neutral（idle）动作文件（最多 FIRST_SCREEN_MOTION_MAX 个） */
function firstScreenMotionUrls(
  motions: Record<string, { file: string }[]> | null,
  names: Set<string> | null,
): string[] {
  if (!motions) return [];
  const urls: string[] = [];
  for (const n of EMOTION_MOTIONS.neutral) {
    if (names && !names.has(n)) continue;
    const f = motions[n]?.[0]?.file;
    if (f && !urls.includes(f)) urls.push(f);
    if (urls.length >= FIRST_SCREEN_MOTION_MAX) break;
  }
  return urls;
}

/**
 * 首屏动作预取：只拉 neutral 候选（其余按需）。
 * 低端设备同样保留这一层（≤3 个小文件），但不再预取其它情绪。
 */
function prefetchMotions(settings: any, names: Set<string> | null): void {
  try {
    modelMotions = settings?.motions || null;
    warmedUrls.clear();
    if (!modelMotions) return;
    warmBatch(firstScreenMotionUrls(modelMotions, names), "first-screen");
  } catch {
    /* 预取失败不影响模型 */
  }
}

/** 按需预取：切换情绪时只预热该情绪的动作候选（最多 2 个，低端设备跳过） */
function prefetchEmotionMotions(emotion: Emotion): void {
  try {
    if (!modelMotions || lowPerf) return;
    const names = motionNames;
    const urls: string[] = [];
    for (const n of EMOTION_MOTIONS[emotion] || []) {
      if (names && !names.has(n)) continue;
      const f = modelMotions[n]?.[0]?.file;
      if (f && !urls.includes(f)) urls.push(f);
      if (urls.length >= 2) break;
    }
    if (urls.length) warmBatch(urls, "emotion");
  } catch {
    /* 预取失败不影响模型 */
  }
}

/**
 * 预取表情文件（后台预热浏览器缓存，降低首次切换表情的网络延迟）。
 * 表情 .exp.json 很小（<2 KB），保留整表预热。
 */
function prefetchExpressions(settings: any): void {
  try {
    const urls = ((settings?.expressions || []) as { file: string }[]).map(
      (e) => e.file,
    );
    warmBatch(urls, "expressions");
  } catch {
    /* 预取失败不影响模型 */
  }
}

/** 旧模型平滑淡出后销毁（切换角色/重载不突兀）；新模型淡入时两者交叉淡化 */
function fadeOutOldModel(): void {
  if (fadingModel) {
    // 极端情况（连续快速切角）：上一轮淡出未完成就被新加载打断 → 立即销毁并回收贴图
    const staleUrls = collectTextureUrls(fadingModel);
    try {
      app?.stage?.removeChild(fadingModel);
      fadingModel.destroy({ texture: false, baseTexture: false });
    } catch {}
    fadingModel = null;
    releaseOwnTextures(staleUrls);
  }
  if (!model) return;
  const oldM = model;
  const oldUrls = collectTextureUrls(oldM);
  model = null; // 先摘引用，避免淡出期间被误用/二次销毁
  fadingModel = oldM;
  // 当前模型已切换：旧贴图不再需要，淡出结束后立即回收显存（不等 GC）
  currentTextureUrls = [];
  const start = performance.now();
  const DURATION = 240;
  markActive(DURATION + 120);
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / DURATION);
    try {
      oldM.alpha = Math.max(0, 1 - t);
    } catch {}
    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      try {
        app?.stage?.removeChild(oldM);
        oldM.destroy({ texture: false, baseTexture: false });
      } catch {}
      if (fadingModel === oldM) fadingModel = null;
      releaseOwnTextures(oldUrls);
    }
  };
  requestAnimationFrame(step);
}

/** 角色切换/首次加载淡入（alpha 0→1，不生硬） */
function fadeModelIn(m: any): void {
  if (fadeId) cancelAnimationFrame(fadeId);
  const start = performance.now();
  const DURATION = 340;
  markActive(DURATION + 120);
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / DURATION);
    const k = 1 - Math.pow(1 - t, 3); // easeOutCubic
    try {
      m.alpha = k;
    } catch {}
    if (t < 1) fadeId = requestAnimationFrame(step);
    else fadeId = 0;
  };
  fadeId = requestAnimationFrame(step);
}

// ---- 场景化帧率（P1-1）：idle 30fps / 动效 60fps / 后台与遮挡暂停 ----
// 之前 PIXI ticker 常驻 60fps：待机时角色只有呼吸与偶发眨眼，60fps 完全是白耗 GPU/电。
// 现在按「是否有动效」切档：动作/表情/淡入/拖拽/朗读期间 60fps，其余 30fps；
// 页面隐藏或容器滚出视口时直接停 ticker。
const FPS_IDLE = 30;
const FPS_ACTIVE = 60;
/** 动效窗口截止时间（performance.now() 口径） */
let activeUntil = 0;
let sceneMode: "idle" | "active" = "idle";
let sceneIdleTimer: number | null = null;

/** 当前档位对应的帧率上限（低端设备恒定 idle 档） */
function desiredFps(): number {
  if (lowPerf) return FPS_IDLE;
  return sceneMode === "active" ? FPS_ACTIVE : FPS_IDLE;
}

/** 应用当前档位到 ticker（app 未就绪时仅记录，创建后立刻生效） */
function applySceneMode(): void {
  const fps = desiredFps();
  if (app?.ticker) {
    try {
      if (app.ticker.maxFPS !== fps) app.ticker.maxFPS = fps;
    } catch {}
  }
  metrics.setScene(sceneMode, fps);
}

/**
 * 标记一段「有动效」窗口：期间升到 60fps，窗口结束后自动回落 idle 30fps。
 * 多个动效重叠时取最晚截止时间，避免前一个动作把后一个的窗口提前关掉。
 */
function markActive(durationMs = 900): void {
  const until = performance.now() + durationMs;
  if (until > activeUntil) activeUntil = until;
  if (sceneMode !== "active") {
    sceneMode = "active";
    applySceneMode();
  }
  scheduleSceneIdle();
}

function scheduleSceneIdle(): void {
  if (sceneIdleTimer) window.clearTimeout(sceneIdleTimer);
  const delay = Math.max(0, activeUntil - performance.now()) + 40;
  sceneIdleTimer = window.setTimeout(() => {
    sceneIdleTimer = null;
    // 朗读口型同步期间保持 60fps（口型抖动在 30fps 下肉眼可见）
    if (lipSyncActive) {
      markActive(600);
      return;
    }
    if (performance.now() < activeUntil) {
      scheduleSceneIdle();
      return;
    }
    if (sceneMode !== "idle") {
      sceneMode = "idle";
      applySceneMode();
    }
  }, delay);
}

// ---- 渲染循环集中控制：页面不可见 / 容器不可见 / 主线程忙时停 ticker ----
// ticker 仅在「有 attach 容器 + 页面可见 + 容器在视口内 + 未 busy」时运行。
let documentVisible = true;
let visibilityBound = false;
/** 容器是否在视口内（IntersectionObserver；窗口被其它窗口遮挡、元素滚出视口都会判 false） */
let elementVisible = true;
let io: IntersectionObserver | null = null;
/** 本轮暂停起始时间（用于埋点统计暂停时长） */
let pausedAt = 0;
/** ticker 上一轮是否在跑（用于「运行→暂停」跳变计时，避免初始未挂载被计入暂停） */
let tickerRunning = false;

function syncTicker(): void {
  if (!app?.ticker) return;
  const run = !!attachedEl && documentVisible && elementVisible && !busy;
  try {
    if (run) {
      app.ticker.start();
      applySceneMode();
      if (pausedAt) {
        metrics.recordPause(performance.now() - pausedAt);
        pausedAt = 0;
      }
    } else {
      if (tickerRunning) {
        app.ticker.stop();
        pausedAt = performance.now();
      }
    }
    tickerRunning = run;
  } catch {}
}

/** 绑定页面可见性监听（一次即可）：切后台停渲染/动画，回前台恢复 */
function bindVisibility(): void {
  if (visibilityBound) return;
  visibilityBound = true;
  document.addEventListener("visibilitychange", () => {
    documentVisible = document.visibilityState !== "hidden";
    if (documentVisible) {
      if (attachedEl) {
        startAmbient();
        startGaze();
      }
    } else {
      stopAmbient();
      stopGaze();
    }
    syncTicker();
  });
}

// ---- 点击/触摸交互：命中反应 + 拖拽旋转（参考 pixi-live2d-display hit-testing 与 live2d-widget drag）----
// 不依赖 pixi 的 autoInteract（其 auto-focus 会驱动眼睛注视，与既有 blink/gaze 冲突），
// 改为在 attach 容器上自绑 pointer 事件：
//   - 点按（位移 < 阈值）= tap → 按角色包围盒上下分头/身 → 播反应动作 + 表情
//   - 拖动（位移 ≥ 阈值）= drag → model.rotation 跟随（±MAX_USER_ROT），松开缓动回正
// 桌面鼠标与手机触摸都走 PointerEvent（两端都启用，符合用户确认）。

const TAP_DRAG_THRESHOLD_PX = 8;
/** 拖拽旋转上限（弧度，±25°），避免转得离谱 */
const MAX_USER_ROT = (25 * Math.PI) / 180;
let userRot = 0;
let userRotAnimId = 0;
let pointerActive = false;
let pointerMoved = false;
let pointerStartX = 0;
let pointerStartY = 0;
let lastHitAt = 0;
/** 交互防抖：两次命中反应的最小间隔（ms），防连点刷屏 */
const HIT_DEBOUNCE_MS = 1200;

function onPointerDown(e: PointerEvent): void {
  if (!attachedEl || !model) return;
  pointerActive = true;
  pointerMoved = false;
  pointerStartX = e.clientX;
  pointerStartY = e.clientY;
  if (userRotAnimId) cancelAnimationFrame(userRotAnimId);
  userRotAnimId = 0;
}

function onPointerMove(e: PointerEvent): void {
  if (!pointerActive || !model) return;
  const dx = e.clientX - pointerStartX;
  const dy = e.clientY - pointerStartY;
  const dist = Math.hypot(dx, dy);
  if (!pointerMoved) {
    if (dist < TAP_DRAG_THRESHOLD_PX) return;
    pointerMoved = true; // 超过阈值 → 判定为拖拽（不再算 tap）
  }
  userRot = Math.max(-MAX_USER_ROT, Math.min(MAX_USER_ROT, dx * 0.008));
  try {
    model.rotation = userRot;
  } catch {}
  markActive(250); // 拖拽跟随需要 60fps
}

function onPointerUp(e: PointerEvent): void {
  if (!pointerActive) return;
  pointerActive = false;
  const wasTap = !pointerMoved;
  pointerMoved = false;
  if (wasTap) {
    handleTap(e.clientX, e.clientY);
  }
  easeRotBack();
}

/** 点按命中：按角色包围盒分头/身 → 反应动作 + 表情（防连点） */
function handleTap(clientX: number, clientY: number): void {
  if (!attachedEl || !model) return;
  const now = performance.now();
  if (now - lastHitAt < HIT_DEBOUNCE_MS) return;
  lastHitAt = now;
  const r = attachedEl.getBoundingClientRect();
  if (!r.width || !r.height) return;
  // 逻辑坐标 == CSS 像素（autoDensity）；model.x/y 即画布内中心
  const px = clientX - r.left;
  const py = clientY - r.top;
  const s = model.scale?.x ?? 1;
  const region = resolveHitRegion(
    px,
    py,
    model.x,
    model.y,
    modelBaseW * s,
    modelBaseH * s,
  );
  if (!region) return;
  const reaction = pickTapReaction(region);
  // setEmotion 会播放对应情绪动作（EMOTION_MOTIONS）——与 TAP_REACTIONS 动作一致，
  // 直接复用避免重复播动作；参数表情叠加由 setEmotion 内部完成。
  setEmotion(reaction.emotion);
}

/** 松开后把旋转缓动回正（spring 感，控制权还给动作播放） */
function easeRotBack(): void {
  if (userRotAnimId) cancelAnimationFrame(userRotAnimId);
  const from = userRot;
  if (Math.abs(from) < 0.001) return;
  markActive(450); // 回正缓动期间保持 60fps
  const start = performance.now();
  const DURATION = 500;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / DURATION);
    const k = 1 - Math.pow(1 - t, 3); // easeOutCubic
    userRot = from * (1 - k);
    try {
      if (model) model.rotation = userRot;
    } catch {}
    if (t < 1) userRotAnimId = requestAnimationFrame(step);
    else userRotAnimId = 0;
  };
  userRotAnimId = requestAnimationFrame(step);
}

function setupInteraction(): void {
  if (!attachedEl) return;
  attachedEl.addEventListener("pointerdown", onPointerDown);
  attachedEl.addEventListener("pointermove", onPointerMove);
  attachedEl.addEventListener("pointerup", onPointerUp);
  attachedEl.addEventListener("pointercancel", onPointerUp);
}

function teardownInteraction(): void {
  if (!attachedEl) return;
  attachedEl.removeEventListener("pointerdown", onPointerDown);
  attachedEl.removeEventListener("pointermove", onPointerMove);
  attachedEl.removeEventListener("pointerup", onPointerUp);
  attachedEl.removeEventListener("pointercancel", onPointerUp);
  pointerActive = false;
  if (userRotAnimId) cancelAnimationFrame(userRotAnimId);
  userRotAnimId = 0;
}

// ---- 挂载 / 卸载 ----
export function attach(container: HTMLElement): void {
  const prev = attachedEl;
  if (prev && prev !== container) {
    // 换挂载点：先把旧容器的交互监听摘干净，避免同一 canvas 被两个容器争用
    // （只保留一个有效挂载点，canvas 搬到新容器，旧容器不再接收 pointer 事件）
    pauseForElement(prev);
  }
  attachedEl = container;
  ensureMetricsHook();
  if (canvas) {
    try {
      container.appendChild(canvas);
    } catch {}
  }
  scheduleFit();
  if (!ro && typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => scheduleFit());
  }
  if (ro) {
    try {
      if (prev && prev !== container) ro.unobserve(prev);
      ro.observe(container);
    } catch {}
  }
  // 遮挡/滚出视口即停渲染（P1-1）：IntersectionObserver 只观察当前挂载点
  if (!io && typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        elementVisible = e ? e.isIntersecting : true;
        if (elementVisible) {
          if (attachedEl) {
            startAmbient();
            startGaze();
          }
        } else {
          stopAmbient();
          stopGaze();
        }
        syncTicker();
      },
      { threshold: 0 },
    );
  }
  if (io) {
    try {
      io.disconnect();
      io.observe(container);
    } catch {}
  }
  bindVisibility();
  setupInteraction();
  startAmbient();
  startGaze();
  syncTicker(); // 有容器 + 可见 + 未 busy → 恢复渲染
}

/** 摘掉某个容器上的交互监听（换挂载点/卸载时用，保证只有一个挂载点在监听） */
function pauseForElement(el: HTMLElement): void {
  try {
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", onPointerUp);
    el.removeEventListener("pointercancel", onPointerUp);
  } catch {}
  pointerActive = false;
  if (userRotAnimId) cancelAnimationFrame(userRotAnimId);
  userRotAnimId = 0;
}

export function detach(container: HTMLElement): void {
  if (attachedEl === container) attachedEl = null;
  if (io) {
    try {
      io.unobserve(container);
    } catch {}
  }
  if (canvas && canvas.parentElement === container) {
    try {
      container.removeChild(canvas);
    } catch {}
  }
  stopAmbient();
  stopGaze();
  teardownInteraction();
  syncTicker(); // 无 attach 容器 → 停 PIXI 渲染，避免白耗 GPU
}

/**
 * 主线程繁忙降级（低性能设备在 AI 流式生成期间调用）：
 * 暂停 PIXI 渲染循环与 ambient 小动作，把主线程让给 React 重渲染；结束后恢复。
 * 非低性能设备帧率/分辨率足够，一般不调用，调用也无害。
 */
export function setLive2dBusy(v: boolean): void {
  if (busy === v) return;
  busy = v;
  if (!app) return;
  if (v) {
    stopAmbient();
  } else if (documentVisible && attachedEl) {
    startAmbient();
  }
  syncTicker();
}

export function dispose(): void {
  if (ro) {
    try {
      ro.disconnect();
    } catch {}
    ro = null;
  }
  if (io) {
    try {
      io.disconnect();
    } catch {}
    io = null;
  }
  if (sceneIdleTimer) {
    window.clearTimeout(sceneIdleTimer);
    sceneIdleTimer = null;
  }
  if (fitTimer) {
    window.clearTimeout(fitTimer);
    fitTimer = null;
  }
  elementVisible = true;
  tickerRunning = false;
  pausedAt = 0;
  stopAmbient();
  if (animationId) cancelAnimationFrame(animationId);
  if (fadeId) cancelAnimationFrame(fadeId);
  if (sequenceTimer) {
    clearTimeout(sequenceTimer);
    sequenceTimer = null;
  }
  if (resetTimer) clearTimeout(resetTimer);
  if (contextRecoverTimer) {
    clearTimeout(contextRecoverTimer);
    contextRecoverTimer = null;
  }
  // 收集贴图 URL：销毁后按 URL 精确回收 TextureCache，释放显存（P0-3）
  const ownedUrls = new Set<string>();
  for (const u of currentTextureUrls) ownedUrls.add(u);
  for (const u of collectTextureUrls(fadingModel)) ownedUrls.add(u);
  for (const u of collectTextureUrls(model)) ownedUrls.add(u);
  if (fadingModel) {
    try {
      app?.stage?.removeChild(fadingModel);
      fadingModel.destroy();
    } catch {}
    fadingModel = null;
  }
  if (model) {
    try {
      model.destroy();
    } catch {}
    model = null;
  }
  if (canvas) {
    try {
      canvas.removeEventListener("webglcontextlost", onContextLost, false);
      canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
    } catch {}
  }
  if (app) {
    try {
      app.destroy(true, { children: true, texture: true, baseTexture: true });
    } catch {}
    app = null;
  }
  currentTextureUrls = [];
  releaseTextures(engineCache?.PIXI, [...ownedUrls], []);
  refreshVram();
  frameMetricsBound = false;
  contextLostAt = 0;
  contextRebuilds = 0;
  staticOnly = false;
  firstFramePending = false;
  if (canvas) {
    canvas = null;
  }
  stopSpeaking();
  stopSpeakingAmbient();
  stopGaze();
  teardownInteraction();
  // 清理音频口型资源（AudioContext/Audio 元素）
  disconnectAudioNodes();
  audioEl = null;
  audioAnalyser = null;
  audioEndedCb = null;
  if (audioCtx) {
    try {
      audioCtx.close();
    } catch {}
    audioCtx = null;
  }
  if (cmdAnimId) cancelAnimationFrame(cmdAnimId);
  cmdAnimId = 0;
  if (lookAnimId) cancelAnimationFrame(lookAnimId);
  lookAnimId = 0;
  attachedEl = null;
  setState({
    status: "idle",
    emotion: "neutral",
    modelName: "",
    poster: undefined,
    degraded: undefined,
  });
}

// ---- AI 动作指令执行（[PARAM:…] / [MOTION:…] / [EXPRESSION:…]）----
// 解析由 live2d.ts 的 parseActionCommands 完成；这里只负责执行：
//   参数 → 平滑插值（独立 cmdAnimId，与表情动画互不打断）
//   动作 → 播模型自带动作（存在才播）
//   表情预设 → 切换（模型有才切）

let cmdAnimId = 0;
/** [LOOK:] 头部视线动画 id（结束时回正） */
let lookAnimId = 0;

function paramExists(core: any, id: string): boolean {
  try {
    return (
      typeof core.getParamIndex === "function" && core.getParamIndex(id) >= 0
    );
  } catch {
    return false;
  }
}

/** 执行 AI 回复里的动作指令（参数/动作/表情预设），无指令则什么都不做 */
export function applyActionCommands(text: string): void {
  const cmds = parseActionCommands(text);
  if (
    !cmds.params.length &&
    !cmds.motion &&
    !cmds.expression &&
    !cmds.emotion &&
    !cmds.look
  )
    return;
  // 情绪：走统一预设（参数表情 + 模型动作）
  if (cmds.emotion) setEmotion(cmds.emotion);
  // 动作：只播模型真实存在的动作（FORCE 优先级，不被 ambient 打断）
  if (cmds.motion && motionNames?.has(cmds.motion) && model?.motion) {
    try {
      model.motion(cmds.motion, 0, MOTION_PRIORITY_FORCE).catch(() => {});
    } catch {}
  }
  // 表情预设：pixi-live2d-display 的 model.expression(name)
  if (cmds.expression && typeof model?.expression === "function") {
    try {
      model.expression(cmds.expression).catch(() => {});
    } catch {}
  }
  // 视线：驱动 ParamAngleX/Y 短时转头/点头（不打断动作；结束后回正）
  if (cmds.look) {
    applyLook(cmds.look);
  }
  // 参数：平滑插值到目标值（只作用于真实存在的参数）
  const core = getCoreModel();
  if (!core || !cmds.params.length) return;
  const targets = cmds.params.filter((p) => paramExists(core, p.id));
  if (!targets.length) return;
  const from: Record<string, number> = {};
  for (const p of targets) {
    try {
      const v = core.getParamFloat ? core.getParamFloat(p.id) : 0;
      from[p.id] = typeof v === "number" && Number.isFinite(v) ? v : 0;
    } catch {
      from[p.id] = 0;
    }
  }
  const duration = 420;
  const start = performance.now();
  if (cmdAnimId) cancelAnimationFrame(cmdAnimId);
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    const k = easeInOutCubic(t);
    for (const p of targets) {
      const f = from[p.id] ?? 0;
      try {
        core.setParamFloat(p.id, f + (p.value - f) * k);
      } catch {}
    }
    if (t < 1) cmdAnimId = requestAnimationFrame(step);
    else cmdAnimId = 0;
  };
  cmdAnimId = requestAnimationFrame(step);
}

/** 视线指令执行：ParamAngleX/Y 平滑转到位 → 保持 ~900ms → 缓动回正（不打断动作/表情） */
function applyLook(dir: LookDirection): void {
  const core = getCoreModel();
  if (!core) return;
  const hasX = paramExists(core, "ParamAngleX");
  const hasY = paramExists(core, "ParamAngleY");
  if (!hasX && !hasY) return;
  const target = LOOK_TARGETS[dir] || LOOK_TARGETS.center;
  if (lookAnimId) cancelAnimationFrame(lookAnimId);
  const EASE = 260;
  const HOLD = 900;
  const BACK = 360;
  const read = (id: string): number => {
    try {
      const v = core.getParamFloat ? core.getParamFloat(id) : 0;
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  const fromX = hasX ? read("ParamAngleX") : 0;
  const fromY = hasY ? read("ParamAngleY") : 0;
  const start = performance.now();
  const step = (now: number) => {
    const el = now - start;
    // 阶段一：ease 到目标；阶段二：保持；阶段三：回正
    let x = fromX;
    let y = fromY;
    if (el < EASE) {
      const k = easeInOutCubic(el / EASE);
      x = fromX + (target.x - fromX) * k;
      y = fromY + (target.y - fromY) * k;
    } else if (el < EASE + HOLD) {
      x = target.x;
      y = target.y;
    } else if (el < EASE + HOLD + BACK) {
      const k = easeInOutCubic((el - EASE - HOLD) / BACK);
      x = target.x * (1 - k);
      y = target.y * (1 - k);
    } else {
      lookAnimId = 0;
      x = 0;
      y = 0;
    }
    if (hasX) {
      try {
        core.setParamFloat("ParamAngleX", x);
      } catch {}
    }
    if (hasY) {
      try {
        core.setParamFloat("ParamAngleY", y);
      } catch {}
    }
    if (lookAnimId !== 0) lookAnimId = requestAnimationFrame(step);
  };
  lookAnimId = requestAnimationFrame(step);
  markActive(500); // 视线转动的缓动需要 60fps
}

// ---- 口型同步（真实音频波形驱动 ParamMouthOpenY）----
// 仅音频 TTS 模式（speakAudio 用 Web Audio AnalyserNode 的 RMS 波形驱动）；浏览器语音已移除。

let lipSyncId = 0;
/**
 * 口型驱动参数候选：不同模型命名不同——
 *  标准 Cubism2 示例：ParamMouthOpenY；邦邦/商业模型：PARAM_MOUTH_OPEN_Y（大写命名才是实际驱动嘴的）。
 * 驱动时对「模型存在」的候选参数都设值，兼容各模型命名。
 */
const MOUTH_PARAMS: readonly string[] = [
  "ParamMouthOpenY",
  "PARAM_MOUTH_OPEN_Y",
];

/** 朗读（lipSync）期间表情/动作不应控制的嘴部参数：开合 + 嘴型。
 *  实测发现邦邦模型还有 PARAM_MOUTH_FORM_01 等嘴型参数会被表情动作锁定（=1），
 *  即使 PARAM_MOUTH_OPEN_Y 张开，视觉嘴仍呈微笑/特定嘴型“嘴巴没张开”。
 *  朗读时必须由 lipSync 接管所有嘴部参数（开合由波形驱动、嘴型归零中性）。 */
const MOUTH_LIP_PARAMS: readonly string[] = [
  "ParamMouthOpenY",
  "PARAM_MOUTH_OPEN_Y",
  "ParamMouthForm",
  "PARAM_MOUTH_FORM_01",
  "PARAM_MOUTH_FORM_02",
  "PARAM_MOUTH_SCALE",
  "PARAM_MOUTH_FORM",
  "PARAM_MOUTH_OPEN",
];

/** 朗读时把所有非开合的嘴部参数（嘴型等）归零（中性），
 *  让 PARAM_MOUTH_OPEN_Y 的开合真正驱动视觉嘴（不被微笑/嘴型锁定盖过） */
function resetMouthFormNeutral(core: any): void {
  for (const p of MOUTH_LIP_PARAMS) {
    // 开合参数由 lipSync 设波形值，不归零
    if (p === "ParamMouthOpenY" || p === "PARAM_MOUTH_OPEN_Y") continue;
    try {
      if (paramExists(core, p)) core.setParamFloat(p, 0);
    } catch {}
  }
}

/** 返回模型上实际存在的口型参数（至少一个才认为可对口型） */
function getMouthParams(core: any): string[] {
  const list: string[] = [];
  for (const p of MOUTH_PARAMS) {
    if (paramExists(core, p)) list.push(p);
  }
  return list;
}

/** 停止口型同步并复位嘴部 */
export function stopSpeaking(): void {
  if (lipSyncId) cancelAnimationFrame(lipSyncId);
  lipSyncId = 0;
  stopAudioLipSync();
  // 口型平滑回落（而非“啪”地归零），读完/停止更自然
  fadeMouthToZero();
  // 说话结束：恢复环境动作（眨眼/小动作），角色恢复“活”态
  stopSpeakingAmbient();
  startAmbient();
  lipSyncActive = false;
  lastLipSyncEnd = performance.now();
  // 嘴部回落的淡出动画再给一小段 60fps，避免收尾阶梯感
  markActive(400);
}

/**
 * 朗读即将开始前调用（playTTS/试听入口）：标记 lipSync 激活 + 口型进入准备态微张。
 * 让随后触发的表情动画不覆盖嘴部开合（lipSync 优先），避免「朗读第一时刻」口型被表情
 * 固定（EMOTION_PRESETS 里 happy/surprised/sleepy 带 ParamMouthOpenY，会锁嘴 3 秒）
 * 导致口型不加载/卡住。实际音频就绪后由 speakAudio/speakAudioBuffer 接管波形驱动。
 *
 * 注意：准备态用固定微张（PREP_MOUTH_OPEN=0.2），不做呼吸动画——避免用户误以为口型已开始同步。
 */
export function prepareSpeaking(): void {
  lipSyncActive = true;
  // 朗读期间维持 60fps（口型随波形变化，30fps 下开合会跳帧）
  markActive(1000);
  const core = getCoreModel();
  const mouthParams = core ? getMouthParams(core) : [];
  if (!mouthParams.length) return;
  mouthSmooth = PREP_MOUTH_OPEN;
  rmsSmooth = 0.05;
  const session = ++speakSession;
  addLipSyncToTicker(
    buildLipSyncStep(
      () => session === speakSession && lipSyncActive,
      core,
      mouthParams,
      () => null,
      () => null,
    ),
  );
}

// ---- 真实音频口型同步（Web Audio AnalyserNode 波形 RMS 驱动，参考官方 MotionSync 思路 + l2d 的 RMS 方案）----
// 拿「可播放的音频 URL」用波形实时驱动 ParamMouthOpenY，嘴部随真实声音节奏开合。
// 移动端注意：AudioContext 可能处于 suspended（自动播放限制），MediaElementSource 会把音频
// 路由到 Web Audio 图 → 上下文挂起 = 静音且无波形，故统一在用户手势时 resume。

let audioCtx: AudioContext | null = null;
let audioEl: HTMLAudioElement | null = null;
let audioBufferSrc: AudioBufferSourceNode | null = null;
let audioAnalyser: AnalyserNode | null = null;
let freqAnalyser: AnalyserNode | null = null;
/**
 * 当前朗读的 MediaElementAudioSourceNode。
 * 每个 <audio> 只能 createMediaElementSource 一次，且节点一旦 connect(destination) 就
 * 不会被 GC —— 之前只 pause 不 disconnect，长会话每次朗读泄漏一个节点（P0-5）。
 */
let audioSrcNode: MediaElementAudioSourceNode | null = null;
/** 朗读用的 GainNode（AudioBuffer 路径），同样需要显式 disconnect */
let audioGainNode: GainNode | null = null;
let rmsHistory: number[] = [];
let cachedGain = 1.0;
let gainRefreshAt = 0;
let lipSyncAudioId = 0;
let audioEndedCb: (() => void) | null = null;
/** 是否正在朗读（lipSync 驱动中）：此时表情动画不覆盖嘴部开合参数，
 *  避免朗读开头嘴被表情锁定（如 happy 把 ParamMouthOpenY 固定 0.2 保持 3 秒）→ 口型不加载 */
let lipSyncActive = false;
let lastLipSyncEnd = 0;
/** 朗读会话 id：每次 speakAudio/speakAudioBuffer/prepareSpeaking 递增，
 *  用于旧 step 失效（快速连播/停止时旧准备态/波形 step 不覆盖新朗读） */
let speakSession = 0;
/** 口型关键帧（毫秒偏移 → mouth 值）；离线预生成，播放时按时间轴查表，朗读中不再实时生成 */
interface MouthKeyFrame {
  t: number;
  /** PARAM_MOUTH_OPEN_Y 张嘴幅度 */
  openY: number;
  /** PARAM_MOUTH_FORM_01 嘴型宽度（-0.6~0.6，正=宽/辅音，负=圆/元音） */
  width: number;
  /** PARAM_MOUTH_FORM_02 嘴型圆度（-0.4~0.5，正=圆/元音，负=扁/辅音） */
  round: number;
  /** PARAM_MOUTH_SCALE 嘴部缩放（0.9~1.15） */
  scale: number;
}
/** 当前播放的口型序列（decode 完成、播放前离线生成） */
let mouthSeq: MouthKeyFrame[] = [];
/** 序列播放起始（AudioContext.currentTime） */
let mouthSeqStart = 0;
/** 序列所属 AudioContext（查表用） */
let mouthSeqCtx: AudioContext | null = null;
/** 朗读中口型「说话态」最低开口（停顿/静音时的嘴型基线）。
 *  0.3=30% 开度在模型上仍是明显张嘴，但比说话低 → 口型在 0.3(停顿)↔0.9(说话)
 *  之间有明显起伏，体现“换气换词”的节奏感；朗读结束才回落 0 */
const LIP_SYNC_MIN_OPEN = 0.32;
/** 准备态（等待 TTS 就绪）嘴部固定微张值：比说话态低（0.2 vs 0.3），清晰传达"正在准备、尚未开始朗读"，
 *  不做呼吸动画避免误导用户以为口型已开始。 */
const PREP_MOUTH_OPEN = 0.2;
/** 嘴部平滑值（攻击快/释放慢，贴合音节且避免波形抖动造成口型闪烁） */
let mouthSmooth = 0;
/** RMS 短期平滑值（减波形瞬时抖动，让口型曲线更连贯自然） */
let rmsSmooth = 0;
/** 口型结束平滑回落动画 id（读完后自然闭嘴） */
let mouthFadeId = 0;
/** 口型驱动回调：挂到当前模型 internalModel.update 之后（motion/idle 覆盖参数后、
 *  绘制前设置口型 → 渲染必然读到 lipSync 值，不再被模型每帧重置成 0） */
let lipSyncHookRef: (() => void) | null = null;
/** 回退模式：注册在 PIXI.Ticker.shared / rAF 上的口型回调 */
let lipSyncTickerRef: (() => void) | null = null;
/** 当前模型 internalModel.update 是否已 hook（切换角色/重载时重置，对新模型重新 hook） */
let lipSyncUpdateHooked = false;

/**
 * 注册口型驱动回调。首选 hook 模型 internalModel.update：
 * pixi-live2d-display 每帧 _render 内部顺序为 internalModel.update（motion/expression
 * 会重置 ParamMouthOpenY→0）→ internalModel.draw（绘制）。在其 update 之后、draw 之前
 * 设置口型，绘制就读到最新值——这是「渲染读到 0 → 嘴不动/闪烁」的根治（无论渲染在哪个
 * ticker 循环都正确）。模型不可用时回退到 PIXI.Ticker.shared / rAF。
 */
function addLipSyncToTicker(fn: () => void): void {
  // hook 目标是 Live2DModel.internalModel（Cubism 模型）——pixi-live2d-display
  // 每帧 _render 里调用 its.update() 更新参数与 motion。注意不能拿 getCoreModel()
  // （= internalModel.coreModel）再取 .internalModel：那是 undefined，会导致永远
  // 回退到 Ticker.shared，口型设置被 motion 每帧覆盖为 0（嘴不动/闪烁的根因）。
  const im = model?.internalModel;
  if (im && typeof im.update === "function") {
    lipSyncHookRef = fn;
    if (!lipSyncUpdateHooked) {
      const orig = im.update;
      im.update = function (...args: unknown[]) {
        try {
          orig.apply(this, args);
        } catch {}
        try {
          lipSyncHookRef?.();
        } catch {}
      };
      lipSyncUpdateHooked = true;
    }
    lipSyncAudioId = 1; // 标记运行中
    return;
  }
  // 回退：注册到共享 ticker（与模型 update 同循环，lipSync 后注册后执行仍可被渲染读到）
  lipSyncTickerRef = fn;
  try {
    const T = (window as any).PIXI?.Ticker?.shared;
    if (T && typeof T.add === "function") {
      T.add(fn);
      lipSyncAudioId = 1; // 标记运行中（ticker 模式）
      return;
    }
  } catch {}
  // 无 PIXI ticker（如测试环境）用 rAF
  lipSyncAudioId = requestAnimationFrame(fn);
}

function removeLipSyncFromTicker(): void {
  lipSyncHookRef = null;
  if (lipSyncTickerRef) {
    try {
      const T = (window as any).PIXI?.Ticker?.shared;
      if (T && typeof T.remove === "function") T.remove(lipSyncTickerRef);
    } catch {}
    lipSyncTickerRef = null;
  }
  if (lipSyncAudioId && !lipSyncTickerRef && !lipSyncHookRef) {
    cancelAnimationFrame(lipSyncAudioId);
  }
  lipSyncAudioId = 0;
}

/** 确保 AudioContext 处于 running（移动端自动播放限制：手势后 resume，后续自动朗读才能出声） */
function ensureAudioCtxRunning(): void {
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
}

// 全局手势 hook：首次/每次交互都尝试 resume（无 AudioContext 时为 no-op，开销极小）
if (typeof window !== "undefined") {
  const hook = () => ensureAudioCtxRunning();
  window.addEventListener("pointerdown", hook);
  window.addEventListener("touchstart", hook);
  window.addEventListener("keydown", hook);
}

function stopAudioLipSync(): void {
  removeLipSyncFromTicker();
  if (audioEl) {
    try {
      audioEl.onended = null;
      audioEl.pause();
    } catch {}
  }
  if (audioBufferSrc) {
    try {
      audioBufferSrc.onended = null;
      audioBufferSrc.stop();
    } catch {}
    audioBufferSrc = null;
  }
  // 断开音频图节点（P0-5）：pause 不会释放 MediaElementSource，必须显式 disconnect
  disconnectAudioNodes();
  // 保留 audioCtx 供下次复用；仅断开分析器引用
  audioAnalyser = null;
  freqAnalyser = null;
  rmsHistory = [];
  cachedGain = 1.0;
  audioEndedCb = null;
  mouthSmooth = 0;
  // 清除预生成口型序列（下次朗读重新生成）
  mouthSeq = [];
  mouthSeqCtx = null;
}

/**
 * 断开本轮的音频节点（source / analyser / gain）。
 * MediaElementAudioSourceNode 一旦连到 destination 就不会被 GC，必须在停止时断链。
 */
function disconnectAudioNodes(): void {
  const nodes: { disconnect?: () => void }[] = [];
  if (audioSrcNode) nodes.push(audioSrcNode);
  if (audioAnalyser) nodes.push(audioAnalyser);
  if (freqAnalyser) nodes.push(freqAnalyser);
  if (audioGainNode) nodes.push(audioGainNode);
  for (const n of nodes) {
    try {
      n.disconnect?.();
    } catch {}
  }
  audioSrcNode = null;
  audioGainNode = null;
}

/**
 * 构建口型驱动 step（注册到模型 internalModel.update 之后）。
 * 多维度驱动：RMS→张嘴幅度 + 频谱→嘴宽/圆度/缩放（独立平滑，避免统一速度的橡胶感）。
 * @param freqRef 可选频谱分析器（getByteFrequencyData），null=降级纯RMS模式
 */
function buildLipSyncStep(
  isActive: () => boolean,
  core: any,
  mouthParams: string[],
  analyserRef: () => AnalyserNode | null,
  freqRef: () => AnalyserNode | null,
): () => void {
  const data = new Uint8Array(512);
  const freqData = new Uint8Array(512);
  let widthSmooth = 0;
  let roundSmooth = 0;
  let scaleSmooth = 1.0;
  let stillSince = 0;
  return () => {
    if (!isActive()) {
      removeLipSyncFromTicker();
      return;
    }
    const analyser = analyserRef();
    if (!analyser) {
      // 准备态（音频未就绪/解码中）：固定微张 PREP_MOUTH_OPEN=0.2，不做呼吸动画。
      // 原因：呼吸动画（0.3↔0.42 正弦）会让用户误以为口型已开始同步，但实际音频尚未就绪
      // → 看到嘴在动却听不到声音/对不上 → "开头口型异常"。固定微张清晰传达"正在准备、尚未朗读"。
      if (mouthParams.length > 0) {
        mouthSmooth = PREP_MOUTH_OPEN;
        rmsSmooth = 0;
        for (const p of mouthParams) {
          try {
            core.setParamFloat(p, PREP_MOUTH_OPEN);
          } catch {}
        }
      }
      resetMouthFormNeutral(core);
      widthSmooth = 0;
      roundSmooth = 0;
      scaleSmooth = 1.0;
      return;
    }
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);

    if (mouthParams.length > 0) {
      // RMS history for adaptive gain (refresh every ~500ms)
      rmsHistory.push(rms);
      if (rmsHistory.length > 60) rmsHistory.shift();
      const now = performance.now();
      if (now - gainRefreshAt > 500 && rmsHistory.length >= 10) {
        cachedGain = adaptiveRmsGain(rmsHistory);
        gainRefreshAt = now;
      }
      // RMS 短期平滑：减波形瞬时抖动，同时快速跟随（0.5 原 0.65）让不同词幅度差异更明显
      rmsSmooth += (rms - rmsSmooth) * 0.5;
      const grms = Math.min(1, rmsSmooth * cachedGain);
      // hold=LIP_SYNC_MIN_OPEN：说话期间嘴巴最小保持张嘴（不闭合），随声音自然张合；
      // 不设 voiceStarted 等待——朗读一开始口型就是说话态，开头静音/轻声也保持张嘴，不再“闭合”
      mouthSmooth = smoothMouth(mouthSmooth, grms, { hold: LIP_SYNC_MIN_OPEN });
      // 朗读中保持「说话态」最低开口：静音/停顿也保持明显张嘴，杜绝「闭合」；朗读结束才回落 0
      if (mouthSmooth < LIP_SYNC_MIN_OPEN) mouthSmooth = LIP_SYNC_MIN_OPEN;
      for (const p of mouthParams) {
        try {
          core.setParamFloat(p, mouthSmooth);
        } catch {}
      }
    }

    // Spectrum -> mouth form (width/round/scale) with independent easing
    const freqA = freqRef();
    if (freqA) {
      freqA.getByteFrequencyData(freqData);
      const bands = analyzeFrequencyBands(
        freqData,
        audioCtx?.sampleRate || 44100,
      );
      const mp = bandEnergiesToMouthParams(bands, rmsSmooth * cachedGain);
      widthSmooth += (mp.width - widthSmooth) * 0.35;
      roundSmooth += (mp.round - roundSmooth) * 0.4;
      scaleSmooth += (mp.scale - scaleSmooth) * 0.15;
      setMouthFormParams(core, widthSmooth, roundSmooth, scaleSmooth);
    } else {
      // No spectrum: fall back to neutral mouth form
      resetMouthFormNeutral(core);
    }

    // Pause breath: subtle sine when mouth stays low >500ms
    if (mouthSmooth < 0.35) {
      if (stillSince === 0) stillSince = performance.now();
      const d = performance.now() - stillSince;
      if (d > 500 && mouthParams.length > 0) {
        const b = 0.03 * Math.sin((d / 2500) * 2 * Math.PI);
        for (const p of mouthParams) {
          try {
            core.setParamFloat(p, mouthSmooth + b);
          } catch {}
        }
      }
    } else {
      stillSince = 0;
    }
  };
}

/**
 * 离线分析 AudioBuffer 波形，预生成完整口型序列（20ms 一帧）。
 * 与实时 RMS 驱动同逻辑（rmsSmooth 平滑 + smoothMouth + 0.1 说话态下限），但**一次性在
 * 播放前算完** → 朗读时只按时间轴查表驱动，朗读中无「生成口型」过程、不会中途闭合。
 */
function buildMouthSequence(audioBuf: AudioBuffer): MouthKeyFrame[] {
  const sr = audioBuf.sampleRate;
  const ch = audioBuf.numberOfChannels > 0 ? audioBuf.getChannelData(0) : null;
  if (!ch || !sr) return [];
  const frameMs = 20;
  const frameLen = Math.max(1, Math.floor((sr * frameMs) / 1000));
  const seq: MouthKeyFrame[] = [];
  let rmsS = 0,
    mouth = LIP_SYNC_MIN_OPEN;
  let widthS = 0,
    roundS = 0,
    scaleS = 1.0;
  for (let off = 0; off < ch.length; off += frameLen) {
    const end = Math.min(ch.length, off + frameLen);
    const n = end - off;
    let sum = 0,
      diffSum = 0;
    let prev = off > 0 ? ch[off - 1] : ch[off];
    // 简单低通 IIR（移动平均代理）
    let lpAcc = off > 0 ? ch[off - 1] : ch[off];
    let lpSum = 0;
    for (let i = off; i < end; i++) {
      const v = ch[i];
      sum += v * v;
      diffSum += (v - prev) * (v - prev);
      lpAcc = lpAcc * 0.9 + v * 0.1;
      lpSum += lpAcc * lpAcc;
      prev = v;
    }
    const rms = Math.sqrt(sum / n);
    const flux = Math.sqrt(diffSum / n); // 高频能量（瞬态/辅音）
    const lowRms = Math.sqrt(lpSum / n); // 低频能量（元音体）
    const t = (off / sr) * 1000;
    rmsS += (rms - rmsS) * 0.65;
    mouth = smoothMouth(mouth, rmsS, { hold: LIP_SYNC_MIN_OPEN });
    if (mouth < LIP_SYNC_MIN_OPEN) mouth = LIP_SYNC_MIN_OPEN;
    // 高频比 → 嘴型宽度
    const fr = rms > 0.001 ? Math.min(3, flux / rms) : 0.8;
    widthS += (fluxToMouthWidth(fr) - widthS) * 0.4;
    // 低频比 → 嘴型圆度
    const lr = rms > 0.001 ? Math.min(1, lowRms / rms) : 0.5;
    roundS += (lowRatioToMouthRound(lr) - roundS) * 0.4;
    // RMS → 缩放
    scaleS += (rmsToMouthScale(rmsS) - scaleS) * 0.3;
    seq.push({ t, openY: mouth, width: widthS, round: roundS, scale: scaleS });
  }
  return seq;
}

/** 设置嘴型参数到预生成的多维度值。width→FORM_01, round→FORM_02, scale→SCALE。 */
function setMouthFormParams(core: any, w: number, r: number, s: number): void {
  // PARAM_MOUTH_FORM_01: 嘴型宽度（辅音宽/元音圆）
  const widthParams = ["PARAM_MOUTH_FORM_01", "ParamMouthForm"];
  for (const p of widthParams) {
    try {
      if (paramExists(core, p)) core.setParamFloat(p, w);
    } catch {}
  }
  // PARAM_MOUTH_FORM_02: 嘴型圆度（元音圆/辅音扁）——独立维度
  if (paramExists(core, "PARAM_MOUTH_FORM_02")) {
    try {
      core.setParamFloat("PARAM_MOUTH_FORM_02", r);
    } catch {}
  }
  // PARAM_MOUTH_SCALE: 整体缩放
  if (paramExists(core, "PARAM_MOUTH_SCALE")) {
    try {
      core.setParamFloat("PARAM_MOUTH_SCALE", s);
    } catch {}
  }
}

/**
 * 按时间轴查表驱动口型（播放预生成序列，不再实时计算波形）。
 * 序列在播放前已生成，朗读全程口型连续、无「生成中闭合」。
 * 用游标递增查表（cur 单调递增，摊销 O(1)），消除逐帧线性查找的卡顿感。
 */
function buildSeqLipSyncStep(
  isActive: () => boolean,
  core: any,
  mouthParams: string[],
  breaks: SpeechBreak[] = [],
): () => void {
  let cursor = 0;
  let breakIdx = 0;
  let lastBreakT = -1;
  return () => {
    if (!isActive()) {
      removeLipSyncFromTicker();
      return;
    }
    const ctx = mouthSeqCtx;
    if (!ctx || !mouthSeq.length) {
      if (mouthParams.length > 0) {
        mouthSmooth = LIP_SYNC_MIN_OPEN;
        for (const p of mouthParams) {
          try {
            core.setParamFloat(p, LIP_SYNC_MIN_OPEN);
          } catch {}
        }
      }
      return;
    }
    const cur = (ctx.currentTime - mouthSeqStart) * 1000;
    let oy = cursor > 0 ? mouthSeq[cursor - 1].openY : LIP_SYNC_MIN_OPEN;
    let w = cursor > 0 ? mouthSeq[cursor - 1].width : 0;
    let r = cursor > 0 ? mouthSeq[cursor - 1].round : 0;
    let sc = cursor > 0 ? mouthSeq[cursor - 1].scale : 1.0;
    while (cursor < mouthSeq.length && mouthSeq[cursor].t <= cur) {
      oy = mouthSeq[cursor].openY;
      w = mouthSeq[cursor].width;
      r = mouthSeq[cursor].round;
      sc = mouthSeq[cursor].scale;
      cursor++;
    }
    mouthSmooth = oy;
    for (const p of mouthParams) {
      try {
        core.setParamFloat(p, oy);
      } catch {}
    }
    setMouthFormParams(core, w, r, sc);
    // 短语边界触发微点头：过边界点时 ParamAngleX 做 ±3° 交替微动（~400ms ease）
    if (breaks.length && breakIdx < breaks.length) {
      const b = breaks[breakIdx];
      if (cur >= b.t && b.t !== lastBreakT) {
        lastBreakT = b.t;
        breakIdx++;
        // 交替左右方向微点头
        const dir = breakIdx % 2 === 1 ? 3 : -3; // left/right alternate
        triggerMicroNod(core, dir);
      }
    }
  };
}

/** 微点头：ParamAngleX 快速 ease 到目标角度再回正（~400ms 总时长，不干扰口型循环） */
function triggerMicroNod(core: any, targetAngle: number): void {
  if (!paramExists(core, "ParamAngleX")) return;
  const start = performance.now();
  const DUR = 400;
  const readAngle = (): number => {
    try {
      const v = core.getParamFloat("ParamAngleX");
      return Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  const from = readAngle();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / DUR);
    // easeOutCubic: to target then back
    const k =
      t < 0.5
        ? easeInOutCubic(t * 2) // 0→1: go to target
        : 1 - easeInOutCubic((t - 0.5) * 2); // 1→0: return
    try {
      core.setParamFloat("ParamAngleX", from + targetAngle * k);
    } catch {}
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** 口型平滑回落：从当前开口平滑降到 0（约 220ms easeOut），替代“啪”地闭合 */
function fadeMouthToZero(): void {
  if (mouthFadeId) cancelAnimationFrame(mouthFadeId);
  const core = getCoreModel();
  if (!core) return;
  const mouthParams = getMouthParams(core);
  if (!mouthParams.length) return;
  let fromOpen = 0,
    fromW = 0,
    fromR = 0,
    fromSc = 1;
  try {
    fromOpen = core.getParamFloat ? core.getParamFloat(mouthParams[0]) : 0;
    const wp = ["PARAM_MOUTH_FORM_01", "ParamMouthForm"];
    for (const p of wp) {
      try {
        if (paramExists(core, p)) {
          fromW = core.getParamFloat(p);
          break;
        }
      } catch {}
    }
    if (paramExists(core, "PARAM_MOUTH_FORM_02"))
      try {
        fromR = core.getParamFloat("PARAM_MOUTH_FORM_02");
      } catch {}
    if (paramExists(core, "PARAM_MOUTH_SCALE"))
      try {
        fromSc = core.getParamFloat("PARAM_MOUTH_SCALE");
      } catch {}
  } catch {}
  const doFade = Number.isFinite(fromOpen) && fromOpen > 0.02;
  if (!doFade) {
    for (const p of mouthParams) {
      try {
        core.setParamFloat(p, 0);
      } catch {}
    }
    setMouthFormParams(core, 0, 0, 1);
    return;
  }
  const start = performance.now();
  const DUR = 220;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / DUR);
    const e = 1 - (1 - t) * (1 - t);
    for (const p of mouthParams) {
      try {
        core.setParamFloat(p, fromOpen * (1 - e));
      } catch {}
    }
    setMouthFormParams(
      core,
      fromW * (1 - e),
      fromR * (1 - e),
      fromSc + (1 - fromSc) * e,
    );
    if (t < 1) mouthFadeId = requestAnimationFrame(step);
    else mouthFadeId = 0;
  };
  mouthFadeId = requestAnimationFrame(step);
}

/**
 * 播放音频并用真实波形驱动口型（Web Audio AnalyserNode RMS → ParamMouthOpenY，带平滑）。
 * @param url 音频 URL（同源 / 经 worker 代理均可）
 * @param opts.volume 音量 0~1（默认 1）
 * @param opts.onEnd 播放结束回调（AIChat 用来收尾/清状态）
 * @returns 是否成功进入真实音频口型（模型无口型参数时仍播放声音但返回 false）
 */
export function speakAudio(
  url: string,
  opts?: { volume?: number; onEnd?: () => void },
): boolean {
  stopSpeaking();
  lipSyncActive = true; // 朗读进行中：表情动画不覆盖嘴部开合
  if (!url) return false;
  try {
    if (!audioCtx) {
      const AC: typeof AudioContext =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return false;
      audioCtx = new AC();
    }
    // 移动端/自动播放：确保上下文 running，否则 MediaElementSource 路由到挂起上下文会静音
    ensureAudioCtxRunning();
    // 说话期间暂停环境动作（眨眼/小动作）：它们的 motion 每帧会覆盖 ParamMouthOpenY，
    // 导致口型被压回 0——这是“嘴不动”的根因
    stopAmbient();
    startSpeakingAmbient();
    audioEl = new Audio();
    audioEl.src = url;
    audioEl.volume = Math.max(0, Math.min(1, opts?.volume ?? 1));
    // 每个 audio 元素只能 createMediaElementSource 一次（本次新建元素 → 新建 source+analyser）
    // 注意：一旦走 MediaElementSource，该元素音频只从 Web Audio 图输出 → 必须 connect(destination)
    const source = audioCtx.createMediaElementSource(audioEl);
    audioAnalyser = audioCtx.createAnalyser();
    audioAnalyser.fftSize = 512;
    source.connect(audioAnalyser);
    audioAnalyser.connect(audioCtx.destination);
    // 记录 source 引用：停止时必须 disconnect，否则节点常驻（P0-5）
    audioSrcNode = source;
    // Frequency analyser for multi-param mouth form (width/round/scale)
    // Low-perf devices skip: spectrum analysis has measurable cost
    if (!lowPerf) {
      freqAnalyser = audioCtx.createAnalyser();
      freqAnalyser.fftSize = 512;
      freqAnalyser.smoothingTimeConstant = 0.5;
      source.connect(freqAnalyser);
    }
    audioEndedCb = opts?.onEnd || null;
    audioEl.onended = () => {
      stopSpeaking();
      const cb = audioEndedCb;
      audioEndedCb = null;
      cb?.();
    };
    // 口型参数存在才跑波形循环；不存在则纯播放声音
    const core = getCoreModel();
    const mouthParams = core ? getMouthParams(core) : [];
    const session = ++speakSession;
    // 注册 lipSync step（analyserRef 指向模块级 audioAnalyser）：
    // play 前音频缓冲（无波形）→ 准备态固定微张 PREP_MOUTH_OPEN；出声后无缝切到波形驱动
    // Start rmsSmooth at 0.05 (~target 0.2) so mouth doesn't close then reopen
    mouthSmooth = PREP_MOUTH_OPEN;
    rmsSmooth = 0.05;
    addLipSyncToTicker(
      buildLipSyncStep(
        () => session === speakSession && lipSyncActive && !!audioEl,
        core,
        mouthParams,
        () => audioAnalyser,
        () => freqAnalyser,
      ),
    );
    const el = audioEl; // 本函数新建的 Audio，非空；供播放用
    // 先等 AudioContext resume 完成再 play：移动端手势内 resume 是异步的，
    // 不等就 play 可能被自动播放策略拦（静音/无声）→ 波形拿不到 → 口型不动。
    const play = () => {
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
    };
    if (audioCtx.state === "suspended") {
      audioCtx.resume().then(play).catch(play);
    } else {
      play();
    }
    return mouthParams.length > 0;
  } catch {
    return false;
  }
}

/**
 * 用已解码的音频播放并驱动口型（AudioBufferSourceNode 路径，速度优化）。
 * 对齐开源 @liyao1520/live2d-motionSync 的 `play(AudioBuffer)` 思路：
 * 先 decodeAudioData 为 AudioBuffer 再播放 → 播放起点精确、口型第一帧即可同步。
 * 命中 TTS 缓存时优先走此路径（见 ttsCache.ts）；`speakAudio(url)` 保留给第三方/未缓存 URL。
 * @param buffer 音频 ArrayBuffer（mp3/wav 等任意可解码格式）
 * @param opts.volume 音量 0~1（默认 1）
 * @param opts.onEnd 播放结束回调
 * @returns 是否进入播放流程（decode 是异步的，失败会静默收尾并触发 onEnd 兜底）
 */
export function speakAudioBuffer(
  buffer: ArrayBuffer,
  opts?: { volume?: number; onEnd?: () => void },
): boolean {
  stopSpeaking();
  lipSyncActive = true; // 朗读进行中：表情动画不覆盖嘴部开合
  if (!buffer || buffer.byteLength === 0) return false;
  const onEndCb = opts?.onEnd;
  const volume = Math.max(0, Math.min(1, opts?.volume ?? 1));
  const finish = () => {
    stopSpeaking();
    if (onEndCb) onEndCb();
  };
  try {
    if (!audioCtx) {
      const AC: typeof AudioContext =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return false;
      audioCtx = new AC();
    }
    // 移动端/自动播放：确保上下文 running，否则 AudioBufferSource 挂起上下文会静音
    ensureAudioCtxRunning();
    // 说话期间暂停 idle 动作（其 motion 每帧覆盖口型参数），但保留眨眼+身体微动
    // （startSpeakingAmbient 接管环境动画，避免角色"死站着"）
    stopAmbient();
    startSpeakingAmbient();
    const ctx = audioCtx;
    // 关键：decodeAudioData 会 detach（transfer）传入的 ArrayBuffer。
    // 缓存（ttsCache）复用的是同一份 buffer，必须拷贝再解码，否则解码一次后
    // 原 buffer 变空 → 后续缓存朗读幅度异常/无声。
    let srcBuf = buffer;
    try {
      srcBuf = buffer.slice(0);
    } catch {
      srcBuf = buffer;
    }
    const core = getCoreModel();
    const mouthParams = core ? getMouthParams(core) : [];
    const session = ++speakSession;
    // decode 期间 audioAnalyser=null → 准备态固定微张 0.2
    mouthSmooth = PREP_MOUTH_OPEN;
    rmsSmooth = 0.05;
    audioAnalyser = null;
    addLipSyncToTicker(
      buildLipSyncStep(
        () => session === speakSession && lipSyncActive,
        core,
        mouthParams,
        () => audioAnalyser,
        () => null,
      ),
    );
    ctx.decodeAudioData(
      srcBuf,
      (audioBuf) => {
        try {
          // 朗读前先生成好完整口型序列（离线分析波形；播放时按时间轴查表，
          // 朗读中不再实时计算 → 全程连续、无「生成中闭合」）
          const seq = buildMouthSequence(audioBuf);
          // 分析短语边界（停顿>300ms处），用于触发微点头/身体调整
          const breaks = analyzeSpeechBreaks(seq);
          const src = ctx.createBufferSource();
          src.buffer = audioBuf;
          audioBufferSrc = src;
          // AudioBufferSourceNode 无 volume 属性，用 GainNode；口型序列已离线生成，无需 Analyser
          const gain = ctx.createGain();
          gain.gain.value = volume;
          src.connect(gain);
          gain.connect(ctx.destination);
          // 记录 gain 引用：停止时 disconnect，避免音频图节点随朗读次数累积（P0-5）
          audioGainNode = gain;
          src.onended = finish;
          // 用预生成序列按时间轴查表驱动口型（替换 decode 前的准备态 step）
          mouthSeq = seq;
          mouthSeqCtx = ctx;
          // 必须在 hook seq step 之前锁定时间轴起点：否则游标用旧值(0)算出超大偏移
          // → 瞬间跑完整个序列 → 嘴永远停在最后一帧 0.3 → "词对不上口型"
          mouthSeqStart = ctx.currentTime;
          lipSyncHookRef = buildSeqLipSyncStep(
            () => session === speakSession && lipSyncActive,
            core,
            mouthParams,
            breaks,
          );
          const start = () => {
            try {
              src.start();
            } catch {}
          };
          if (ctx.state === "suspended") {
            ctx.resume().then(start).catch(start);
          } else {
            start();
          }
        } catch {
          finish();
        }
      },
      () => {
        // decode 失败：恢复环境动作并收尾（不播放）
        stopSpeakingAmbient();
        startAmbient();
        finish();
      },
    );
    return true;
  } catch {
    return false;
  }
}

// ---- 鼠标凝视（桌面：角色头部/身体跟随鼠标，更"活"）----
// 只驱动 ParamAngleX/ParamAngleY（头/身体角度），不碰眼睛（避免与眨眼/表情冲突）。
// 低性能设备跳过；attach 时绑定容器 mousemove，detach/dispose 解除。

let gazeEl: HTMLElement | null = null;
let gazeId = 0;
let gazeTarget = { x: 0, y: 0 };
let gazeCur = { x: 0, y: 0 };
let gazeLastMove = 0;
/** 鼠标静止超过该时长后停止凝视驱动（回正角度，避免持续覆盖动作播放的角度参数） */
const GAZE_IDLE_MS = 2000;

function onGazeMove(e: MouseEvent): void {
  const el = attachedEl;
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
  const ny = ((e.clientY - r.top) / r.height) * 2 - 1;
  gazeTarget = {
    x: Math.max(-1, Math.min(1, nx)),
    y: Math.max(-1, Math.min(1, ny)),
  };
  gazeLastMove = performance.now();
  // 静止期间循环已停 → 鼠标再动时重启
  if (!gazeId) gazeId = requestAnimationFrame(gazeStep);
}

function gazeStep(): void {
  if (performance.now() - gazeLastMove > GAZE_IDLE_MS) {
    // 静止超时：停止循环并回正（把控制权还给动作播放）
    gazeId = 0;
    gazeCur = { x: 0, y: 0 };
    const core = getCoreModel();
    if (core) {
      if (paramExists(core, "ParamAngleX")) {
        try {
          core.setParamFloat("ParamAngleX", 0);
        } catch {}
      }
      if (paramExists(core, "ParamAngleY")) {
        try {
          core.setParamFloat("ParamAngleY", 0);
        } catch {}
      }
    }
    return;
  }
  gazeId = requestAnimationFrame(gazeStep);
  const core = getCoreModel();
  if (!core) return;
  gazeCur.x += (gazeTarget.x - gazeCur.x) * 0.08;
  gazeCur.y += (gazeTarget.y - gazeCur.y) * 0.08;
  if (paramExists(core, "ParamAngleX")) {
    try {
      core.setParamFloat("ParamAngleX", gazeCur.x * 18);
    } catch {}
  }
  if (paramExists(core, "ParamAngleY")) {
    try {
      core.setParamFloat("ParamAngleY", gazeCur.y * 14);
    } catch {}
  }
}

function startGaze(): void {
  if (lowPerf) return;
  if (!attachedEl || gazeEl === attachedEl) return;
  stopGaze();
  gazeEl = attachedEl;
  gazeEl.addEventListener("mousemove", onGazeMove);
  gazeCur = { x: 0, y: 0 };
  gazeTarget = { x: 0, y: 0 };
  gazeLastMove = performance.now();
  gazeId = requestAnimationFrame(gazeStep);
}

function stopGaze(): void {
  if (gazeId) cancelAnimationFrame(gazeId);
  gazeId = 0;
  if (gazeEl) {
    try {
      gazeEl.removeEventListener("mousemove", onGazeMove);
    } catch {}
    gazeEl = null;
  }
  gazeTarget = { x: 0, y: 0 };
  gazeCur = { x: 0, y: 0 };
}
