// Live2D 运行时按需入口：真正的 PIXI / Cubism 实现放在 live2dCoreImpl.ts。
// 空会话不打开 Live2D 舞台时不下载实现；状态订阅在本地镜像，面板打开后无缝接管。
import type { Emotion } from "./live2d";
import type { Live2dCoreState } from "./live2dCoreImpl";
import {
  DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
  fallbackCharacterHeadAnchor,
  type CharacterHeadAnchor,
  type CharacterHeadAnchorRatios,
} from "./live2dAnchor";

export type { Live2dStatus, Live2dCoreState } from "./live2dCoreImpl";
export type {
  CharacterHeadAnchor,
  CharacterHeadAnchorRatios,
} from "./live2dAnchor";

type Impl = typeof import("./live2dCoreImpl");

let impl: Impl | null = null;
let implPromise: Promise<Impl> | null = null;
let state: Live2dCoreState = { status: "idle", emotion: "neutral", modelName: "" };
const listeners = new Set<() => void>();
let pendingCenter = false;
let pendingBusy = false;
let pendingActions = "";
let attachedEl: HTMLElement | null = null;
let speakSession = 0;

function notify(): void {
  listeners.forEach((fn) => fn());
}

function ensureImpl(): Promise<Impl> {
  if (impl) return Promise.resolve(impl);
  if (!implPromise) {
    implPromise = import("./live2dCoreImpl")
      .then((mod) => {
        impl = mod;
        mod.subscribe(() => {
          state = mod.getState();
          notify();
        });
        state = mod.getState();
        if (pendingCenter) mod.setLive2dVerticalCenter(true);
        if (pendingBusy) mod.setLive2dBusy(true);
        if (attachedEl?.isConnected) mod.attach(attachedEl);
        if (pendingActions) {
          const text = pendingActions;
          pendingActions = "";
          mod.applyActionCommands(text);
        }
        notify();
        return mod;
      })
      .catch((error) => {
        implPromise = null;
        throw error;
      });
  }
  return implPromise;
}

/** 预取实现（TTS 开启等明确需要音频口型的场景） */
export function preloadLive2dCore(): void {
  void ensureImpl().catch(() => {});
}

export function setLive2dVerticalCenter(v: boolean): void {
  pendingCenter = v;
  impl?.setLive2dVerticalCenter(v);
}

export function getState(): Live2dCoreState {
  return state;
}

export function emitLive2dState(): void {
  if (impl) impl.emitLive2dState();
  else notify();
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setEmotion(emotion: Emotion): void {
  impl?.setEmotion(emotion);
}

export function randomEmotion(): Emotion {
  return impl?.randomEmotion() ?? "neutral";
}

export function loadModel(name: string): Promise<void> {
  return ensureImpl().then((mod) => mod.loadModel(name));
}

/** 是否已有可显示的模型帧（实现未就绪时为 false） */
export function hasRenderedModel(): boolean {
  return impl?.hasRenderedModel() ?? false;
}

/**
 * 角色头部锚点：实现就绪时读模型变换矩阵；未就绪时用视口尺寸 + 可配置比例兜底。
 * 调用方在窗口/视觉视口/DPR/核心状态变化时重新调用即可。
 */
export function getCharacterHeadAnchor(
  ratios: CharacterHeadAnchorRatios = DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
): CharacterHeadAnchor {
  if (impl) return impl.getCharacterHeadAnchor(ratios);
  const cw = typeof window === "undefined" ? 1 : window.innerWidth;
  const ch = typeof window === "undefined" ? 1 : window.innerHeight;
  return fallbackCharacterHeadAnchor(cw, ch, ratios);
}

export function attach(container: HTMLElement): void {
  attachedEl = container;
  if (impl) impl.attach(container);
  else void ensureImpl().catch(() => {});
}

export function detach(container: HTMLElement): void {
  if (attachedEl === container) attachedEl = null;
  impl?.detach(container);
}

export function setLive2dBusy(v: boolean): void {
  pendingBusy = v;
  impl?.setLive2dBusy(v);
}

export function dispose(): void {
  impl?.dispose();
}

export function applyActionCommands(text: string): void {
  if (impl) impl.applyActionCommands(text);
  else pendingActions = text;
}

export function stopSpeaking(): void {
  speakSession++;
  impl?.stopSpeaking();
}

export function prepareSpeaking(): void {
  void ensureImpl()
    .then((mod) => mod.prepareSpeaking())
    .catch(() => {});
}

export function speakAudio(
  url: string,
  opts?: { volume?: number; onEnd?: () => void },
): boolean {
  if (impl) return impl.speakAudio(url, opts);
  // 实现未就绪时返回 false，调用方会回退浏览器语音，避免延迟后重复播放
  void ensureImpl().catch(() => {});
  return false;
}

export function speakAudioBuffer(
  buffer: ArrayBuffer,
  opts?: { volume?: number; onEnd?: () => void },
): boolean {
  if (impl) return impl.speakAudioBuffer(buffer, opts);
  const token = ++speakSession;
  void ensureImpl()
    .then((mod) => {
      if (token === speakSession) mod.speakAudioBuffer(buffer, opts);
    })
    .catch(() => opts?.onEnd?.());
  return true;
}
