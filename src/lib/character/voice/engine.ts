/**
 * Character Voice Engine · 播放状态机
 * ------------------------------------------------------------------
 * idle → synthesizing → playing ⇄ paused → ended
 *                         ↘ failed（失败隔离，不抛给聊天）
 *
 * - 同文本 + 同 voice 的并发请求去重；
 * - 新请求会打断旧请求并调用 adapter.cancel；
 * - 字幕按句/时间片与 updatePlayback 对齐；
 * - viseme/音量包络转给可注入 LipSyncSink；无模型时 no-op。
 */

import { voiceProfileFromCharacterVoice, normalizeVoiceProfile } from "./profile";
import { createNoopLipSyncSink, createNoopTtsAdapter } from "./runtime";
import {
  estimateSpeechDuration,
  mergeSubtitleSegment,
  splitTextIntoSegments,
  subtitleAt,
} from "./subtitle";
import type {
  CharacterVoiceProfile,
  LipSyncSink,
  TtsAdapter,
  TtsAdapterCallbacks,
  TtsSynthesisResult,
  Viseme,
  VoiceEngine,
  VoiceEngineOptions,
  VoiceSnapshot,
  VoiceSpeakInput,
  VoiceSpeakResult,
} from "./types";

const ACTIVE_STATES = new Set<VoiceSnapshot["state"]>([
  "synthesizing",
  "playing",
  "paused",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createVoiceEngine(options: VoiceEngineOptions = {}): VoiceEngine {
  const adapter: TtsAdapter = options.adapter ?? createNoopTtsAdapter();
  const lipSync: LipSyncSink = options.lipSync ?? createNoopLipSyncSink();
  const clock = options.clock ?? (() => Date.now());
  const estimateMsPerChar = options.estimateMsPerChar ?? 180;

  let snapshot: VoiceSnapshot = {
    state: "idle",
    requestId: "",
    text: "",
    voice: null,
    segments: [],
    subtitle: null,
    positionMs: 0,
    durationMs: 0,
    audioAvailable: false,
    error: null,
  };
  let activeRequestId = "";
  let activeKey = "";
  let generation = 0;
  let counter = 0;
  const listeners = new Set<(next: VoiceSnapshot) => void>();

  const publish = (patch: Partial<VoiceSnapshot>): VoiceSnapshot => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        /* 订阅失败不影响语音/聊天 */
      }
    }
    return snapshot;
  };

  const safeLip = (operation: () => void | Promise<void>): void => {
    try {
      const result = operation();
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch {
      /* 表现层失败隔离 */
    }
  };

  const resetLip = (): void => {
    if (lipSync.reset) safeLip(() => lipSync.reset?.());
  };

  const isActive = (requestId: string): boolean =>
    Boolean(requestId) && activeRequestId === requestId;

  const finishActive = (): void => {
    activeRequestId = "";
    activeKey = "";
  };

  const cancelActive = async (): Promise<void> => {
    const requestId = activeRequestId;
    generation += 1;
    finishActive();
    if (!requestId) return;
    try {
      await adapter.cancel(requestId);
    } catch {
      /* 取消失败不阻塞新请求 */
    }
    resetLip();
  };

  const callbacksFor = (requestId: string): TtsAdapterCallbacks => ({
    onStatus(status, detail) {
      if (!isActive(requestId)) return;
      if (status === "failed") {
        finishActive();
        publish({ state: "failed", error: detail || "tts-failed" });
        resetLip();
        return;
      }
      if (status === "ended") {
        finishActive();
        publish({ state: "ended", subtitle: null, positionMs: snapshot.durationMs });
        resetLip();
        return;
      }
      if (status === "playing" || status === "paused" || status === "synthesizing") {
        publish({ state: status });
      }
    },
    onSubtitle(segment) {
      if (!isActive(requestId)) return;
      const segments = mergeSubtitleSegment(snapshot.segments, segment);
      publish({ segments, subtitle: subtitleAt(segments, snapshot.positionMs) });
    },
    onLipSync(frame) {
      if (!isActive(requestId)) return;
      safeLip(() =>
        lipSync.update({
          atMs: frame.atMs,
          viseme: frame.viseme,
          volume: clamp(frame.volume, 0, 1),
        }),
      );
    },
    onAudioLevel(level) {
      if (!isActive(requestId)) return;
      const volume = clamp(Number.isFinite(level) ? level : 0, 0, 1);
      const viseme: Viseme = volume > 0.02 ? "A" : "closed";
      safeLip(() =>
        lipSync.update({ atMs: snapshot.positionMs, viseme, volume }),
      );
    },
  });

  const engine: VoiceEngine = {
    async speak(input: VoiceSpeakInput): Promise<VoiceSpeakResult> {
      const text = (input.text || "").trim();
      const voice: CharacterVoiceProfile | null =
        normalizeVoiceProfile(input.voice) ??
        voiceProfileFromCharacterVoice(input.characterVoice);
      const requestId = input.requestId || `voice-${++counter}-${clock()}`;

      if (!text) {
        await cancelActive();
        publish({
          state: "idle",
          requestId: "",
          text: "",
          voice: null,
          segments: [],
          subtitle: null,
          audioAvailable: false,
          error: null,
        });
        return { status: "unsupported", requestId, reason: "empty-text" };
      }
      if (!voice) {
        await cancelActive();
        publish({
          state: "idle",
          requestId: "",
          text,
          voice: null,
          segments: [],
          subtitle: null,
          audioAvailable: false,
          error: null,
        });
        return { status: "unsupported", requestId, reason: "no-voice" };
      }

      const dedupeKey = `${voice.voiceId}|${voice.rate}|${voice.pitch}|${voice.volume}|${JSON.stringify(voice.timbreMap ?? {})}|${text}`;
      if (
        activeRequestId &&
        activeKey === dedupeKey &&
        ACTIVE_STATES.has(snapshot.state)
      ) {
        return {
          status: "deduped",
          requestId: activeRequestId,
          state: snapshot.state,
        };
      }

      await cancelActive();
      const token = ++generation;
      activeRequestId = requestId;
      activeKey = dedupeKey;
      publish({
        state: "synthesizing",
        requestId,
        text,
        voice,
        segments: [],
        subtitle: null,
        positionMs: 0,
        durationMs: 0,
        audioAvailable: false,
        error: null,
      });

      let result: TtsSynthesisResult;
      try {
        result = await adapter.synthesize({ requestId, text, voice }, callbacksFor(requestId));
      } catch (error) {
        if (!isActive(requestId) || token !== generation) {
          return { status: "cancelled", requestId };
        }
        finishActive();
        publish({ state: "failed", error: errorMessage(error) });
        resetLip();
        return { status: "failed", requestId, error: errorMessage(error) };
      }

      if (!isActive(requestId) || token !== generation) {
        return { status: "cancelled", requestId };
      }

      if (result.status === "unsupported") {
        finishActive();
        publish({
          state: "idle",
          requestId: "",
          segments: [],
          subtitle: null,
          audioAvailable: false,
          error: null,
        });
        return {
          status: "unsupported",
          requestId,
          reason: result.reason || "tts-unsupported",
        };
      }
      if (result.status === "failed") {
        finishActive();
        publish({ state: "failed", error: result.reason || "tts-failed" });
        resetLip();
        return { status: "failed", requestId, error: result.reason || "tts-failed" };
      }

      const durationMs =
        result.durationMs && result.durationMs > 0
          ? result.durationMs
          : estimateSpeechDuration(text, estimateMsPerChar);
      const segments =
        result.segments && result.segments.length > 0
          ? [...result.segments]
          : snapshot.segments.length > 0
            ? snapshot.segments
            : splitTextIntoSegments(text, durationMs, `${requestId}-seg`);
      publish({
        state: "playing",
        segments,
        subtitle: subtitleAt(segments, 0),
        durationMs,
        audioAvailable: true,
        error: null,
      });
      return { status: "started", requestId, state: snapshot.state };
    },

    async cancel(): Promise<void> {
      await cancelActive();
      publish({
        state: "idle",
        requestId: "",
        text: "",
        voice: null,
        segments: [],
        subtitle: null,
        positionMs: 0,
        durationMs: 0,
        audioAvailable: false,
        error: null,
      });
      resetLip();
    },

    pause(): boolean {
      if (snapshot.state !== "playing" || !activeRequestId) return false;
      try {
        const result = adapter.pause?.(activeRequestId);
        if (result && typeof result.catch === "function") result.catch(() => {});
        publish({ state: "paused" });
        return true;
      } catch (error) {
        finishActive();
        publish({ state: "failed", error: errorMessage(error) });
        resetLip();
        return false;
      }
    },

    resume(): boolean {
      if (snapshot.state !== "paused" || !activeRequestId) return false;
      try {
        const result = adapter.resume?.(activeRequestId);
        if (result && typeof result.catch === "function") result.catch(() => {});
        publish({ state: "playing" });
        return true;
      } catch (error) {
        finishActive();
        publish({ state: "failed", error: errorMessage(error) });
        resetLip();
        return false;
      }
    },

    updatePlayback(positionMs: number): VoiceSnapshot {
      const duration = snapshot.durationMs;
      const position = clamp(
        Number.isFinite(positionMs) ? positionMs : 0,
        0,
        duration > 0 ? duration : Number.MAX_SAFE_INTEGER,
      );
      const ended = snapshot.state === "playing" && duration > 0 && position >= duration;
      if (ended) {
        finishActive();
        resetLip();
      }
      return publish({
        positionMs: position,
        subtitle: ended ? null : subtitleAt(snapshot.segments, position),
        ...(ended ? { state: "ended" as const } : {}),
      });
    },

    getSnapshot(): VoiceSnapshot {
      return { ...snapshot, segments: [...snapshot.segments] };
    },

    subscribe(listener: (next: VoiceSnapshot) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return engine;
}
