/**
 * P1 Shadow：输入分类与置信度（对应设计文档 §4–§5）
 * 覆盖：各信号加分、负信号封顶、并列取浅、输出形态建议。
 */
import { describe, expect, it } from "vitest";
import {
  classifyInput,
  decideOutputForm,
  extractInputSignals,
  scoreDepth,
} from "../agent/orchestrator";

describe("Shadow 输入分类", () => {
  it("短寒暄 → D0 + chat 形态", () => {
    const r = classifyInput({ text: "你好" });
    expect(r.depth).toBe("D0");
    expect(r.outputForm).toBe("chat");
    expect(r.outputReason).toBe("shortGreeting");
    expect(r.signals).toContain("short");
    expect(r.confidence).toBeGreaterThan(0.8);
  });

  it("信息检索意图 → D1（D1 得分高于 D2）", () => {
    const r = classifyInput({
      text: "介绍一下 React 19 的新特性",
      infoQuery: true,
    });
    expect(r.depth).toBe("D1");
    expect(r.scores.D1).toBeGreaterThan(r.scores.D2);
    expect(r.outputForm).toBe("answer");
    expect(r.signals).toContain("infoQuery");
  });

  it("带 URL → D1（优先抓页而不是检索）", () => {
    const r = classifyInput({
      text: "看看 https://example.com/docs 这篇说明",
      hasUrl: true,
    });
    expect(r.depth).toBe("D1");
    expect(r.signals).toContain("url");
  });

  it("Notion / 知识融合 → D2（多源取证）", () => {
    const r = classifyInput({
      text: "把我 Notion 里的笔记和本地知识库综合整理一下",
      notion: true,
      fusion: true,
    });
    expect(r.depth).toBe("D2");
    expect(r.signals).toContain("multiSource");
  });

  it("长文/文章意图 → D3 + document", () => {
    const r = classifyInput({
      text: "帮我写一篇 2026 年国产手机盘点，要求有数据对比",
      article: true,
    });
    expect(r.depth).toBe("D3");
    expect(r.outputForm).toBe("document");
    expect(r.outputReason).toBe("articleIntent");
    expect(r.confidence).toBeGreaterThan(0.8);
  });

  it("学习/复习意图 → 卡片形态", () => {
    const r = classifyInput({ text: "帮我复习一下闭包和作用域，出几道练习题" });
    expect(r.outputForm).toBe("cards");
    expect(r.depth).toBe("D1");
    expect(r.signals).toContain("study");
  });

  it("并列得分取更浅的一档（保守）", () => {
    const signals = extractInputSignals({
      text: "看看这个链接里的内容，顺便整理我的 Notion 笔记",
      hasUrl: true,
      notion: true,
    });
    const r = scoreDepth(signals);
    expect(r.scores.D1).toBe(r.scores.D2);
    expect(r.depth).toBe("D1");
  });
});

describe("Shadow 负信号抑制", () => {
  it("用户要求简短 → 封顶 D1，并降低置信度", () => {
    const plain = classifyInput({
      text: "什么是闭包？它的应用场景有哪些",
      infoQuery: true,
    });
    const concise = classifyInput({
      text: "简短回答：什么是闭包？它的应用场景有哪些",
      infoQuery: true,
    });
    expect(concise.depth).toBe("D1");
    expect(concise.signals).toContain("-concise");
    expect(concise.confidence).toBeLessThan(plain.confidence);
  });

  it("代码块/长粘贴 → 封顶 D1（不因 Notion 信号升到 D2）", () => {
    const r = classifyInput({
      text: "```js\nconst a = 1;\n```\n顺便整理我 Notion 里的笔记",
      notion: true,
    });
    expect(r.depth).toBe("D1");
    expect(r.signals).toContain("-codePaste");
  });

  it("联网关闭 → 封顶 D1", () => {
    const r = classifyInput({
      text: "把我 Notion 里的笔记整理成一份清单",
      notion: true,
      webAllowed: false,
    });
    expect(r.depth).toBe("D1");
    expect(r.signals).toContain("-webOff");
  });

  it("极短非问句 → 封顶 D0，标记 -tooShort", () => {
    const r = classifyInput({ text: "嗯" });
    expect(r.depth).toBe("D0");
    expect(r.signals).toContain("-tooShort");
    expect(r.confidence).toBeLessThanOrEqual(0.9);
  });
});

describe("Shadow 信号提取与形态", () => {
  it("附件数量负数被归一为 0", () => {
    const s = extractInputSignals({ text: "帮我看看这个", attachments: -3 });
    expect(s.attachments).toBe(0);
  });

  it("问句识别不依赖 infoQuery", () => {
    const s = extractInputSignals({ text: "这个怎么用？" });
    expect(s.isQuestion).toBe(true);
  });

  it("输出形态：默认 answer、寒暄 chat", () => {
    expect(
      decideOutputForm(
        extractInputSignals({
          text: "帮我梳理一下这三个方案在成本和维护性上的差异",
        }),
      ).form,
    ).toBe("answer");
    expect(decideOutputForm(extractInputSignals({ text: "在吗" })).form).toBe(
      "chat",
    );
  });
});
