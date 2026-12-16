// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ArtifactDetail } from "../ArtifactDetail";
import type { Artifact } from "../../lib/artifacts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function webArtifact(url?: string): Artifact {
  return {
    id: "a1",
    sessionId: "s1",
    kind: "web",
    title: "网页产物",
    content: "正文内容",
    url,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("ArtifactDetail 网页预览沙箱", () => {
  let host: HTMLDivElement;
  let root: Root;

  /** jsdom 默认地址为 http://localhost:3000，作为主站来源 */
  function render(artifact: Artifact): HTMLElement {
    act(() => root.render(<ArtifactDetail artifact={artifact} />));
    return host;
  }

  /** 切到「原网页」视图（内嵌预览） */
  function openWebView(): void {
    const tab = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "原网页",
    );
    if (!tab) throw new Error("找不到「原网页」切换按钮");
    act(() => (tab as HTMLButtonElement).click());
  }

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("跨源网页：iframe 只带 allow-scripts / allow-forms，不授予 allow-same-origin", () => {
    render(webArtifact("https://example.com/page"));
    openWebView();

    const iframe = host.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe!.getAttribute("src")).toBe("https://example.com/page");
    expect(iframe!.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe!.getAttribute("allow")).toContain("camera 'none'");
    expect(iframe!.getAttribute("allow")).toContain("geolocation 'none'");
  });

  it("同源地址不内嵌（否则可越权读宿主 localStorage）", () => {
    render(webArtifact("http://localhost:3000/"));
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.textContent).toContain("正文内容");
  });

  it("非 http(s) 与内网地址不内嵌，正文照常可读", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://127.0.0.1/x",
      "http://192.168.1.1/admin",
    ]) {
      render(webArtifact(url));
      expect(host.querySelector("iframe"), url).toBeNull();
      expect(host.textContent, url).toContain("正文内容");
    }
  });
});
