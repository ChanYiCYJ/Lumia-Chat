// @vitest-environment jsdom
/**
 * 思考状态缓存回归：
 *  - 只允许写入耗时 `{ ms }`，不得写入模型原始 reasoning；
 *  - 旧版本带 `text` 的历史缓存读取时忽略，并从 sessionStorage 清除。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { loadThinkingMs, saveThinkingMs } from "../thinkingCache";

const PREFIX = "kimo_think_";

function storedValues(): string[] {
  const out: string[] = [];
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (key) out.push(sessionStorage.getItem(key) ?? "");
  }
  return out;
}

describe("thinkingCache 只存耗时", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("写入耗时后可读回，且存储内容不含任何原文", () => {
    saveThinkingMs("m-save", 4_200);

    expect(loadThinkingMs("m-save")).toBe(4_200);
    const raw = sessionStorage.getItem(`${PREFIX}m-save`);
    expect(raw).toBe(JSON.stringify({ ms: 4_200 }));
    expect(raw).not.toContain("text");
    expect(storedValues().join("")).not.toContain("SECRET_REASONING");
  });

  it("历史缓存里的模型原文：读取时忽略并清除，不泄露到调用方", () => {
    const key = `${PREFIX}m-legacy`;
    sessionStorage.setItem(
      key,
      JSON.stringify({ text: "SECRET_REASONING_模型原文", ms: 5_000 }),
    );

    expect(loadThinkingMs("m-legacy")).toBeUndefined();
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("无 id / 非法耗时不会写入存储", () => {
    saveThinkingMs("", 3_000);
    saveThinkingMs("m-zero", 0);
    saveThinkingMs("m-neg", -5);

    expect(sessionStorage.getItem(`${PREFIX}`)).toBeNull();
    expect(sessionStorage.getItem(`${PREFIX}m-zero`)).toBeNull();
    expect(sessionStorage.getItem(`${PREFIX}m-neg`)).toBeNull();
    expect(loadThinkingMs("m-zero")).toBeUndefined();
    expect(loadThinkingMs(undefined)).toBeUndefined();
  });

  it("内容不是 JSON 对象的脏缓存静默降级为 undefined", () => {
    sessionStorage.setItem(`${PREFIX}m-bad`, "not-json");
    sessionStorage.setItem(`${PREFIX}m-num`, "123");

    expect(loadThinkingMs("m-bad")).toBeUndefined();
    expect(loadThinkingMs("m-num")).toBeUndefined();
  });
});
