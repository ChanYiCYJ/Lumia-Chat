/**
 * 生成式 UI 动作执行器
 * ------------------------------------------------------------------
 * 组件里的按钮 / 表单提交最终都以 ActionEvent 的形式回到这里。
 * 所有写操作都调用 LumiaChat 原有业务函数（srs.ts / study.ts），
 * 不新建存储、不复制复习算法；只把结果翻译成一句用户可读反馈。
 */
import {
  addCards,
  dueCards,
  frontKey,
  gradeCard,
  loadCards,
  reviewLogs,
  srsStats,
  type Grade,
} from "../srs";
import {
  addNodes,
  resolveNode,
  resolveSubject,
  type StudySubject,
} from "../study";
import { safeExternalUrl } from "./protocol";
import type { GenUIActionEvent, GenUIActionResult } from "./types";

export interface GenUIActionContext {
  conversationId: number;
  sessionId: string;
  /** 打开学习库并定位到科目 / 知识点 */
  openStudy?: (subjectId?: string, nodeId?: string) => void;
}

const CARD_LIMIT = 20;

function fail(message: string): GenUIActionResult {
  return { ok: false, kind: "error", message };
}

function asString(value: unknown, max = 300): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeCards(raw: unknown): { front: string; back: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const record = (item || {}) as Record<string, unknown>;
      return {
        front: asString(record.front ?? record.q ?? record.question, 300),
        back: asString(record.back ?? record.a ?? record.answer, 300),
      };
    })
    .filter((card) => card.front.length >= 2 && card.back.length >= 1)
    .slice(0, CARD_LIMIT);
}

/** 找到科目；不指定时回落到唯一科目，避免模型必须记住 id */
function pickSubject(key: string): StudySubject | undefined {
  if (key) return resolveSubject(key);
  return undefined;
}

function ensureNode(
  subject: StudySubject,
  title: string,
): { id: string; title: string } {
  const found = resolveNode(subject, title);
  if (found) return found;
  const name = title.trim() || "对话生成卡片";
  addNodes(subject.id, [{ title: name, type: "concept" }]);
  // addNodes 写库后原对象不会同步：重新读一次再解析
  const fresh = resolveSubject(subject.id) || subject;
  const created = resolveNode(fresh, name);
  return created || { id: "", title: name };
}

/** 保存卡片的真实落库实现（供动作与测试共用） */
export function saveCardsToSubject(
  subjectKey: string,
  nodeTitle: string,
  rawCards: unknown,
  ctx: GenUIActionContext,
): {
  ok: boolean;
  added: number;
  skipped: number;
  message: string;
  subjectId?: string;
  nodeId?: string;
} {
  const subject = pickSubject(subjectKey);
  if (!subject) {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      message: subjectKey
        ? `没有找到科目「${subjectKey}」，请先在「学习」里创建科目。`
        : "请先创建学习科目，再保存卡片。",
    };
  }
  const cards = normalizeCards(rawCards);
  if (!cards.length) {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      message: "没有可保存的卡片（front/back 都要有内容）。",
    };
  }
  const node = ensureNode(subject, nodeTitle);
  if (!node.id) {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      message: "创建知识点失败，请重试。",
    };
  }
  const existing = new Set(
    loadCards()
      .filter((card) => card.subjectId === subject.id)
      .map((card) => frontKey(card.front)),
  );
  const fresh = cards.filter((card) => !existing.has(frontKey(card.front)));
  const added = addCards(subject.id, node.id, fresh, Date.now(), {
    type: "chat",
    sessionId: ctx.sessionId,
  });
  const skipped = cards.length - added;
  return {
    ok: added > 0,
    added,
    skipped,
    subjectId: subject.id,
    nodeId: node.id,
    message: added
      ? `已保存 ${added} 张卡片到「${subject.name} · ${node.title}」${skipped ? `，跳过 ${skipped} 张重复` : ""}。`
      : "这些题目已经在复习队列里了，没有重复写入。",
  };
}

