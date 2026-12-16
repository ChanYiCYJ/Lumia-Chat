// Live2D 埋点模块单测（帧率分位/显存快照/开关与重置）
import { describe, expect, it, beforeEach } from "vitest";
import {
  _resetMetrics,
  frameStats,
  metricsEnabled,
  recordError,
  recordFrame,
  recordLoad,
  recordPause,
  recordPrefetch,
  recordRecovery,
  recordResize,
  recordSceneFrame,
  setScene,
  setVram,
  snapshot,
  measure,
} from "../live2dMetrics";

beforeEach(() => {
  _resetMetrics();
  try {
    localStorage.setItem("kimo_l2d_metrics", "1");
  } catch {
    /* jsdom 环境下可用 */
  }
});

describe("live2dMetrics", () => {
  it("默认在 dev / 开关打开时启用", () => {
    _resetMetrics();
    expect(metricsEnabled()).toBe(true);
  });

  it("帧统计输出 p50/p95 与长帧占比", () => {
    // 60fps × 90 帧 + 10 帧 100ms 长帧
    for (let i = 0; i < 90; i++) recordFrame(1000 / 60);
    for (let i = 0; i < 10; i++) recordFrame(100);
    const s = frameStats();
    expect(s.samples).toBe(100);
    expect(s.p50Fps).toBe(60);
    // 长帧（>50ms）占 10%
    expect(s.longFrameRatio).toBeCloseTo(0.1, 2);
    expect(s.p95Ms).toBeGreaterThan(50);
  });

  it("环形缓冲只保留最近 240 帧", () => {
    for (let i = 0; i < 400; i++) recordFrame(16);
    expect(frameStats().samples).toBe(240);
  });

  it("非法帧间隔被忽略", () => {
    recordFrame(0);
    recordFrame(-5);
    recordFrame(Number.NaN);
    expect(frameStats().samples).toBe(0);
  });

  it("快照包含 timeline / 显存 / 错误 / 恢复 / 加载", () => {
    measure("first-frame", 812.4);
    setVram({ textureBytes: 4194304, textureCount: 1, framebufferBytes: 1048576 });
    recordError("context-lost");
    recordError("context-lost");
    recordRecovery("context-restored", 420);
    recordLoad("001_casual", 1500, true);
    const s = snapshot();
    expect(s.enabled).toBe(true);
    expect(s.timeline["first-frame"]).toBe(812);
    expect(s.vram.totalBytes).toBe(4194304 + 1048576);
    expect(s.errors["context-lost"]).toBe(2);
    expect(s.recoveries[0]).toMatchObject({ kind: "context-restored", ms: 420 });
    expect(s.loads[0]).toMatchObject({ model: "001_casual", ok: true });
  });

  it("重置后清空全部缓冲", () => {
    recordFrame(16);
    recordError("x");
    _resetMetrics();
    const s = snapshot();
    expect(s.frames.samples).toBe(0);
    expect(s.errors).toEqual({});
  });

  it("场景化帧率：各档位帧数、暂停时长与 resize 次数可采集", () => {
    setScene("idle", 30);
    for (let i = 0; i < 30; i++) recordSceneFrame("idle");
    setScene("active", 60);
    for (let i = 0; i < 60; i++) recordSceneFrame("active");
    recordPause(1200.4);
    recordResize();
    recordResize();
    const s = snapshot();
    expect(s.scene).toMatchObject({
      mode: "active",
      fpsCap: 60,
      idleFrames: 30,
      activeFrames: 60,
      pausedMs: 1200,
      resizes: 2,
    });
    _resetMetrics();
    expect(snapshot().scene).toMatchObject({
      mode: "idle",
      idleFrames: 0,
      activeFrames: 0,
      pausedMs: 0,
      resizes: 0,
    });
  });

  it("预取分层：按层累计字节与请求数", () => {
    recordPrefetch(20480, "first-screen");
    recordPrefetch(10240, "emotion");
    recordPrefetch(0, "emotion"); // 非法字节忽略
    const s = snapshot();
    expect(s.prefetch.bytes).toBe(30720);
    expect(s.prefetch.requests).toBe(2);
    expect(s.prefetch.tiers).toMatchObject({
      "first-screen": 20480,
      emotion: 10240,
    });
    _resetMetrics();
    expect(snapshot().prefetch).toEqual({ bytes: 0, requests: 0, tiers: {} });
  });
});
