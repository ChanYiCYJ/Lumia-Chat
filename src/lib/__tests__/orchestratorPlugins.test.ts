/**
 * P2：插件按 policy 取工具/联网/深度（对应设计文档 §4.5、§10）
 * 覆盖：policy 生效路径 + 无 policy 的旧路径（回滚）。
 */
import { describe, expect, it } from "vitest";
import { decideTurnPolicy } from "../agent/orchestrator";
import type { ToolPolicyView } from "../agent/orchestrator";
import { createAgentTools, guardTool } from "../agent/piTools";
import type { ToolContext } from "../agent/piTools";
import {
  forgeAllowed,
  webAllowed,
  webDepthOf,
} from "../agent/plugins/shared";

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    pageId: 3,
    sessionId: "p2",
    mode: "auto",
    webEnabled: true,
    ...overrides,
  };
}

const names = (list: { name: string }[]) => list.map((t) => t.name);

describe("P2 插件工具下发", () => {
  it("policy 禁止联网 → 不下发 web_search（即使 mode=auto）", () => {
    const policy: ToolPolicyView = decideTurnPolicy({
      mode: "fast",
      webEnabled: false,
    }).tools;
    const tools = createAgentTools(ctx({ policy }));
    expect(names(tools)).not.toContain("web_search");
    expect(names(tools)).toContain("kb_save");
  });

  it("policy 允许联网 → 下发 web_search", () => {
    const policy = decideTurnPolicy({ mode: "auto", webEnabled: true }).tools;
    expect(names(createAgentTools(ctx({ policy })))).toContain("web_search");
  });

  it("回滚路径：无 policy 时按旧 mode 分支", () => {
    expect(names(createAgentTools(ctx({ mode: "fast" })))).not.toContain(
      "web_search",
    );
    expect(names(createAgentTools(ctx({ mode: "auto" })))).toContain(
      "web_search",
    );
  });
});

describe("P2 联网守卫与深度", () => {
  it("policy 拒绝联网时 guard 给出原因", () => {
    const policy = decideTurnPolicy({
      mode: "fast",
      webEnabled: false,
    }).tools;
    expect(guardTool("web_search", ctx({ policy }))).toMatch(/不可用|Fast/);
    expect(guardTool("kb_save", ctx({ policy }))).toBeUndefined();
  });

  it("无 policy 时保持旧文案（Fast）", () => {
    expect(guardTool("web_search", ctx({ mode: "fast" }))).toMatch(/Fast/);
  });

  it("webDepth：policy 优先，缺省回退 mode", () => {
    const deep = decideTurnPolicy({ mode: "deep", webEnabled: true }).tools;
    expect(webDepthOf(ctx({ mode: "auto", policy: deep }))).toBe("deep");
    expect(webDepthOf(ctx({ mode: "auto" }))).toBe("shallow");
    expect(webDepthOf(ctx({ mode: "deep" }))).toBe("deep");
  });

  it("webAllowed / forgeAllowed：policy 优先，缺省回退 mode", () => {
    const fast = decideTurnPolicy({ mode: "fast" }).tools;
    expect(webAllowed(ctx({ mode: "auto", policy: fast }))).toBe(false);
    expect(webAllowed(ctx({ mode: "auto" }))).toBe(true);
    expect(webAllowed(ctx({ mode: "fast" }))).toBe(false);

    expect(forgeAllowed(ctx({ mode: "auto", policy: fast }))).toBe(false);
    expect(forgeAllowed(ctx({ mode: "auto" }))).toBe(true);
    expect(forgeAllowed(ctx({ mode: "fast" }))).toBe(false);
  });
});
