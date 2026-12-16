/**
 * Character Voice Engine · 合同（Phase 7a）
 * ------------------------------------------------------------------
 * 只定义语音配置、TTS 端口、播放状态机、字幕与口型输出。
 * 不接具体供应商、不写密钥、不做 UI；真实 TTS 通过注入 adapter 实现。
 */

export interface CharacterVoiceProfile {
  /** 供应商 voice id / 名称；不包含密钥。 */
  readonly voiceId: string;
  /** 语速倍率，0.5..2.0 */
  readonly rate: number;
  /** 语调（半音），-12..12 */
  readonly pitch: number;
  /** 音量，0..1 */
  readonly volume: number;
  /** 可选音色映射：emotion/style → voiceId 或供应商音色名 */
  readonly timbreMap?: Readonly<Record<string, string>>;
}

export type VoiceState =
  | "idle"
  | "synthesizing"
  | "playing"
  | "paused"
  | "ended"
  | "failed";

export type TtsAdapterStatus =
  | "synthesizing"
  | "playing"
  | "paused"
  | "ended"
  | "failed";

export interface TtsSynthesisRequest {
  readonly requestId: string;
  readonly text: string;
  readonly voice: CharacterVoiceProfile;
}

/** 供应商返回的 opaque 音频句柄；不暴露 URL/密钥。 */
export interface TtsAudioHandle {
  readonly audioId?: string;
  readonly mimeType?: string;
}

export type TtsSynthesisResult =
  | {
      readonly status: "ready";
      readonly audio?: TtsAudioHandle;
      readonly durationMs?: number;
      readonly segments?: readonly SubtitleSegment[];
    }
  | { readonly status: "unsupported"; readonly reason?: string }
  | { readonly status: "failed"; readonly reason?: string };

export interface SubtitleSegment {
  readonly id: string;
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

export type Viseme = "A" | "I" | "U" | "E" | "O" | "closed";

export interface LipSyncFrame {
  readonly atMs: number;
  readonly viseme: Viseme;
  /** 0..1 音量包络 */
  readonly volume: number;
}

export interface LipSyncSink {
  update(frame: LipSyncFrame): void | Promise<void>;
  reset?(): void | Promise<void>;
}

export interface TtsAdapterCallbacks {
  onStatus?(status: TtsAdapterStatus, detail?: string): void;
  onSubtitle?(segment: SubtitleSegment): void;
  onLipSync?(frame: LipSyncFrame): void;
  /** 仅音量包络；引擎会转成 A/closed viseme */
  onAudioLevel?(level: number): void;
}

export interface TtsAdapter {
  synthesize(
    input: TtsSynthesisRequest,
    callbacks: TtsAdapterCallbacks,
  ): Promise<TtsSynthesisResult> | TtsSynthesisResult;
  cancel(requestId: string): Promise<void> | void;
  pause?(requestId: string): Promise<void> | void;
  resume?(requestId: string): Promise<void> | void;
}

export interface VoiceSpeakInput {
  readonly text: string;
  readonly voice?: CharacterVoiceProfile | null;
  /** 便捷入口：直接从角色 voice 配置生成 profile */
  readonly characterVoice?: import("../types").CharacterVoice | null;
  readonly requestId?: string;
}

export type VoiceSpeakResult =
  | {
      readonly status: "started";
      readonly requestId: string;
      readonly state: VoiceState;
    }
  | {
      readonly status: "deduped";
      readonly requestId: string;
      readonly state: VoiceState;
    }
  | {
      readonly status: "unsupported";
      readonly requestId: string;
      readonly reason: string;
    }
  | {
      readonly status: "failed";
      readonly requestId: string;
      readonly error: string;
    }
  | { readonly status: "cancelled"; readonly requestId: string };

export interface VoiceSnapshot {
  readonly state: VoiceState;
  readonly requestId: string;
  readonly text: string;
  readonly voice: CharacterVoiceProfile | null;
  readonly segments: readonly SubtitleSegment[];
  readonly subtitle: SubtitleSegment | null;
  readonly positionMs: number;
  readonly durationMs: number;
  readonly audioAvailable: boolean;
  readonly error: string | null;
}

export interface VoiceEngineOptions {
  readonly adapter?: TtsAdapter;
  readonly lipSync?: LipSyncSink;
  readonly clock?: () => number;
  readonly estimateMsPerChar?: number;
}

export interface VoiceEngine {
  speak(input: VoiceSpeakInput): Promise<VoiceSpeakResult>;
  cancel(): Promise<void>;
  pause(): boolean;
  resume(): boolean;
  /** 播放进度（由宿主 audio 元素或 adapter 驱动） */
  updatePlayback(positionMs: number): VoiceSnapshot;
  getSnapshot(): VoiceSnapshot;
  subscribe(listener: (snapshot: VoiceSnapshot) => void): () => void;
}
