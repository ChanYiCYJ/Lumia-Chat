import { describe, expect, it } from "vitest";

import { resolveHeadAnchor } from "../live2dAnchor";
import type { Live2dModelViewport } from "../live2dCore";

function viewport(overrides: Partial<Live2dModelViewport> = {}): Live2dModelViewport {
  return {
    x: 0.3,
    y: 0.2,
    width: 0.4,
    height: 0.6,
    containerWidth: 390,
    containerHeight: 844,
    source: "model",
    ...overrides,
  };
}

describe("Live2D 头部锚点", () => {
  it("头顶空间足够时放在头部上方，并在画布内", () => {
    const anchor = resolveHeadAnchor({
      viewport: viewport(),
      containerWidth: 390,
      containerHeight: 844,
    });
    expect(anchor.placement).toBe("top");
    expect(anchor.fallback).toBe(false);
    expect(anchor.yPx).toBeLessThan(844 * 0.26);
    expect(anchor.xPx).toBeGreaterThan(0);
    expect(anchor.xPx).toBeLessThan(390);
  });

  it("人物占满屏幕（头顶无空间）时改为头部侧上方，且不溢出右边界", () => {
    const anchor = resolveHeadAnchor({
      viewport: viewport({ x: 0.02, y: 0.02, width: 0.96, height: 1 }),
      containerWidth: 390,
      containerHeight: 844,
    });
    expect(anchor.placement).toBe("right");
    expect(anchor.xPx).toBeGreaterThan(390 * 0.5);
    expect(anchor.xPx + anchor.maxWidthPx).toBeLessThanOrEqual(390 - 12 + 0.5);
    expect(anchor.maxWidthPx).toBeGreaterThanOrEqual(72);
  });

  it("模型位置/缩放变化会带动锚点（不是固定屏幕坐标）", () => {
    const a = resolveHeadAnchor({
      viewport: viewport({ x: 0.2, width: 0.3 }),
      containerWidth: 390,
      containerHeight: 844,
    });
    const b = resolveHeadAnchor({
      viewport: viewport({ x: 0.45, y: 0.1, width: 0.5, height: 0.5 }),
      containerWidth: 390,
      containerHeight: 844,
    });
    expect(a.xPx).not.toBeCloseTo(b.xPx, 1);
    expect(a.yPx).not.toBeCloseTo(b.yPx, 1);
  });

  it("拿不到模型包围盒时使用可配置默认锚点", () => {
    const anchor = resolveHeadAnchor({
      viewport: null,
      containerWidth: 390,
      containerHeight: 844,
    });
    expect(anchor.fallback).toBe(true);
    expect(anchor.yPx).toBeGreaterThan(0);
    expect(anchor.xPx).toBeGreaterThan(0);
    expect(anchor.xPx + anchor.maxWidthPx).toBeLessThanOrEqual(390);
  });

  it("窄容器也不会把胶囊推出屏幕", () => {
    const anchor = resolveHeadAnchor({
      viewport: viewport({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        containerWidth: 280,
        containerHeight: 600,
      }),
      containerWidth: 280,
      containerHeight: 600,
    });
    expect(anchor.maxWidthPx).toBeGreaterThanOrEqual(72);
    expect(anchor.xPx).toBeGreaterThanOrEqual(12);
    expect(anchor.xPx + anchor.maxWidthPx).toBeLessThanOrEqual(280);
  });
});
