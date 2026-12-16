import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  live2dFallbackTitle,
  resolveLive2DStagePhase,
} from "../live2dFallback";

describe("Live2D 舞台兜底决策", () => {
  it("加载失败一律进入中性占位（不能显示贴图图集）", () => {
    expect(
      resolveLive2DStagePhase({ status: "error", hasFrame: false }),
    ).toBe("placeholder");
    expect(
      resolveLive2DStagePhase({ status: "error", hasFrame: true }),
    ).toBe("placeholder");
  });

  it("上下文丢失/降级时也进入中性占位，即使已有画面", () => {
    expect(
      resolveLive2DStagePhase({ status: "ready", degraded: true, hasFrame: true }),
    ).toBe("placeholder");
    expect(
      resolveLive2DStagePhase({
        status: "loading",
        degraded: true,
        hasFrame: false,
      }),
    ).toBe("placeholder");
  });

  it("正常加载/切换/就绪的覆盖层不变", () => {
    expect(
      resolveLive2DStagePhase({ status: "loading", hasFrame: false }),
    ).toBe("loading");
    expect(
      resolveLive2DStagePhase({ status: "loading", hasFrame: true }),
    ).toBe("switching");
    expect(
      resolveLive2DStagePhase({ status: "ready", hasFrame: true }),
    ).toBe("ready");
  });

  it("WebGL 失败给出可操作标题，其余失败保持中性文案", () => {
    expect(live2dFallbackTitle("WebGL unsupported in this browser")).toBe(
      "当前环境不支持 WebGL",
    );
    expect(live2dFallbackTitle("buildData HTTP 502")).toBe("角色暂时无法显示");
    expect(live2dFallbackTitle()).toBe("角色暂时无法显示");
  });

  it("回归：组件/核心不再把 textures 图集当 poster 渲染", () => {
    const stageSrc = readFileSync(
      `${process.cwd()}/src/components/Live2DStage.tsx`,
      "utf8",
    );
    const bgSrc = readFileSync(
      `${process.cwd()}/src/components/Live2DBackground.tsx`,
      "utf8",
    );
    const coreSrc = readFileSync(
      `${process.cwd()}/src/lib/live2dCoreImpl.ts`,
      "utf8",
    );
    for (const src of [stageSrc, bgSrc, coreSrc]) {
      expect(src).not.toContain("data-live2d-poster");
      expect(src).not.toMatch(/core\.poster/);
      expect(src).not.toMatch(/\bposter\b/);
    }
    // 贴图只能用于模型加载/校验，不得出现在兜底展示路径
    expect(stageSrc).not.toMatch(/textures\s*\[\s*0\s*\]/);
    expect(bgSrc).not.toMatch(/textures\s*\[\s*0\s*\]/);
  });
});
