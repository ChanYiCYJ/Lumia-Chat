import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
  fallbackCharacterHeadAnchor,
} from "../live2dAnchor";

describe("fallbackCharacterHeadAnchor：模型坐标不可用时的可配置锚点", () => {
  it("按默认比例落在手机沉浸视口的安全区", () => {
    const a = fallbackCharacterHeadAnchor(390, 844);
    expect(a.source).toBe("fallback");
    expect(a.containerWidth).toBe(390);
    expect(a.containerHeight).toBe(844);
    expect(a.x).toBeCloseTo(195);
    expect(a.y).toBeCloseTo(135, 0);
    expect(a.width).toBeGreaterThan(150);
    expect(a.height).toBeGreaterThan(150);
  });

  it("自定义比例生效", () => {
    const a = fallbackCharacterHeadAnchor(400, 800, {
      x: 0.4,
      y: 0.2,
      width: 0.5,
      height: 0.3,
    });
    expect(a.x).toBeCloseTo(160);
    expect(a.y).toBeCloseTo(160);
    expect(a.width).toBeCloseTo(200);
    expect(a.height).toBeCloseTo(240);
  });

  it("小容器/桌面宽度都不会出现负坐标或越界", () => {
    for (const [w, h] of [
      [320, 480],
      [1280, 800],
      [1, 1],
    ]) {
      const a = fallbackCharacterHeadAnchor(w, h);
      expect(a.x - a.width / 2).toBeGreaterThanOrEqual(0);
      expect(a.x + a.width / 2).toBeLessThanOrEqual(Math.max(1, w));
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.y + a.height).toBeLessThanOrEqual(Math.max(1, h));
      expect(Number.isFinite(a.y)).toBe(true);
    }
  });

  it("默认比例是 75–80% 说话胶囊宽度的基准（头部宽约 55%）", () => {
    expect(DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS.width).toBe(0.55);
    expect(DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS.y).toBe(0.16);
  });
});
