/**
 * 间隔重复（Anki 式 SRS）
 * ------------------------------------------------------------------
 * 对话里的练习卡/复习卡把 AI 出的题变成记忆卡片，按 Again/Hard/Good/Easy 调度。
 * 纯本地存储 + 纯函数调度，便于单测。
 *
 * 调度器：FSRS-5 的简化实现（默认权重 W，目标保留率 0.9）。
 * 明确边界：无 fuzz、无多步 learning steps、Again 固定 10 分钟、不做同日多次复习的短期调度。
 * 换算法只需实现 `Scheduler` 并调用 `setScheduler`，调用方（gradeCard/intervalLabel）不改。
 */
import { markKnowledgeDataChanged } from "./knowledge/invalidate";
import { notifyStorageError } from "./storageGuard";

export type Grade = "again" | "hard" | "good" | "easy";
export type CardState = "new" | "learning" | "review" | "relearning";

/** 卡片来源：对话 / 知识库 / 学习节点 / 手动，便于回溯与后续去重 */
export interface CardSource {
  type: "chat" | "kb" | "study" | "manual";
  id?: string;
  sessionId?: string;
}

export interface StudyCard {
  id: string;
  subjectId: string;
  nodeId: string;
  front: string;
  back: string;
  /** 下次到期时间戳 */
  due: number;
  /** 当前间隔（天，0 = 10 分钟级重来） */
  interval: number;
  /** 易度系数 1.3 - 2.8（旧字段，保留兼容；调度以 difficulty 为准） */
  ease: number;
  reps: number;
  lapses: number;
  createdAt: number;
  updatedAt: number;
  /** 牌组：缺省等同 subjectId，便于以后拆出“对话卡组/考试卡组” */
  deckId?: string;
  source?: CardSource;
  /** FSRS 记忆稳定性（天） */
  stability?: number;
  /** FSRS 难度 1-10 */
  difficulty?: number;
  state?: CardState;
  /** 上次复习时间（计算遗忘曲线用） */
  lastReview?: number;
}

export interface ReviewLogEntry {
  id: string;
  cardId: string;
  at: number;
  grade: Grade;
  prevDue: number;
  nextDue: number;
  prevInterval: number;
  nextInterval: number;
  prevEase: number;
  nextEase: number;
  prevStability?: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: CardState;
}

export const CARDS_KEY = "kimo_study_cards_v1";
/** 复习日志：只追加，不参与调度；用于回溯与遗忘分析 */
export const REVIEWS_KEY = "kimo_srs_reviews_v1";
/** 写入修订号：多标签页并发写时用来发现“别人改过” */
export const CARDS_REV_KEY = "kimo_study_cards_rev";
const DAY = 86_400_000;
const MIN = 60_000;

/** FSRS-5 默认权重（19 个） */
const W: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655,
  0.6621,
];
const DECAY = -0.5;
const FACTOR = 19 / 81;
const TARGET_RETENTION = 0.9;
const RATING: Record<Grade, 1 | 2 | 3 | 4> = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
};
const EASE_DELTA: Record<Grade, number> = {
  again: -0.2,
  hard: -0.15,
  good: 0,
  easy: 0.15,
};

const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));
const round = (v: number, digits = 2): number => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};

function uid(): string {
  return (
    "c" +
    Date.now().toString(36).slice(-4) +
    Math.random().toString(36).slice(2, 5)
  );
}

/** 读旧卡时补默认值（不写回；首次评分/修改时才落新字段） */
export function normalizeCard(card: StudyCard): StudyCard {
  const interval = Number.isFinite(card.interval) ? card.interval : 0;
  const reps = Number.isFinite(card.reps) ? card.reps : 0;
  const ease = Number.isFinite(card.ease) && card.ease > 0 ? card.ease : 2.3;
  return {
    ...card,
    deckId: card.deckId || card.subjectId,
    interval,
    reps,
    lapses: Number.isFinite(card.lapses) ? card.lapses : 0,
    ease,
    stability: card.stability ?? (interval > 0 ? interval : 0),
    difficulty:
      card.difficulty ?? clamp(7.2 - (ease - 2.3) * 6, 1, 10),
    state: card.state ?? (reps === 0 ? "new" : "review"),
  };
}

