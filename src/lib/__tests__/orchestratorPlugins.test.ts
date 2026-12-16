/**
 * P4：插件只读 policy（三档 UI 与 ctx.mode 已删除）
 * 覆盖：policy 生效路径 + 无 policy 的默认策略（关闭编排开关的回滚路径）。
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
    sessionId: "p4",
    ...overrides,
  };
}

const names = (list: { name: string }[]) => list.map((t) => t.name);

describe("P4 插件工具下发", () => {
  it("policy 禁止联网 → 不下发 web_search", () => {
    const policy: ToolPolicyView = decideTurnPolicy({
      webEnabled: false,
    }).tools;
    const tools = createAgentTools(ctx({ policy }));
    expect(names(tools)).not.toContain("web_search");
    expect(names(tools)).toContain("kb_save");
  });

  it("policy 允许联网 → 下发 web_search", () => {
    const policy = decideTurnPolicy({ webEnabled: true }).tools;
    expect(names(createAgentTools(ctx({ policy })))).toContain("web_search");
  });

  it("回滚路径：无 policy 时按默认策略（允许联网）", () => {
    expect(names(createAgentTools(ctx()))).toContain("web_search");
  });
});

describe("P4 联网守卫与深度", () => {
  it("policy 拒绝联网时 guard 给出原因", () => {
    const policy = decideTurnPolicy({ webEnabled: false }).tools;
    expect(guardTool("web_search", ctx({ policy }))).toMatch(/不允许联网/);
    expect(guardTool("kb_save", ctx({ policy }))).toBeUndefined();
  });

  it("无 policy 时默认允许联网", () => {
    expect(guardTool("web_search", ctx())).toBeUndefined();
  });

  it("webDepth：policy 生效，缺省为浅联网", () => {
    const deep = decideTurnPolicy({ mode: "deep", webEnabled: true }).tools;
    expect(webDepthOf(ctx({ policy: deep }))).toBe("deep");
    expect(webDepthOf(ctx())).toBe("shallow");
  });

  it("webAllowed / forgeAllowed：policy 生效，缺省全部允许", () => {
    const off = decideTurnPolicy({ mode: "fast" }).tools;
    expect(webAllowed(ctx({ policy: off }))).toBe(false);
    expect(webAllowed(ctx())).toBe(true);
    expect(forgeAllowed(ctx({ policy: off }))).toBe(false);
    expect(forgeAllowed(ctx())).toBe(true);
  });
});
