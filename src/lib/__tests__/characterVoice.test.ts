import { beforeEach, describe, expect, it } from "vitest";

import {
  createLive2DLipSyncSink,
  createNoopLipSyncSink,
  createNoopTtsAdapter,
  createVoiceEngine,
  normalizeVoiceProfile,
  resolveVoiceId,
  splitTextIntoSegments,
  subtitleAt,
  voiceProfileFromCharacterVoice,
  type CharacterVoiceProfile,
  type LipSyncFrame,
  type LipSyncSink,
  type SubtitleSegment,
  type TtsAdapter,
  type TtsAdapterCallbacks,
  type TtsSynthesisRequest,
  type TtsSynthesisResult,
} from "../character/voice";

class FakeTtsAdapter implements TtsAdapter {
  requests: TtsSynthesisRequest[] = [];
  cancels: string[] = [];
  pauses: string[] = [];
  resumes: string[] = [];
  callbacks: TtsAdapterCallbacks | null = null;
  result: TtsSynthesisResult = { status: "ready", durationMs: 1000 };
  throwOnSynthesize: Error | null = null;

  synthesize(
    input: TtsSynthesisRequest,
    callbacks: TtsAdapterCallbacks,
  ): TtsSynthesisResult {
    this.requests.push(input);
    this.callbacks = callbacks;
    if (this.throwOnSynthesize) throw this.throwOnSynthesize;
    return this.result;
  }

  cancel(requestId: string): void {
    this.cancels.push(requestId);
  }

  pause(requestId: string): void {
    this.pauses.push(requestId);
  }

  resume(requestId: string): void {
    this.resumes.push(requestId);
  }
}

class FakeLipSync implements LipSyncSink {
  frames: LipSyncFrame[] = [];
  resets = 0;

  update(frame: LipSyncFrame): void {
    this.frames.push(frame);
  }

  reset(): void {
    this.resets += 1;
  }
}

const VOICE: CharacterVoiceProfile = {
  voiceId: "voice-1",
  rate: 1,
  pitch: 0,
  volume: 0.8,
};

beforeEach(() => {
  localStorage.clear();
});

describe("Voice Engine · 配置与降级", () => {
  it("CharacterVoice → profile；无 voiceId / disabled 返回 null", () => {
    const profile = voiceProfileFromCharacterVoice({
      ttsVoice: "zh-CN-XiaoxiaoNeural",
      speed: 1.25,
      volume: "low",
      timbreMap: { happy: "happy-voice" },
    });
    expect(profile).toMatchObject({
      voiceId: "zh-CN-XiaoxiaoNeural",
      rate: 1.25,
      pitch: 0,
      volume: 0.5,
      timbreMap: { happy: "happy-voice" },
    });
    expect(profile && resolveVoiceId(profile, "happy")).toBe("happy-voice");
    expect(profile && resolveVoiceId(profile, "sad")).toBe("zh-CN-XiaoxiaoNeural");
    expect(voiceProfileFromCharacterVoice({ enabled: false, ttsVoice: "x" })).toBeNull();
    expect(voiceProfileFromCharacterVoice({})).toBeNull();
    expect(
      normalizeVoiceProfile({ voiceId: "  ", rate: 9, pitch: -99, volume: 2 }),
    ).toBeNull();
    expect(
      normalizeVoiceProfile({ voiceId: "v", rate: 9, pitch: -99, volume: 2 }),
    ).toMatchObject({ rate: 2, pitch: -12, volume: 1 });
  });

  it("无音频角色 / no-op adapter 安全降级，不抛错", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({ adapter });
    const noVoice = await engine.speak({ text: "你好", characterVoice: {} });
    expect(noVoice).toMatchObject({ status: "unsupported", reason: "no-voice" });
    expect(engine.getSnapshot().state).toBe("idle");
    expect(adapter.requests).toHaveLength(0);

    const noop = createVoiceEngine({ adapter: createNoopTtsAdapter() });
    const unsupported = await noop.speak({ text: "你好", voice: VOICE });
    expect(unsupported).toMatchObject({
      status: "unsupported",
      reason: "no-tts-provider",
    });
    expect(noop.getSnapshot().state).toBe("idle");
  });

  it("真实 adapter 状态：synthesizing → playing → paused/playing → ended", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({ adapter });
    const result = await engine.speak({ text: "第一句。第二句！", voice: VOICE });
    expect(result.status).toBe("started");
    expect(engine.getSnapshot()).toMatchObject({
      state: "playing",
      text: "第一句。第二句！",
      audioAvailable: true,
      durationMs: 1000,
    });
    expect(engine.getSnapshot().segments.length).toBeGreaterThan(1);

    expect(engine.pause()).toBe(true);
    expect(engine.getSnapshot().state).toBe("paused");
    expect(engine.resume()).toBe(true);
    expect(engine.getSnapshot().state).toBe("playing");

    adapter.callbacks?.onStatus?.("ended");
    expect(engine.getSnapshot()).toMatchObject({ state: "ended", subtitle: null });
  });

  it("adapter 抛错 / 返回 failed 只进入 failed，不抛给调用方", async () => {
    const adapter = new FakeTtsAdapter();
    adapter.throwOnSynthesize = new Error("provider down");
    const engine = createVoiceEngine({ adapter });
    const failed = await engine.speak({ text: "你好", voice: VOICE });
    expect(failed).toMatchObject({ status: "failed", error: "provider down" });
    expect(engine.getSnapshot()).toMatchObject({
      state: "failed",
      error: "provider down",
    });

    adapter.throwOnSynthesize = null;
    const next = await engine.speak({ text: "再来", voice: VOICE });
    expect(next.status).toBe("started");
    expect(engine.getSnapshot().state).toBe("playing");
  });
});