export function loadCards(): StudyCard[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CARDS_KEY) || "[]");
    return Array.isArray(raw)
      ? (raw as StudyCard[]).map(normalizeCard)
      : [];
  } catch {
    return [];
  }
}

export function cardsRev(): number {
  const v = Number(localStorage.getItem(CARDS_REV_KEY) || 0);
  return Number.isFinite(v) ? v : 0;
}

function bumpCardsRev(): void {
  try {
    localStorage.setItem(CARDS_REV_KEY, String(cardsRev() + 1));
  } catch {
    notifyStorageError(CARDS_REV_KEY);
  }
}

export function saveCards(cards: StudyCard[]): void {
  try {
    localStorage.setItem(CARDS_KEY, JSON.stringify(cards));
    bumpCardsRev();
    markKnowledgeDataChanged();
  } catch {
    notifyStorageError(CARDS_KEY);
  }
}

/**
 * 读-改-写：写前发现别的标签页改过（修订号变化）就重读重算，最多 3 次。
 * localStorage 没有事务，这一步只把覆盖窗口缩小到“检查与写入之间”，
 * 但足够避免两个标签页同时评分时静默丢更新；冲突 3 次则放弃，由调用方提示重试。
 */
export function mutateCards(
  mutator: (cards: StudyCard[]) => StudyCard[] | null,
): StudyCard[] | null {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const rev = cardsRev();
    const cards = loadCards();
    const out = mutator(cards);
    if (!out) return null;
    if (cardsRev() !== rev) continue;
    saveCards(out);
    return out;
  }
  return null;
}

/** 从 AI 输出里解析「问：/答：」卡片（容忍编号、粗体与多余空行） */
export function parseCards(
  text: string,
  max = 6,
): { front: string; back: string }[] {
  const src = (text || "").replace(/```[\s\S]*?```/g, " ").replace(/\r/g, "");
  const out: { front: string; back: string }[] = [];
  const seen = new Set<string>();
  const re =
    /(?:^|\n)\s*(?:\d+[.、)]\s*)?(?:问|题目|Q)\s*[：:]\s*([\s\S]{2,300}?)\s*\n+\s*(?:答|答案|A)\s*[：:]\s*([\s\S]{1,300}?)(?=\n\s*(?:\d+[.、)]\s*)?(?:问|题目|Q)\s*[：:]|\n*$)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) && out.length < max) {
    const front = m[1]
      .replace(/[*_`>#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const back = m[2]
      .replace(/[*_`>#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (front.length < 2 || back.length < 1) continue;
    const key = front.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ front: front.slice(0, 300), back: back.slice(0, 300) });
  }
  return out;
}

/**
 * 题干归一化：忽略大小写、空白与常见标点。
 * 去重与「草稿是否已保存」判断共用，避免两处各写一套规则。
 */
