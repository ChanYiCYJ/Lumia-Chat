import { describe, it, expect, beforeEach } from "vitest";
import {
  artifactSnippet,
  artifactSummary,
  clearSessionArtifacts,
  findArtifact,
  formatArtifactsBrief,
  latestArtifact,
  listArtifacts,
  loadArtifactMap,
  migrateArtifactsFromSearchCache,
  previewEmbedUrl,
  isHttpUrl,
  removeArtifact,
  upsertArtifact,
} from "../artifacts";
import type { Artifact } from "../artifacts";

const PAGE = 7;

describe("artifacts 每会话产物", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("按会话隔离存取", () => {
    upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "article",
      title: "番剧盘点",
      content: "A",
    });
    upsertArtifact(PAGE, {
      sessionId: "s2",
      kind: "article",
      title: "另一篇",
      content: "B",
    });
    expect(listArtifacts(PAGE, "s1")).toHaveLength(1);
    expect(listArtifacts(PAGE, "s2")).toHaveLength(1);
    expect(listArtifacts(PAGE, "s1")[0].title).toBe("番剧盘点");
  });

  it("同 topic 或同标题命中时更新而不是新建", () => {
    const a = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "article",
      title: "主题 A",
      topic: "topic-a",
      content: "第一版",
    });
    const b = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "article",
      title: "主题 A 改名",
      topic: "topic-a",
      content: "第二版",
    });
    expect(b.id).toBe(a.id);
    const list = listArtifacts(PAGE, "s1");
    expect(list).toHaveLength(1);
    expect(list[0].content).toBe("第二版");
    expect(list[0].title).toBe("主题 A 改名");
  });

  it("显式 id 命中时更新指定产物", () => {
    const a = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "note",
      title: "笔记",
      content: "v1",
    });
    const b = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "doc",
      title: "完全不同标题",
      content: "v2",
      id: a.id,
    });
    expect(b.id).toBe(a.id);
    expect(findArtifact(PAGE, "s1", a.id)?.content).toBe("v2");
    expect(listArtifacts(PAGE, "s1")).toHaveLength(1);
  });

  it("删除与清空会话产物", () => {
    const a = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "kb",
      title: "知识条目",
      content: "x",
    });
    removeArtifact(PAGE, "s1", a.id);
    expect(listArtifacts(PAGE, "s1")).toHaveLength(0);

    upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "kb",
      title: "另一条",
      content: "y",
    });
    clearSessionArtifacts(PAGE, "s1");
    expect(loadArtifactMap(PAGE).s1).toBeUndefined();
  });

  it("按 updatedAt 倒序返回并给出最近一条", () => {
    const first = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "search",
      title: "旧",
      content: "1",
    });
    const second = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "search",
      title: "新",
      content: "2",
    });
    // 确保时间戳不同（真实实现用 Date.now()，同毫秒时靠数组顺序兜底）
    expect(listArtifacts(PAGE, "s1")[0].id).toBe(second.id);
    expect(latestArtifact(PAGE, "s1", "search")?.id).toBe(second.id);
    expect(findArtifact(PAGE, "s1", first.id)?.title).toBe("旧");
  });

  it("从旧 View 缓存幂等迁移历史文章", () => {
    localStorage.setItem(
      "kimo_ai_viewtopic_7",
      JSON.stringify({ s1: "2026 新番" }),
    );
    localStorage.setItem(
      "kimo_search_cache_v1",
      JSON.stringify({
        "2026 新番": {
          article: "# 新番\n正文",
          sources: [{ title: "来源", url: "https://example.com" }],
        },
      }),
    );
    expect(migrateArtifactsFromSearchCache(PAGE)).toBe(1);
    const list = listArtifacts(PAGE, "s1");
    expect(list[0].kind).toBe("article");
    expect(list[0].content).toContain("新番");
    expect(list[0].sources?.[0].url).toBe("https://example.com");
    // 再次迁移不重复
    expect(migrateArtifactsFromSearchCache(PAGE)).toBe(0);
    expect(listArtifacts(PAGE, "s1")).toHaveLength(1);
  });

  it("产物清单摘要包含类型与 id", () => {
    const a = upsertArtifact(PAGE, {
      sessionId: "s1",
      kind: "article",
      title: "标题",
      content: "c",
    });
    const brief = formatArtifactsBrief(listArtifacts(PAGE, "s1"));
    expect(brief).toContain("文章");
    expect(brief).toContain("标题");
    expect(brief).toContain(a.id);
    expect(formatArtifactsBrief([])).toBe("");
  });
});

