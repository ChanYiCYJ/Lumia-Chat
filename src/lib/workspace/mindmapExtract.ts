/**
 * 从「一轮对话」抽取思维导图增量（确定性解析，不调用模型）
 * ------------------------------------------------------------------
 * 依据只有两处：本轮用户输入 + 本轮助手回复（即用户在聊天里已经看得见的内容），
 * 外加可选的资料/产物引用匹配。因此不会把模型隐藏的逐字思考过程倒进导图，
 * 只产出面向用户的主题、问题、结论、概念、待办与来源。
 *
 * 解析失败/没有可抽取内容时返回空增量，调用方保持原导图。
 */

import type { MindMapNodeInput, MindMapDelta } from "./mindmap";
import type { MindMapSourceRef } from "./types";

export interface ExtractCandidate {
  id: string;
  title: string;
}

export interface TurnExtractInput {
  sessionId: string;
  sessionTitle?: string;
  userText: string;
  assistantText: string;
  userMessageId?: string;
  assistantMessageId?: string;
  turnId?: string;
  /** 当前会话已有产物（标题在回复里出现时记为来源） */
  artifacts?: ExtractCandidate[];
  /** 知识库条目（标题在对话里出现时记为来源） */
  kb?: ExtractCandidate[];
  /** 学习科目（同上） */
  study?: ExtractCandidate[];
}

/** 每轮最多新增/更新的普通节点数（避免一轮回复刷出几十个节点） */
const MAX_NODES_PER_TURN = 10;
/** 每轮最多抽取的外链来源数 */
const MAX_URL_SOURCES = 4;

const UNCERTAIN_RE =
  /可能|大概|也许|或许|推测|猜测|不确定|待确认|尚未验证|据说|有待|应该是|似乎|估计/;

/** 推测/待确认判定（明确写出来的不确定性才算） */
export function isSpeculative(text: string): boolean {
  return UNCERTAIN_RE.test(text || "");
}

/** 去掉工具指令、表情标签等只给程序看的标记，只保留用户可见文字 */
export function stripInvisibleMarkers(raw: string): string {
  return (raw || "")
    .replace(/\[KB-(?:SAVE|EDIT):[^\]]*\][\s\S]*?\[\/KB-(?:SAVE|EDIT)\]/gi, " ")
    .replace(
      /(?:\[|【)\s*(?:SEARCH|BROWSE|VIEW|EDIT|KB|OPEN_KB|KB-DELETE|知识库|表情|EMOTION|PARAM|参数|MOTION|动作|EXPRESSION|表情预设)\s*[:：]?[^\]】\n]*(?:\]|】)/gi,
      " ",
    )
    .replace(/\[\/?(?:SEARCH|BROWSE|VIEW|EDIT|KB|OPEN_KB|KB-DELETE)\]/gi, " ")
    .replace(/\r\n?/g, "\n");
}

