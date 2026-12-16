// @vitest-environment jsdom
/**
 * Web 技能薄封装单测：只验证转发与不可用降级，确认没有前端核心逻辑。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SkillHostUnavailableError,
  getSkillStatus,
  installSkill,
  invokeSkill,
  isSkillHostAvailable,
  listSkills,
  onSkillInstallProgress,
  searchSkills,
  uninstallSkill,
  updateSkill,
} from "../skillHost";
import type { AgentSkillProgress } from "../skillHost";

function fakeHost() {
  const skills = {
    status: vi.fn(async () => ({ total: 1, broken: 0, entries: [] })),
    list: vi.fn(async () => ({ skills: [] })),
    search: vi.fn(async () => ({
      query: "calendar",
      provider: "skillhub",
      results: [],
      fallback: null,
    })),
    install: vi.fn(async () => ({
      status: "installed",
      coordinate: "@acme/calendar",
      toVersion: "1.0.0",
      security: null,
    })),
    update: vi.fn(async () => ({
      status: "updated",
      coordinate: "@acme/calendar",
      toVersion: "1.1.0",
      security: null,
    })),
    uninstall: vi.fn(async () => ({
      status: "uninstalled",
      coordinate: "@acme/calendar",
    })),
    invoke: vi.fn(async () => ({
      coordinate: "@acme/calendar",
      body: "skill body",
    })),
  };
  const listeners: ((event: { type?: string } & AgentSkillProgress) => void)[] =
    [];
  return {
    skills,
    onEvent: vi.fn(
      (listener: (event: { type?: string } & AgentSkillProgress) => void) => {
        listeners.push(listener);
        return () => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        };
      },
    ),
    emit(event: { type?: string } & AgentSkillProgress) {
      for (const listener of listeners.slice()) listener(event);
    },
  };
}

afterEach(() => {
  delete window.lumiaDesktop;
});

describe("skillHost 薄封装", () => {
  it("可用时只把请求转给 Agent 窄桥", async () => {
    const host = fakeHost();
    window.lumiaDesktop = host;
    expect(isSkillHostAvailable()).toBe(true);

    await getSkillStatus();
    await listSkills();
    await searchSkills("calendar", 5);
    await installSkill("@acme/calendar", "1.0.0");
    await updateSkill("@acme/calendar");
    await uninstallSkill("@acme/calendar");
    await invokeSkill("@acme/calendar");

    expect(host.skills.status).toHaveBeenCalledTimes(1);
    expect(host.skills.list).toHaveBeenCalledTimes(1);
    expect(host.skills.search).toHaveBeenCalledWith({
      query: "calendar",
      limit: 5,
    });
    expect(host.skills.install).toHaveBeenCalledWith({
      coordinate: "@acme/calendar",
      version: "1.0.0",
    });
    expect(host.skills.update).toHaveBeenCalledWith("@acme/calendar");
    expect(host.skills.uninstall).toHaveBeenCalledWith("@acme/calendar");
    expect(host.skills.invoke).toHaveBeenCalledWith({
      coordinate: "@acme/calendar",
    });
  });

  it("安装进度只透传 skills:install-progress，并可取消订阅", () => {
    const host = fakeHost();
    window.lumiaDesktop = host;
    const seen: string[] = [];
    const off = onSkillInstallProgress((event) => seen.push(event.phase));

    const progress = {
      type: "skills:install-progress",
      installId: "i1",
      coordinate: "@acme/calendar",
      phase: "scanning",
      percent: 30,
      message: "扫描",
    };
    host.emit(progress);
    host.emit({ ...progress, type: "workspace:changed" });
    expect(seen).toEqual(["scanning"]);

    off();
    host.emit({ ...progress, phase: "done" });
    expect(seen).toEqual(["scanning"]);
  });

  it("浏览器独立部署时显式不可用，不在前端伪造实现", async () => {
    expect(isSkillHostAvailable()).toBe(false);
    await expect(listSkills()).rejects.toBeInstanceOf(SkillHostUnavailableError);
    expect(() => onSkillInstallProgress(() => undefined)()).not.toThrow();
  });

  it("红线：薄封装源码不含文件系统、解压、子进程或签名校验", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/lib/skillHost.ts"),
      "utf8",
    );
    for (const forbidden of [
      "node:fs",
      "child_process",
      "execFile",
      "spawn(",
      "fflate",
      "unzip",
      "verifySignature",
      "skillhub",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
