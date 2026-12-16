// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSkillsSection } from "../AgentSkillsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const skills = [
  {
    id: "s1",
    coordinate: "@acme/calendar",
    name: "calendar",
    description: "日历查询",
    version: "1.0.0",
    scope: "user",
    enabled: true,
    scanState: "ok",
    risk: "low" as const,
    capabilitiesDeclared: true,
    approvalRequired: false,
    missingGrants: [],
    installed: true,
    installedVersion: "1.0.0",
  },
];

function installFakeHost() {
  window.lumiaDesktop = {
    skills: {
      status: vi.fn(async () => ({ total: 1, broken: 0, entries: skills })),
      list: vi.fn(async () => ({ skills })),
      search: vi.fn(async () => ({
        query: "calendar",
        provider: "skillhub",
        results: [],
        fallback: null,
      })),
      install: vi.fn(),
      update: vi.fn(),
      uninstall: vi.fn(),
      invoke: vi.fn(),
    },
    onEvent: vi.fn(() => () => undefined),
  };
}

describe("AgentSkillsSection", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    delete window.lumiaDesktop;
  });

  async function render(): Promise<void> {
    await act(async () => {
      root.render(<AgentSkillsSection />);
      await Promise.resolve();
    });
  }

  it("从 Agent 读取技能并展示来源/版本/风险/状态", async () => {
    installFakeHost();
    await render();

    expect(host.textContent).toContain("Agent 技能 · SkillHub");
    expect(host.textContent).toContain("calendar");
    expect(host.textContent).toContain("来源 acme");
    expect(host.textContent).toContain("版本 1.0.0");
    expect(host.textContent).toContain("低风险");
    expect(host.textContent).toContain("已启用");
    expect(window.lumiaDesktop?.skills.status).toHaveBeenCalledTimes(1);
  });

  it("没有 Agent 桥时提示在桌面端管理，不显示安装入口", async () => {
    await render();
    expect(host.textContent).toContain("当前浏览器没有连接 Lumia Agent");
    expect(host.textContent).not.toContain("搜索 SkillHub");
  });
});
