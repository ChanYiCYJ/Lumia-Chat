import { describe, expect, it } from "vitest";
import {
  allowedOrigins,
  applyCors,
  parseOriginList,
  preflightHeaders,
  resolveCors,
  SHELL_ORIGINS,
} from "../cors";

const SITE = "https://lumia.example.com";

describe("parseOriginList / allowedOrigins", () => {
  it("splits on commas and whitespace, drops empties and duplicates", () => {
    expect(
      parseOriginList(" https://a.example.com , https://b.example.com\nhttps://a.example.com "),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
    expect(parseOriginList("")).toEqual([]);
    expect(parseOriginList(null)).toEqual([]);
  });

  it("normalizes trailing slashes and case", () => {
    expect(parseOriginList("https://A.Example.com/")).toEqual([
      "https://a.example.com",
    ]);
  });

  it("always contains the built-in shell origins plus env extras", () => {
    const set = allowedOrigins("https://extra.example.com");
    for (const o of SHELL_ORIGINS) expect(set.has(o)).toBe(true);
    expect(set.has("https://extra.example.com")).toBe(true);
  });
});

describe("resolveCors", () => {
  it("no Origin header → passthrough without CORS headers", () => {
    expect(resolveCors(null, SITE)).toEqual({ kind: "none", origin: null });
    expect(resolveCors("", SITE)).toEqual({ kind: "none", origin: null });
  });

  it("same-origin (web deployment) → no CORS headers, unchanged behavior", () => {
    expect(resolveCors(SITE, SITE)).toEqual({
      kind: "same-origin",
      origin: "https://lumia.example.com",
    });
    // 大小写/尾斜杠差异不影响判定
    expect(resolveCors("HTTPS://Lumia.Example.com", SITE).kind).toBe(
      "same-origin",
    );
  });

  it("desktop / mobile shell origins are allowed", () => {
    for (const o of [
      "tauri://localhost",
      "http://tauri.localhost",
      "https://tauri.localhost",
      "capacitor://localhost",
      "ionic://localhost",
      "https://localhost",
    ]) {
      expect(resolveCors(o, SITE), o).toEqual({ kind: "allowed", origin: o });
    }
  });

  it("env whitelist extends the defaults", () => {
    expect(resolveCors("https://extra.example.com", SITE).kind).toBe("denied");
    expect(
      resolveCors("https://extra.example.com", SITE, "https://extra.example.com")
        .kind,
    ).toBe("allowed");
  });

  it("unknown origins and opaque null origin are denied", () => {
    expect(resolveCors("https://evil.example.com", SITE)).toEqual({
      kind: "denied",
      origin: null,
    });
    expect(resolveCors("null", SITE).kind).toBe("denied");
    // 子域不等于同源
    expect(resolveCors("https://sub.lumia.example.com", SITE).kind).toBe(
      "denied",
    );
  });
});

describe("applyCors / preflightHeaders", () => {
  it("echoes the concrete origin instead of * and varies on Origin", () => {
    const h = applyCors(new Headers({ Vary: "Accept-Encoding" }), "tauri://localhost");
    expect(h.get("Access-Control-Allow-Origin")).toBe("tauri://localhost");
    expect(h.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(h.get("Vary")).toBe("Accept-Encoding, Origin");
  });

  it("does not duplicate Vary tokens", () => {
    const h = applyCors(new Headers({ Vary: "origin" }), "tauri://localhost");
    expect(h.get("Vary")).toBe("origin");
  });

  it("preflight answers with methods, echoed headers and a cache age", () => {
    const h = preflightHeaders("capacitor://localhost", "authorization,Content-Type");
    expect(h["Access-Control-Allow-Origin"]).toBe("capacitor://localhost");
    expect(h["Access-Control-Allow-Methods"]).toContain("OPTIONS");
    expect(h["Access-Control-Allow-Methods"]).toContain("PATCH");
    expect(h["Access-Control-Allow-Headers"]).toBe("authorization,Content-Type");
    expect(h["Access-Control-Max-Age"]).toBe("86400");
    expect(h.Vary).toContain("Origin");
    expect(h["Access-Control-Allow-Credentials"]).toBeUndefined();
  });

  it("preflight falls back to a default header list", () => {
    const h = preflightHeaders("tauri://localhost", null);
    expect(h["Access-Control-Allow-Headers"]).toContain("Authorization");
  });
});
