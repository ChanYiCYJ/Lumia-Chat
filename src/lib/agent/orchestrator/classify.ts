/**
 * 输入侧信号提取 + 深度打分（P1 Shadow）
 * ------------------------------------------------------------------
 * 纯函数、无 I/O：只把「用户输入 + 已有判定器结果」变成一个深度建议与置信度。
 * 打分规则对应 docs/agent-modes-redesign.md §5.2；负信号封顶对应 §4.4。
 */
import {
  DEPTHS,
  type ClassifyResult,
  type Depth,
  type InputSignals,
  type OutputForm,
} from "./types";

const QUESTION_RE =
  /[?？]|什么|怎么|如何|为什么|哪|谁|能不能|是否|多少|几时|几天|有没有/;
const STUDY_RE = /复习|背诵|出题|背单词|学习计划|课件|练习|anki/i;
const ARTICLE_RE = /写一篇|写一份|生成文章|完整文章|攻略|评测|盘点|调研报告|写个报告|写份报告/;
const CONCISE_RE = /简短|一句话|别搜索|不要搜索|不用搜|直接回答|直接答/;
const CODE_FENCE_RE = /```/;
/** 超过该长度的输入视为「长粘贴」，抑制加深（避免把资料当任务） */
const LONG_PASTE_CHARS = 800;

/** AIChat 侧可直接提供的原始输入（其余信号由本模块派生） */
export interface RawInput {
  text: string;
  /** 复用 isInfoQuery（AIChat.tsx:3427-3435） */
  infoQuery?: boolean;
  hasUrl?: boolean;
  siteDoc?: boolean;
  kbSave?: boolean;
  attachments?: number;
  notion?: boolean;
  fusion?: boolean;
  followUp?: boolean;
  /** 外部已有的学习/文章意图判定（缺省时按文本正则判定） */
  study?: boolean;
  article?: boolean;
  /** P1 仅采样现状（当前档位是否允许联网），P2 起改由工具开关决定 */
  webAllowed?: boolean;
}

const RANK: Record<Depth, number> = { D0: 0, D1: 1, D2: 2, D3: 3 };

/** 从原始输入派生完整信号集（纯字符串处理，无副作用） */
export function extractInputSignals(raw: RawInput): InputSignals {
  const text = raw.text || "";
  const len = text.trim().length;
  return {
    len,
    isQuestion: QUESTION_RE.test(text),
    infoQuery: !!raw.infoQuery,
    hasUrl: !!raw.hasUrl,
    siteDoc: !!raw.siteDoc,
    kbSave: !!raw.kbSave,
    attachments: Math.max(0, raw.attachments || 0),
    notion: !!raw.notion,
    fusion: !!raw.fusion,
    study: raw.study ?? STUDY_RE.test(text),
    article: raw.article ?? ARTICLE_RE.test(text),
    followUp: !!raw.followUp,
    codeOrPaste: CODE_FENCE_RE.test(text) || len > LONG_PASTE_CHARS,
    concise: CONCISE_RE.test(text),
    webAllowed: raw.webAllowed !== false,
  };
}

/** 输出形态建议（P1 只记录；文档 §4.3 / §8） */
export function decideOutputForm(signals: InputSignals): {
  form: OutputForm;
  reason: string;
} {
  if (signals.study) return { form: "cards", reason: "studyIntent" };
  if (signals.article && !signals.concise) {
    return { form: "document", reason: "articleIntent" };
  }
  if (signals.len < 15 && !signals.isQuestion && !signals.infoQuery) {
    return { form: "chat", reason: "shortGreeting" };
  }
  return { form: "answer", reason: "default" };
}

/** 深度打分：并列时取更浅的一档（保守），负信号封顶 */
export function scoreDepth(signals: InputSignals): {
  depth: Depth;
  scores: Record<Depth, number>;
  signals: string[];
  confidence: number;
} {
  const scores: Record<Depth, number> = { D0: 0, D1: 0, D2: 0, D3: 0 };
  const hits: string[] = [];

  if (signals.len < 15 && !signals.isQuestion) {
    scores.D0 += 3;
    hits.push("short");
  }
  if (signals.infoQuery) {
    scores.D1 += 2;
    scores.D2 += 1;
    hits.push("infoQuery");
  }
  if (signals.hasUrl) {
    scores.D1 += 3;
    hits.push("url");
  }
  if (signals.siteDoc) {
    scores.D1 += 2;
    hits.push("siteDoc");
  }
  if (signals.kbSave || signals.attachments > 0) {
    scores.D1 += 2;
    scores.D2 += 1;
    hits.push("kb");
  }
  if (signals.notion || signals.fusion) {
    scores.D2 += 3;
    hits.push("multiSource");
  }
  if (signals.study) {
    scores.D1 += 2;
    scores.D3 += 1;
    hits.push("study");
  }
  if (signals.article) {
    scores.D3 += 4;
    hits.push("article");
  }
  if (signals.followUp) {
    scores.D1 += 1;
    scores.D2 += 1;
    hits.push("followUp");
  }

  // 负信号：封顶（取最严格的一档）
  const caps: Depth[] = [];
  if (signals.concise) {
    caps.push("D1");
    hits.push("-concise");
  }
  if (signals.codeOrPaste && !signals.article && !signals.study) {
    caps.push("D1");
    hits.push("-codePaste");
  }
  if (!signals.webAllowed) {
    caps.push("D1");
    hits.push("-webOff");
  }
  if (signals.len < 8 && !signals.isQuestion) {
    caps.push("D0");
    hits.push("-tooShort");
  }
  const cap = caps.length
    ? caps.reduce((a, b) => (RANK[a] <= RANK[b] ? a : b))
    : null;

  let best: Depth = "D0";
  for (const depth of DEPTHS) {
    if (scores[depth] > scores[best]) best = depth;
  }
  const depth = cap && RANK[cap] < RANK[best] ? cap : best;
  const capped = depth !== best;

  const total = DEPTHS.reduce((sum, d) => sum + scores[d], 0);
  const sorted = DEPTHS.map((d) => scores[d]).sort((a, b) => b - a);
  const margin = total > 0 ? (sorted[0] - sorted[1]) / total : 0;
  let confidence = 0.5 + 0.5 * margin;
  if (caps.length) confidence -= 0.1 * caps.length;
  if (capped) confidence -= 0.1;
  confidence = Math.max(0.2, Math.min(0.95, Math.round(confidence * 100) / 100));

  return { depth, scores, signals: hits, confidence };
}

/** 一次完整分类（P1 Shadow 入口） */
export function classifyInput(raw: RawInput): ClassifyResult {
  const signals = extractInputSignals(raw);
  const scored = scoreDepth(signals);
  const output = decideOutputForm(signals);
  return {
    depth: scored.depth,
    scores: scored.scores,
    signals: scored.signals,
    confidence: scored.confidence,
    outputForm: output.form,
    outputReason: output.reason,
  };
}