describe("Voice Engine · 去重、打断与并发", () => {
  it("同文本/同 voice 去重，不重复合成", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({ adapter });
    await engine.speak({ text: "重复", voice: VOICE });
    const second = await engine.speak({ text: "重复", voice: VOICE });
    expect(second).toMatchObject({ status: "deduped" });
    expect(adapter.requests).toHaveLength(1);
  });

  it("新请求打断旧请求，旧请求结果不会覆盖新状态", async () => {
    const gates: ((result: TtsSynthesisResult) => void)[] = [];
    const cancels: string[] = [];
    const adapter: TtsAdapter = {
      synthesize: () => new Promise<TtsSynthesisResult>((resolve) => gates.push(resolve)),
      cancel: (requestId) => {
        cancels.push(requestId);
      },
    };
    const engine = createVoiceEngine({ adapter });
    const first = engine.speak({ text: "第一段", voice: VOICE });
    await Promise.resolve();
    const second = engine.speak({ text: "第二段", voice: VOICE });
    for (let index = 0; index < 20 && gates.length < 2; index += 1) {
      await Promise.resolve();
    }
    expect(cancels).toHaveLength(1);
    expect(gates).toHaveLength(2);

    gates[1]({ status: "ready", durationMs: 500 });
    const secondResult = await second;
    expect(secondResult.status).toBe("started");
    expect(engine.getSnapshot().text).toBe("第二段");

    gates[0]({ status: "ready", durationMs: 500 });
    const firstResult = await first;
    expect(firstResult.status).toBe("cancelled");
    expect(engine.getSnapshot().text).toBe("第二段");
  });

  it("cancel 清理状态并调用 adapter.cancel", async () => {
    const adapter = new FakeTtsAdapter();
    const lip = new FakeLipSync();
    const engine = createVoiceEngine({ adapter, lipSync: lip });
    await engine.speak({ text: "取消", voice: VOICE });
    const requestId = adapter.requests[0].requestId;
    await engine.cancel();
    expect(adapter.cancels).toContain(requestId);
    expect(engine.getSnapshot()).toMatchObject({
      state: "idle",
      segments: [],
      subtitle: null,
      audioAvailable: false,
    });
    expect(lip.resets).toBeGreaterThan(0);
  });
});