export function frontKey(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[，。、；：？！,.;:?!"'“”‘’()（）[\]【】<>《》—\-_/\\|]/g, "");
}

/** 给节点追加卡片；同科目内题干自动去重（跨知识点也算重复） */
export function addCards(
  subjectId: string,
  nodeId: string,
  pairs: { front: string; back: string }[],
  now = Date.now(),
  source?: CardSource,
): number {
  let added = 0;
  const out = mutateCards((cards) => {
    added = 0;
    const seen = new Set(
      cards.filter((c) => c.subjectId === subjectId).map((c) => frontKey(c.front)),
    );
    for (const p of pairs) {
      const front = (p.front || "").trim();
      const back = (p.back || "").trim();
      const key = frontKey(front);
      if (front.length < 2 || !back || seen.has(key)) continue;
      seen.add(key);
      cards.push({
        id: uid(),
        subjectId,
        nodeId,
        deckId: subjectId,
        front: front.slice(0, 300),
        back: back.slice(0, 300),
        due: now,
        interval: 0,
        ease: 2.3,
        reps: 0,
        lapses: 0,
        createdAt: now,
        updatedAt: now,
        stability: 0,
        difficulty: initialDifficulty(3),
        state: "new",
        source,
      });
      added += 1;
    }
    return added ? cards : null;
  });
  return out ? added : 0;
}

export function cardsForNode(nodeId: string): StudyCard[] {
  return loadCards().filter((c) => c.nodeId === nodeId);
}

export function cardsForSubject(subjectId: string): StudyCard[] {
  return loadCards().filter((c) => c.subjectId === subjectId);
}

/**
 * 修改单张卡片的题面/答案。
 * 保留复习进度（due/interval/stability 不动），只更新文案；
 * 题干与同科目其他卡片重复时返回 null，由调用方提示。
 */
export function updateCard(
  id: string,
  patch: { front?: string; back?: string },
): StudyCard | null {
  const result = mutateCards((cards) => {
    const i = cards.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const cur = cards[i];
    const front = (patch.front ?? cur.front).trim();
    const back = (patch.back ?? cur.back).trim();
    if (front.length < 2 || !back) return null;
    const key = frontKey(front);
    const dup = cards.some(
      (c) =>
        c.id !== id &&
        c.subjectId === cur.subjectId &&
        frontKey(c.front) === key,
    );
    if (dup) return null;
    cards[i] = {
      ...cur,
      front: front.slice(0, 300),
      back: back.slice(0, 300),
      updatedAt: Date.now(),
    };
    return cards;
  });
  return result?.find((c) => c.id === id) || null;
}

export function removeCard(id: string): boolean {
  const out = mutateCards((cards) => {
    const next = cards.filter((c) => c.id !== id);
    return next.length === cards.length ? null : next;
  });
  return out !== null;
}

export interface CardsExport {
  app: "lumia-chat";
  version: 1;
  exportedAt: number;
  cards: { front: string; back: string; subjectId: string; nodeId: string }[];
}

/** 导出为 JSON（默认整个题库，传 subjectId 只导该科目） */
export function exportCards(subjectId?: string): CardsExport {
  return {
    app: "lumia-chat",
    version: 1,
    exportedAt: Date.now(),
    cards: (subjectId ? cardsForSubject(subjectId) : loadCards()).map((c) => ({
      front: c.front,
      back: c.back,
      subjectId: c.subjectId,
      nodeId: c.nodeId,
    })),
  };
}

/**
 * 解析导入文本：兼容本应用的导出文件与常见的 [{front, back}] / [{question, answer}] 数组。
 * 只取题面与答案——卡片 id 与调度状态不跨库迁移，导入后按新卡排队。
 */
export function parseCardsImport(
  text: string,
): { front: string; back: string }[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { cards?: unknown } | null)?.cards)
      ? (raw as { cards: unknown[] }).cards
      : null;
  if (!list) return null;
  const out: { front: string; back: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const front = typeof r.front === "string" ? r.front.trim() : typeof r.question === "string" ? r.question.trim() : "";
    const back = typeof r.back === "string" ? r.back.trim() : typeof r.answer === "string" ? r.answer.trim() : "";
    if (front.length < 2 || !back) continue;
    out.push({ front: front.slice(0, 300), back: back.slice(0, 300) });
  }
  return out;
}

/** 到期卡片（默认全库；传 subjectId 只看该科目） */
export function dueCards(subjectId?: string, now = Date.now()): StudyCard[] {
  return loadCards()
    .filter((c) => (!subjectId || c.subjectId === subjectId) && c.due <= now)
    .sort((a, b) => a.due - b.due);
}