function cleanTitle(raw: string, max = 48): string {
  const text = (raw || "")
    .replace(/^#{1,6}\s*/, "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s*)?/, "")
    .replace(/^\s*\d+[.)]\s+/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const soft = Math.max(cut.lastIndexOf("，"), cut.lastIndexOf(" "), cut.lastIndexOf("。"));
  return (soft > max * 0.5 ? cut.slice(0, soft) : cut).replace(/[，。、]$/, "") + "…";
}

function cleanSummary(raw: string, max = 160): string {
  const text = (raw || "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s*)?/, "")
    .replace(/^\s*\d+[.)]\s+/, "")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const soft = Math.max(cut.lastIndexOf("，"), cut.lastIndexOf("；"), cut.lastIndexOf("。"));
  return (soft > max * 0.5 ? cut.slice(0, soft) : cut) + "…";
}

/** 问句判定：用户输入以疑问收尾或带有明确求解意图 */
export function looksLikeQuestion(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  return /[?？]\s*$/.test(t) || /^(如何|怎么|怎样|为什么|是什么|什么是|能不能|可不可以|帮我|请帮|有没有)/.test(t);
}

/**
 * 列表项节点标题：取第一个短句（到标点或 24 字），完整内容放 summary。
 * 这样同一结论被改写时标题稳定，合并算法能原地更新而不是新建重复节点。
 */
export function deriveNodeTitle(text: string, max = 24): string {
  const raw = cleanTitle(text, 80);
  // 去掉「结论：/要点：/说明：」这类引导词，否则一堆节点都会叫「结论」
  const clean = raw.replace(
    /^(?:结论|小结|要点|重点|核心|说明|注意|建议|原因|做法|方案|结果)\s*[:：]\s*/,
    "",
  );
  const cut = clean.split(/[，。；：,;:、（(]/)[0] || clean;
  return cleanTitle(cut, max);
}

type LineKind =
  | "topic"
  | "concept"
  | "section"
  | "todo"
  | "question"
  | "conclusion"
  | "skip";

interface ParsedLine {
  kind: LineKind;
  level: number;
  text: string;
}

/** 通用小节标题（只作为父级分组，不单独成为节点，避免出现「结论/参考」这类空节点） */
const GENERIC_HEADING =
  /^(?:结论|小结|总结|要点|重点|待办|下一步|行动项|TODO|参考|参考文献|来源|答案|说明|补充)$/;

/** 单行分类：标题 → 主题/概念；列表/段落 → 待办/问题/结论 */
export function classifyLine(rawLine: string): ParsedLine {
  const line = rawLine.trim();
  if (!line) return { kind: "skip", level: 0, text: "" };
  if (line.startsWith("```")) return { kind: "skip", level: 0, text: "" };
  const heading = line.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
    const level = heading[1].length;
    const text = cleanTitle(heading[2], 40);
    if (!text) return { kind: "skip", level, text: "" };
    if (level === 1) return { kind: "skip", level, text };
    if (GENERIC_HEADING.test(text)) return { kind: "section", level, text };
    return { kind: level === 2 ? "topic" : "concept", level, text };
  }
  // 「参考：xxx」「来源：xxx」这类行只是出处说明，来源由链接抽取负责
  if (/^(?:参考|来源|参考文献|参考资料)\s*[:：]/.test(line)) {
    return { kind: "skip", level: 0, text: "" };
  }
  const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
  if (bullet || /^[-*+]\s*\[[ xX]\]/.test(line)) {
    const body = (bullet ? bullet[1] : line).replace(/^\[[ xX]\]\s*/, "");
    const text = cleanSummary(body);
    if (!text || text.length < 4) return { kind: "skip", level: 0, text: "" };
    if (/^\[[ xX]\]/.test(line) || /(?:^|[:：])(?:待办|下一步|接下来|TODO|行动项)/i.test(text)) {
      return { kind: "todo", level: 0, text };
    }
    if (/[?？]\s*$/.test(text)) return { kind: "question", level: 0, text };
    return { kind: "conclusion", level: 0, text };
  }
  return { kind: "conclusion", level: 0, text: cleanSummary(line) };
}

/** 链接来源：只收 http(s) 绝对地址 */
function extractLinks(assistantText: string): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  const re = /\[([^\]\n]{1,60})\]\((https?:\/\/[^\s)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(assistantText)) && out.length < MAX_URL_SOURCES) {
    const url = m[2];
    if (out.some((x) => x.url === url)) continue;
    out.push({ title: cleanTitle(m[1] || url, 40), url });
  }
  return out;
}

/** 候选资料是否在对话文本里被提到（标题去符号后做包含匹配） */
function mentioned(title: string, haystack: string): boolean {
  const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  const t = norm(title);
  if (t.length < 2) return false;
  return norm(haystack).includes(t);
}

/**
 * 抽取一轮对话的导图增量。
 * 返回的 parentKey 使用标题（applyDelta 会解析成节点 id），根主题通过 rootTitle 给出。
 */
