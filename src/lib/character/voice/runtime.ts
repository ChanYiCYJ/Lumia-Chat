/**
 * Character Voice Engine · 可注入运行时
 * ------------------------------------------------------------------
 * 默认 no-op：没有 TTS 供应商/没有 Live2D 模型时安全空实现。
 * 真实供应商由宿主注入 TtsAdapter，密钥不进入前端合同。
 */

import type {
  LipSyncFrame,
  LipSyncSink,
  TtsAdapter,
  Viseme,
} from "./types";

export function createNoopTtsAdapter(): TtsAdapter {
  return {
    synthesize: () => ({ status: "unsupported", reason: "no-tts-provider" }),
    cancel: () => {},
  };
}

export function createNoopLipSyncSink(): LipSyncSink {
  return {
    update: () => {},
    reset: () => {},
  };
}

export interface Live2DMouthPort {
  setMouthOpen?(value: number): void | Promise<void>;
  setViseme?(viseme: Viseme, value: number): void | Promise<void>;
}

/** 把 viseme/音量包络映射到宿主注入的 Live2D 嘴部参数。 */
export function createLive2DLipSyncSink(
  port: Live2DMouthPort,
): LipSyncSink {
  return {
    update: async (frame: LipSyncFrame) => {
      if (port.setMouthOpen) await port.setMouthOpen(frame.volume);
      if (port.setViseme) await port.setViseme(frame.viseme, frame.volume);
    },
    reset: async () => {
      if (port.setMouthOpen) await port.setMouthOpen(0);
      if (port.setViseme) await port.setViseme("closed", 0);
    },
  };
}