export function removeCardsForNode(nodeId: string): void {
  mutateCards((cards) => {
    const next = cards.filter((c) => c.nodeId !== nodeId);
    return next.length === cards.length ? null : next;
  });
}

export function removeCardsForSubject(subjectId: string): void {
  mutateCards((cards) => {
    const next = cards.filter((c) => c.subjectId !== subjectId);
    return next.length === cards.length ? null : next;
  });
}

/** 可替换调度器接口：换算法时只改 setScheduler，不动调用方 */
export type Scheduler = (
  card: ScheduleInput,
  grade: Grade,
  now?: number,
) => ScheduleResult;

export interface ScheduleInput {
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  stability?: number;
  difficulty?: number;
  state?: CardState;
  lastReview?: number;
  due?: number;
}

export interface ScheduleResult {
  due: number;
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  updatedAt: number;
  stability: number;
  difficulty: number;
  state: CardState;
  lastReview: number;
}

function initialStability(rating: number): number {
  return W[rating - 1];
}

function initialDifficulty(rating: number): number {
  return clamp(W[4] - (rating - 3) * W[5], 1, 10);
}

/** FSRS 遗忘曲线：距上次复习 t 天后的可提取概率 */
function retrievability(elapsedDays: number, stability: number): number {
  const t = Math.max(0, elapsedDays);
  const s = Math.max(0.1, stability);
  return Math.pow(1 + (FACTOR * t) / s, DECAY);
}

/** 目标保留率下应给出的间隔（天） */
function intervalForStability(stability: number): number {
  const s = Math.max(0.1, stability);
  return Math.max(
    1,
    Math.round(
      (s / FACTOR) *
        (Math.pow(TARGET_RETENTION, 1 / DECAY) - 1),
    ),
  );
}

function meanRevert(difficulty: number): number {
  return clamp(
    W[7] * initialDifficulty(4) + (1 - W[7]) * difficulty,
    1,
    10,
  );
}

/** FSRS-5 简化版；纯函数，不读存储 */
export const fsrsLite: Scheduler = (card, grade, now = Date.now()) => {
  const rating = RATING[grade];
  // 旧卡可能没有 stability：只要有过复习（reps/interval > 0）就按老卡处理，
  // 用 interval 近似初始 stability，避免把历史进度重置成新卡。
  const hasHistory = (card.reps || 0) > 0 || (card.interval || 0) > 0;
  const isNew = !hasHistory;
  const elapsedDays = card.lastReview
    ? Math.max(0, (now - card.lastReview) / DAY)
    : isNew
      ? 0
      : Math.max(0, card.interval || 0);

  let stability = isNew
    ? initialStability(rating)
    : Math.max(0.1, card.stability ?? card.interval ?? 0.1);
  let difficulty =
    card.difficulty ?? clamp(7.2 - ((card.ease || 2.3) - 2.3) * 6, 1, 10);
  let lapses = card.lapses;
  let interval = 0;
  let state: CardState = "review";

  if (grade === "again") {
    if (!isNew) {
      const r = retrievability(elapsedDays, stability);
      stability = Math.max(
        0.1,
        W[11] *
          Math.pow(difficulty, -W[12]) *
          (Math.pow(stability + 1, W[13]) - 1) *
          Math.exp(W[14] * (1 - r)),
      );
      lapses += 1;
    }
    difficulty = meanRevert(clamp(difficulty + W[6] * 2, 1, 10));
    interval = 0;
    state = "relearning";
  } else {
    if (!isNew) {
      const r = retrievability(elapsedDays, stability);
      const hardPenalty = rating === 2 ? W[15] : 1;
      const easyBonus = rating === 4 ? W[16] : 1;
      stability = Math.max(
        0.1,
        stability *
          (1 +
            Math.exp(W[8]) *
              (11 - difficulty) *
              Math.pow(stability, -W[9]) *
              (Math.exp(W[10] * (1 - r)) - 1) *
              hardPenalty *
              easyBonus),
      );
      difficulty = meanRevert(
        clamp(difficulty - W[6] * (rating - 3), 1, 10),
      );
    } else {
      difficulty = initialDifficulty(rating);
    }
    interval = intervalForStability(stability);
    state = "review";
  }

  return {
    due: grade === "again" ? now + 10 * MIN : now + interval * DAY,
    interval,
    ease: round(clamp((card.ease || 2.3) + EASE_DELTA[grade], 1.3, 2.8)),
    reps: (card.reps || 0) + 1,
    lapses,
    updatedAt: now,
    stability: round(stability, 3),
    difficulty: round(difficulty, 2),
    state,
    lastReview: now,
  };
};