/** 真实评分（写入原有复习记录），支持不传 cardId 时取第一张到期卡 */
export function reviewCardNow(
  rawCardId: unknown,
  rawGrade: unknown,
): { ok: boolean; message: string; front?: string } {
  const grade = String(rawGrade || "") as Grade;
  if (!["again", "hard", "good", "easy"].includes(grade)) {
    return { ok: false, message: "评分只能是 again / hard / good / easy。" };
  }
  const cardId = asString(rawCardId, 64);
  const card = cardId
    ? loadCards().find((item) => item.id === cardId)
    : dueCards()[0];
  if (!card) return { ok: false, message: "没有找到可评分的卡片。" };
  const next = gradeCard(card.id, grade);
  if (!next) return { ok: false, message: "评分失败：卡片可能已被删除。" };
  const days =
    next.interval <= 0 ? "10 分钟" : `${Math.round(next.interval * 10) / 10} 天`;
  return {
    ok: true,
    front: card.front,
    message: `已记录「${card.front}」的评分，下次复习：${days}后。`,
  };
}

function relayFormMessage(event: GenUIActionEvent): string {
  const base = (event.humanFriendlyMessage || "").trim();
  const form = event.formState && Object.keys(event.formState).length
    ? "\n\n【表单提交内容】\n" + JSON.stringify(event.formState).slice(0, 800)
    : "";
  return (base || "我提交了上面的表单") + form;
}

/** 执行一次生成式 UI 动作（永不抛错） */
export async function runGenUIAction(
  event: GenUIActionEvent,
  ctx: GenUIActionContext,
): Promise<GenUIActionResult> {
  try {
    const type = String(event.type || "");
    const typeLower = type.toLowerCase();
    const params = (event.params || {}) as Record<string, unknown>;

    // 模型可能使用内建动作名或近似写法：统一按「继续对话」处理，保证按钮永远有反馈
    if (
      typeLower === "continue_conversation" ||
      typeLower === "continue" ||
      typeLower === "toassistant" ||
      typeLower === "to_assistant" ||
      typeLower === "submit" ||
      typeLower === "send" ||
      typeLower === "reply"
    ) {
      return {
        ok: true,
        kind: "message",
        message: "",
        relay: relayFormMessage(event),
      };
    }

    if (typeLower === "open_url" || typeLower === "openurl") {
      const url = safeExternalUrl(params.url ?? params.href);
      if (!url) return fail("链接不合法或不是 http(s) 地址。");
      try {
        window.open(url, "_blank", "noopener,noreferrer");
      } catch {}
      return { ok: true, kind: "nav", message: "已在新标签页打开链接。" };
    }

    if (type === "SaveAnkiCards") {
      const result = saveCardsToSubject(
        asString(params.subject, 80),
        asString(params.node, 80),
        params.cards,
        ctx,
      );
      return {
        ok: result.ok,
        kind: result.ok ? "saved" : "error",
        message: result.message,
        card:
          result.ok && result.subjectId && result.nodeId
            ? {
                kind: "review",
                subjectId: result.subjectId,
                nodeId: result.nodeId,
              }
            : undefined,
      };
    }

    if (type === "ReviewAnkiCard") {
      const result = reviewCardNow(params.cardId, params.grade);
      return {
        ok: result.ok,
        kind: result.ok ? "graded" : "error",
        message: result.message,
      };
    }

    if (type === "OpenLearningMaterial") {
      ctx.openStudy?.(
        asString(params.subject, 80) || undefined,
        asString(params.node, 80) || undefined,
      );
      return { ok: true, kind: "nav", message: "已打开学习资料。" };
    }

    // 兜底：未登记的动作名只要带了按钮文案或表单内容，就当作用户消息回传，
    // 避免「点了没反应」；否则给出明确提示。
    if (event.humanFriendlyMessage || event.formState) {
      return {
        ok: true,
        kind: "message",
        message: "",
        relay: relayFormMessage(event),
      };
    }
    return {
      ok: false,
      kind: "ignored",
      message: type ? `按钮动作未定义（${type}），请重试或换个按钮。` : "按钮缺少动作定义。",
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "动作执行失败");
  }
}

/** 生成式 UI 里展示的 Anki 统计（真实数据，无模拟） */
export function genuiAnkiStats(subjectId?: string): string {
  const stats = srsStats(subjectId);
  const logs = reviewLogs().filter((log) => log.at >= Date.now() - 7 * 86400000);
  return `共 ${stats.total} 张：${stats.due} 到期 / ${stats.fresh} 新卡 / ${stats.mature} 长期卡；近 7 天复习 ${logs.length} 次。`;
}
