import { describe, expect, it } from "vitest";
import {
  IMMUTABLE_CACHE,
  LIVE2D_META_CACHE,
  isProxyableUrl,
  proxyHeaders,
} from "../proxyGuard";

describe("isProxyableUrl", () => {
  it("allows public http/https targets", () => {
    expect(isProxyableUrl("https://i.pximg.net/a.jpg")).toBe(true);
    expect(isProxyableUrl("http://example.com/model.json")).toBe(true);
  });

  it("rejects localhost, private ranges and non-http schemes", () => {
    for (const url of [
      "http://localhost:8787/x",
      "http://127.0.0.1/x",
      "http://10.0.0.8/x",
      "http://192.168.1.1/x",
      "http://172.16.0.1/x",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/x",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(isProxyableUrl(url), url).toBe(false);
    }
  });

  it("allows private-looking public domains and boundary IPs", () => {
    expect(isProxyableUrl("https://10.example.com/a.png")).toBe(true);
    expect(isProxyableUrl("https://172.32.0.1.example.com/a.png")).toBe(true);
    expect(isProxyableUrl("http://172.32.0.1/a.png")).toBe(true);
    expect(isProxyableUrl("http://8.8.8.8/a.png")).toBe(true);
  });
});

describe("proxyHeaders", () => {
  it("refuses executable content types", () => {
    for (const ct of [
      "text/html",
      "text/html; charset=utf-8",
      "application/xhtml+xml",
      "text/xml",
      "application/xml",
      "image/svg+xml",
    ]) {
      expect(proxyHeaders(ct, "image/jpeg"), ct).toBeNull();
    }
  });

  it("passes images, json and octet-stream with nosniff", () => {
    for (const ct of ["image/png", "application/json", "application/octet-stream"]) {
      expect(proxyHeaders(ct, "image/jpeg")).toMatchObject({
        "Content-Type": ct,
        "X-Content-Type-Options": "nosniff",
      });
    }
  });

  it("falls back when the upstream omits content-type", () => {
    expect(proxyHeaders(null, "image/jpeg")).toMatchObject({
      "Content-Type": "image/jpeg",
    });
  });

  it("默认 1 天缓存，Live2D 资源可覆盖为 immutable / 元数据 1 小时", () => {
    expect(proxyHeaders("image/png", "image/png")?.["Cache-Control"]).toBe(
      "public, max-age=86400",
    );
    expect(
      proxyHeaders("image/png", "image/png", IMMUTABLE_CACHE)?.["Cache-Control"],
    ).toBe("public, max-age=31536000, immutable");
    expect(
      proxyHeaders("application/json", "application/json", LIVE2D_META_CACHE)?.[
        "Cache-Control"
      ],
    ).toBe("public, max-age=3600");
  });
});