let scheduler: Scheduler = fsrsLite;

/** 替换调度器（传 null 恢复默认）；主要给测试与未来迁移用 */
export function setScheduler(next: Scheduler | null): void {
  scheduler = next ?? fsrsLite;
}

/** 纯调度：给定卡片与评分，返回更新后的卡片字段 */
export function schedule(
  card: ScheduleInput,
  grade: Grade,
  now = Date.now(),
): ScheduleResult {
  return scheduler(card, grade, now);
}

export function reviewLogs(cardId?: string): ReviewLogEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(REVIEWS_KEY) || "[]");
    const list = Array.isArray(raw) ? (raw as ReviewLogEntry[]) : [];
    return cardId ? list.filter((l) => l.cardId === cardId) : list;
  } catch {
    return [];
  }
}

function appendReviewLog(entry: Omit<ReviewLogEntry, "id">): void {
  const logs = reviewLogs();
  logs.push({ ...entry, id: uid() });
  try {
    localStorage.setItem(REVIEWS_KEY, JSON.stringify(logs));
  } catch {
    notifyStorageError(REVIEWS_KEY);
  }
}

/** 评分并落库：更新调度 + 追加一条复习日志；卡不存在或并发冲突时返回 undefined */
export function gradeCard(
  cardId: string,
  grade: Grade,
  now = Date.now(),
): StudyCard | undefined {
  let graded: StudyCard | undefined;
  let log: Omit<ReviewLogEntry, "id"> | undefined;
  const out = mutateCards((cards) => {
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx < 0) {
      graded = undefined;
      log = undefined;
      return null;
    }
    const prev = cards[idx];
    const next: StudyCard = { ...prev, ...schedule(prev, grade, now) };
    cards[idx] = next;
    graded = next;
    log = {
      cardId,
      at: now,
      grade,
      prevDue: prev.due,
      nextDue: next.due,
      prevInterval: prev.interval,
      nextInterval: next.interval,
      prevEase: prev.ease,
      nextEase: next.ease,
      prevStability: prev.stability,
      stability: next.stability ?? 0,
      difficulty: next.difficulty ?? 0,
      reps: next.reps,
      lapses: next.lapses,
      state: next.state ?? "review",
    };
    return cards;
  });
  if (!out || !graded || !log) return undefined;
  appendReviewLog(log);
  return graded;
}

export interface SrsStats {
  total: number;
  due: number;
  fresh: number;
  mature: number;
}

export function srsStats(subjectId?: string, now = Date.now()): SrsStats {
  const list = loadCards().filter(
    (c) => !subjectId || c.subjectId === subjectId,
  );
  return {
    total: list.length,
    due: list.filter((c) => c.due <= now).length,
    fresh: list.filter((c) => c.state === "new").length,
    mature: list.filter((c) => c.interval >= 21).length,
  };
}

/** 下一次间隔的人话提示（评分按钮上展示） */
export function intervalLabel(card: StudyCard, grade: Grade): string {
  const next = schedule(card, grade);
  if (next.interval === 0) return "10 分钟";
  if (next.interval < 30) return `${next.interval} 天`;
  return `${Math.round(next.interval / 30)} 个月`;
}