describe("Voice Engine · 字幕与口型", () => {
  it("按句切分并与播放进度对齐，播放结束回 ended", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({ adapter });
    await engine.speak({ text: "你好。世界！", voice: VOICE });
    const segments = engine.getSnapshot().segments;
    expect(segments).toHaveLength(2);
    expect(segments[0].startMs).toBe(0);

    const first = engine.updatePlayback(50);
    expect(first.subtitle?.text).toBe("你好。");
    const second = engine.updatePlayback(900);
    expect(second.subtitle?.text).toBe("世界！");
    const ended = engine.updatePlayback(1000);
    expect(ended.state).toBe("ended");
    expect(ended.subtitle).toBeNull();
  });

  it("splitTextIntoSegments / subtitleAt 纯函数", () => {
    const segments: SubtitleSegment[] = splitTextIntoSegments("甲。乙。", 1000);
    expect(segments.map((item) => item.text)).toEqual(["甲。", "乙。"]);
    expect(segments[0].startMs).toBe(0);
    expect(subtitleAt(segments, 999)?.text).toBe("乙。");
    expect(subtitleAt(segments, 1000)).toBeNull();
  });

  it("onLipSync / onAudioLevel 转发到 sink；ended 时 reset", async () => {
    const adapter = new FakeTtsAdapter();
    const lip = new FakeLipSync();
    const engine = createVoiceEngine({ adapter, lipSync: lip });
    await engine.speak({ text: "口型", voice: VOICE });

    adapter.callbacks?.onLipSync?.({ atMs: 120, viseme: "A", volume: 0.7 });
    adapter.callbacks?.onAudioLevel?.(0);
    expect(lip.frames).toEqual([
      { atMs: 120, viseme: "A", volume: 0.7 },
      { atMs: 0, viseme: "closed", volume: 0 },
    ]);

    adapter.callbacks?.onStatus?.("ended");
    expect(lip.resets).toBeGreaterThan(0);
  });

  it("Live2D 嘴部 sink 映射与 reset；无模型 no-op sink 安全", async () => {
    const calls: string[] = [];
    const sink = createLive2DLipSyncSink({
      setMouthOpen: (value) => {
        calls.push(`mouth:${value}`);
      },
      setViseme: (viseme, value) => {
        calls.push(`viseme:${viseme}:${value}`);
      },
    });
    await sink.update({ atMs: 0, viseme: "A", volume: 0.6 });
    await sink.reset?.();
    expect(calls).toEqual(["mouth:0.6", "viseme:A:0.6", "mouth:0", "viseme:closed:0"]);

    const noop = createNoopLipSyncSink();
    await noop.update({ atMs: 0, viseme: "A", volume: 1 });
    await noop.reset?.();
  });

  it("口型 sink 抛错被隔离，不影响播放状态", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({
      adapter,
      lipSync: {
        update: () => {
          throw new Error("mouth failed");
        },
        reset: () => {
          throw new Error("reset failed");
        },
      },
    });
    await engine.speak({ text: "安全", voice: VOICE });
    expect(() =>
      adapter.callbacks?.onLipSync?.({ atMs: 0, viseme: "A", volume: 1 }),
    ).not.toThrow();
    expect(engine.getSnapshot().state).toBe("playing");
  });
});

describe("Voice Engine · 状态订阅", () => {
  it("订阅能观察到 synthesizing → playing → ended", async () => {
    const adapter = new FakeTtsAdapter();
    const engine = createVoiceEngine({ adapter });
    const states: string[] = [];
    const unsubscribe = engine.subscribe((snapshot) => states.push(snapshot.state));
    await engine.speak({ text: "订阅", voice: VOICE });
    adapter.callbacks?.onStatus?.("ended");
    unsubscribe();
    expect(states).toEqual(expect.arrayContaining(["synthesizing", "playing", "ended"]));
  });
});