describe("artifactSnippet 列表摘要清洗", () => {
  const make = (kind: Artifact["kind"], content: string, title = "测试"): Artifact => ({
    id: "a1",
    sessionId: "s1",
    kind,
    title,
    content,
    createdAt: 1,
    updatedAt: 1,
  });

  it("去掉 Markdown 标记、行内代码与图片，保留正文", () => {
    const text = artifactSnippet(
      "# 项目总结\n\n> 引用一句\n\n- 用 `npm run build` 构建\n- 查看[文档](https://example.com)\n![封面](https://example.com/a.png)\n\n**结论**：整体正常。",
    );
    expect(text).toContain("项目总结");
    expect(text).toContain("引用一句");
    expect(text).toContain("文档");
    expect(text).toContain("整体正常");
    expect(text).not.toContain("npm run build");
    expect(text).not.toContain("http");
    expect(text).not.toContain("![");
    expect(text).not.toContain("#");
    expect(text).not.toContain("**");
  });

  it("丢弃代码块（含未闭合）与原始 JSON", () => {
    expect(artifactSnippet("正文开头\n```json\n{\"a\":1}\n```\n正文结尾")).toBe(
      "正文开头 正文结尾",
    );
    expect(artifactSnippet("```html\n<div>hi</div>\n")).toBe("");
    expect(artifactSnippet('{"name":"Lumia","tags":["a"]}')).toBe("");
  });

  it("清理 file / data 链接", () => {
    expect(
      artifactSnippet("见 file:///tmp/a 和 data:image/png;base64,AAAA"),
    ).toBe("见 和");
  });

  it("清理 HTML / SVG 标签与路径数据", () => {
    expect(
      artifactSnippet(
        '<div class="wrap"><p>可读文字</p><svg viewBox="0 0 24 24"><path d="M12 2L2 7l10 5"/></svg></div>',
      ),
    ).toBe("可读文字");
    expect(artifactSnippet('<svg><path d="M12 2L2 7"/></svg>')).toBe("");
  });

  it("无有效正文时由 artifactSummary 回退到类型描述", () => {
    expect(artifactSummary(make("image", "![图](https://example.com/a.png)"))).toBe(
      "图片内容",
    );
    expect(artifactSummary(make("note", "   \n\n"))).toBe("简短笔记");
  });

  it("摘要重复标题时去掉标题，并折叠空白", () => {
    expect(
      artifactSummary(make("note", "# 周会记录\n\n这周完成了重构。")),
    ).toBe("周会记录 这周完成了重构。");
    const withTitle = make("doc", "# 周会记录\n\n这周完成了重构。", "周会记录");
    expect(artifactSummary(withTitle)).toBe("这周完成了重构。");
  });

  it("限制长度并追加省略号", () => {
    const long = "这是一段很长的正文。".repeat(40);
    const text = artifactSnippet(long, 30);
    expect(text.length).toBeLessThanOrEqual(31);
    expect(text.endsWith("…")).toBe(true);
  });
});

/** iframe 沙箱预览的地址白名单：必须跨源、公网、http(s) */
describe("previewEmbedUrl / isHttpUrl", () => {
  const APP = "https://chat.lumia.app";
  const web = (url?: string, sourceUrl?: string): Artifact => ({
    id: "a1",
    sessionId: "s1",
    kind: "web",
    title: "网页",
    content: "",
    url,
    sources: sourceUrl ? [{ title: "来源", url: sourceUrl }] : undefined,
    createdAt: 1,
    updatedAt: 1,
  });

  it("放行跨源公网 http(s) 地址", () => {
    expect(previewEmbedUrl(web("https://example.com/a"), APP)).toBe(
      "https://example.com/a",
    );
    expect(previewEmbedUrl(web(undefined, "http://docs.example.org/b"), APP)).toBe(
      "http://docs.example.org/b",
    );
  });

  it("拒绝同源地址（否则 allow-scripts 可越权读宿主 localStorage）", () => {
    for (const url of [
      "https://chat.lumia.app/",
      "https://chat.lumia.app/artifact/1",
      "https://CHAT.lumia.app/x",
    ]) {
      expect(previewEmbedUrl(web(url), APP), url).toBe("");
    }
  });

  it("拒绝本机 / 内网地址（防借预览探测内网服务）", () => {
    for (const url of [
      "http://localhost:8787/x",
      "http://127.0.0.1/x",
      "http://192.168.1.1/admin",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.2/x",
    ]) {
      expect(previewEmbedUrl(web(url), APP), url).toBe("");
    }
  });

  it("壳内 file:// 来源（origin 为 null）仍放行跨源 http(s)", () => {
    expect(previewEmbedUrl(web("https://example.com/a"), "null")).toBe(
      "https://example.com/a",
    );
    expect(previewEmbedUrl(web("https://example.com/a"), "")).toBe(
      "https://example.com/a",
    );
  });

  it("拒绝非 http(s) 与相对地址", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "/relative/path",
      "not a url",
      "",
    ]) {
      expect(previewEmbedUrl(web(url), APP), url).toBe("");
    }
  });

  it("isHttpUrl 只认绝对 http(s)", () => {
    expect(isHttpUrl("https://example.com")).toBe(true);
    expect(isHttpUrl("http://example.com")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("//example.com")).toBe(false);
    expect(isHttpUrl("")).toBe(false);
  });
});