export function extractTurnDelta(input: TurnExtractInput): MindMapDelta {
  const assistantRaw = stripInvisibleMarkers(input.assistantText || "");
  const userRaw = stripInvisibleMarkers(input.userText || "");
  const assistant = assistantRaw.replace(/\n{3,}/g, "\n\n").trim();
  const user = userRaw.trim();
  const nodes: MindMapNodeInput[] = [];
  const edges: NonNullable<MindMapDelta["edges"]> = [];

  const sessionTitle = cleanTitle(input.sessionTitle || "", 40);
  const firstH1 = assistant.match(/^#[ \t]+([^\r\n]+)$/m)?.[1];
  const rootTitle =
    cleanTitle(firstH1 || "", 40) ||
    sessionTitle ||
    cleanTitle(user, 32) ||
    "当前会话";

  const messageSource: MindMapSourceRef[] = input.assistantMessageId
    ? [
        {
          type: "message",
          id: input.assistantMessageId,
          title: "本轮回复",
        },
      ]
    : [];
  const turnId = input.turnId || input.assistantMessageId;

  // 1) 用户问题：写成「问题」节点，便于回看这一轮在问什么
  if (user && looksLikeQuestion(user)) {
    nodes.push({
      title: cleanTitle(user, 40),
      kind: "question",
      parentKey: rootTitle,
      summary: cleanSummary(user, 120),
      status: "confirmed",
      sources: input.userMessageId
        ? [
            {
              type: "message",
              id: input.userMessageId,
              title: "本轮提问",
            },
          ]
        : [],
      messageIds: input.userMessageId ? [input.userMessageId] : [],
      turnId,
    });
  }

  // 2) 正文结构：标题 → 主题/概念，列表 → 结论/待办
  let currentSection = "";
  let emitted = 0;
  const lines = assistant.split("\n");
  for (const raw of lines) {
    if (emitted >= MAX_NODES_PER_TURN) break;
    const parsed = classifyLine(raw);
    if (parsed.kind === "skip") continue;
    if (parsed.kind === "section") {
      // 通用小节标题不建节点，也不改变父级（条目继续挂在上一个主题下）
      continue;
    }
    if (parsed.kind === "topic" || parsed.kind === "concept") {
      const parentKey =
        parsed.kind === "topic" ? rootTitle : currentSection || rootTitle;
      currentSection = parsed.text;
      nodes.push({
        title: parsed.text,
        kind: parsed.kind,
        parentKey,
        status: "confirmed",
        sources: messageSource,
        messageIds: input.assistantMessageId ? [input.assistantMessageId] : [],
        turnId,
      });
      emitted += 1;
      continue;
    }
    const summary = cleanSummary(parsed.text);
    if (!summary) continue;
    const status = isSpeculative(summary) ? "speculative" : "confirmed";
    nodes.push({
      title: deriveNodeTitle(summary),
      kind: parsed.kind === "conclusion" ? "conclusion" : parsed.kind,
      parentKey: currentSection || rootTitle,
      summary,
      status,
      sources: messageSource,
      messageIds: input.assistantMessageId ? [input.assistantMessageId] : [],
      turnId,
    });
    emitted += 1;
  }

  // 3) 纯段落回复没有结构：补 1-3 条结论，导图不至于空着
  if (!nodes.some((n) => n.kind !== "question")) {
    const sentences = assistant
      .split(/(?<=[。！？!?])\s*|\n+/)
      .map((s) => cleanSummary(s))
      .filter((s) => s.length >= 10);
    for (const sentence of sentences.slice(0, 3)) {
      nodes.push({
        title: deriveNodeTitle(sentence),
        kind: "conclusion",
        parentKey: rootTitle,
        summary: sentence,
        status: isSpeculative(sentence) ? "speculative" : "confirmed",
        sources: messageSource,
        messageIds: input.assistantMessageId ? [input.assistantMessageId] : [],
        turnId,
      });
    }
  }

  // 4) 来源：外链 → 来源节点（并在侧边建立 supports 关系）
  for (const link of extractLinks(assistant)) {
    nodes.push({
      title: link.title || link.url,
      kind: "source",
      parentKey: rootTitle,
      summary: link.url,
      status: "confirmed",
      sources: [{ type: "url", id: link.url, title: link.title || link.url, url: link.url }],
      messageIds: input.assistantMessageId ? [input.assistantMessageId] : [],
      turnId,
    });
    edges.push({ from: link.title || link.url, to: rootTitle, label: "supports" });
  }

  // 5) 来源：会话产物 / 知识库条目 / 学习科目（标题在对话里出现才引用）
  const mentionText = `${user}\n${assistant}`;
  const attach = (
    refs: ExtractCandidate[] | undefined,
    type: "artifact" | "kb" | "study",
  ) => {
    for (const ref of refs || []) {
      if (!ref?.title || !mentioned(ref.title, mentionText)) continue;
      nodes.push({
        title: cleanTitle(ref.title, 44),
        kind: "source",
        parentKey: rootTitle,
        summary: type === "artifact" ? "会话产物" : type === "kb" ? "知识库资料" : "学习内容",
        status: "confirmed",
        sources: [
          {
            type,
            id: ref.id,
            title: ref.title,
            sessionId: input.sessionId,
          },
        ],
        messageIds: input.assistantMessageId ? [input.assistantMessageId] : [],
        turnId,
      });
      edges.push({ from: ref.title, to: rootTitle, label: "supports" });
    }
  };
  attach(input.artifacts, "artifact");
  attach(input.kb, "kb");
  attach(input.study, "study");

  return { rootTitle, nodes, edges, turnId };
}
