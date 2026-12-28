// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearGenUIState,
  compactGenUIForContext,
  loadGenUIState,
  safeExternalUrl,
  sanitizeGenUIText,
  saveGenUIState,
  splitGenUIMessage,
  stripGenUIBlocks,
} from "../genui/protocol";

const PROGRAM = `root = Card([Title("路线"), Chart("bar", [{"x":"周一","y":2}], "x", ["y"])])`;

beforeEach(() => {
  localStorage.clear();
});

describe("splitGenUIMessage", () => {
  it("切分正文与一个闭合代码块", () => {
    const result = splitGenUIMessage(`这是说明\n\n\`\`\`openui\n${PROGRAM}\n\`\`\``);
    expect(result.hasGenUI).toBe(true);
    expect(result.incomplete).toBe(false);
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toMatchObject({ kind: "text" });
    expect(result.segments[1]).toMatchObject({ kind: "genui", streaming: false });
    expect((result.segments[1] as { code: string }).code).toContain("root = Card");
  });

  it("支持多个代码块与 oui 别名，段顺序不变", () => {
    const result = splitGenUIMessage(
      `第一段\n\`\`\`openui\n${PROGRAM}\n\`\`\`\n中间\n\`\`\`oui\nroot = Text("hi")\n\`\`\`\n结尾`,
    );
    expect(result.segments.map((s) => s.kind)).toEqual([
      "text",
      "genui",
      "text",
      "genui",
      "text",
    ]);
    expect(result.hasGenUI).toBe(true);
  });

  it("流式中未闭合的代码块标记为 streaming", () => {
    const result = splitGenUIMessage(`先看这个\n\`\`\`openui\nroot = Col([\n  Title("进行中")`);
    expect(result.incomplete).toBe(true);
    expect(result.segments).toHaveLength(2);
    const block = result.segments[1];
    expect(block.kind).toBe("genui");
    expect(block.kind === "genui" && block.streaming).toBe(true);
  });

  it("普通 Markdown 不产生界面段", () => {
    const result = splitGenUIMessage("**加粗** 和 `代码`");
    expect(result.hasGenUI).toBe(false);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].kind).toBe("text");
  });

  it("其它语言的代码块不会被误判", () => {
    const result = splitGenUIMessage("```ts\nconst a = 1\n```");
    expect(result.hasGenUI).toBe(false);
    expect(stripGenUIBlocks("```ts\nconst a = 1\n```")).toContain("const a = 1");
  });
});

describe("stripGenUIBlocks / compactGenUIForContext", () => {
  it("去掉代码块只保留自然语言", () => {
    expect(stripGenUIBlocks(`说明文字\n\`\`\`openui\n${PROGRAM}\n\`\`\``)).toBe(
      "说明文字",
    );
  });

  it("回传模型时压缩为一句标记，不携带代码", () => {
    const compacted = compactGenUIForContext(`说明\n\`\`\`openui\n${PROGRAM}\n\`\`\``);
    expect(compacted).toContain("说明");
    expect(compacted).toContain("曾渲染交互式界面");
    expect(compacted).not.toContain("root = Card");
  });

  it("纯文本原样返回，避免无意义改写", () => {
    expect(compactGenUIForContext("普通回复")).toBe("普通回复");
  });
});

describe("裸露 DSL（漏写围栏）", () => {
  it("行首 `root = Col(` 也识别为 UI 程序，不当普通文字", () => {
    const result = splitGenUIMessage(
      `给你做了个界面：\nopenui root = Col([Title("路线"), Caption("两天")])\n玩得开心`,
    );
    expect(result.segments.map((s) => s.kind)).toEqual([
      "text",
      "genui",
      "text",
    ]);
    const code = (result.segments[1] as { code: string }).code;
    expect(code.startsWith("root = Col(")).toBe(true);
    expect(stripGenUIBlocks(
      `给你做了个界面：\nopenui root = Col([Title("路线")])\n玩得开心`,
    )).not.toContain("Col(");
  });

  it("流式未闭合的 DSL 标记 streaming，不展示源码", () => {
    const result = splitGenUIMessage(`openui root = Col([Title("进行中"`);
    expect(result.hasGenUI).toBe(true);
    expect(result.incomplete).toBe(true);
    expect(result.segments.every((s) => s.kind === "genui")).toBe(true);
  });

  it("普通代码块里的赋值语句不会被当成 DSL", () => {
    const raw = "示例：\n```js\nroot = Col([1])\n```\n就这样";
    const result = splitGenUIMessage(raw);
    expect(result.hasGenUI).toBe(false);
    expect(sanitizeGenUIText(raw)).toContain("root = Col([1])");
  });

  it("sanitizeGenUIText 去掉截断中的 OpenUI 围栏，保留正常代码块", () => {
    expect(sanitizeGenUIText("我在想```openui\nroot = Col([")).toBe("我在想");
    expect(sanitizeGenUIText("```js\nconst a = 1;\n```")).toContain("const a = 1;");
  });

  it("历史压缩对裸露 DSL 同样生效", () => {
    expect(
      compactGenUIForContext(`前文\nroot = Col([Title("x")])\n后文`),
    ).toContain("此处曾渲染交互式界面");
  });
});

describe("safeExternalUrl", () => {
  it("只允许 http(s)", () => {
    expect(safeExternalUrl("https://example.com/a")).toBe(
      "https://example.com/a",
    );
    expect(safeExternalUrl("http://example.com")).toBe("http://example.com/");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(safeExternalUrl(42)).toBeNull();
  });
});

describe("交互状态持久化", () => {
  it("按会话 + 消息隔离保存并恢复", () => {
    saveGenUIState(1, "m1-0", { guests: 4, done: ["a"] });
    expect(loadGenUIState(1, "m1-0")).toEqual({ guests: 4, done: ["a"] });
    expect(loadGenUIState(2, "m1-0")).toBeUndefined();
    expect(loadGenUIState(1, "m2-0")).toBeUndefined();

    clearGenUIState(1, "m1-0");
    expect(loadGenUIState(1, "m1-0")).toBeUndefined();
  });

  it("损坏数据不影响渲染（返回 undefined）", () => {
    localStorage.setItem("kimo_genui_state_1_bad", "{not json");
    expect(loadGenUIState(1, "bad")).toBeUndefined();
  });
});
