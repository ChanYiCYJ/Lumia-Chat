/**
 * 统一学习会话（Anki × Agent × Live2D 的共享状态）
 * ------------------------------------------------------------------
 * 约束：
 *   - 卡片数据与调度仍然只走 srs.ts（gradeCard / dueCards），这里只做会话编排
 *   - 评分先落库再派发事件：Live2D 动作失败绝不影响复习
 *   - 状态按 conversationId 隔离：每个聊天会话拥有独立的背诵进度，
 *     切换会话不会把卡片/进度带到其他会话
 *   - UI 展示模式（compact / focused / live2d）只是状态，不是三套学习系统
 */
import { useSyncExternalStore } from "react";
import { gradeCard, loadCards } from "../srs";
import type { Grade, StudyCard } from "../srs";

export type LearningMode = "compact" | "focused" | "live2d";
export type LearningStatus = "idle" | "active" | "completed";

export interface LearningState {
  status: LearningStatus;
  mode: LearningMode;
  /** 会话标题：科目 · 知识点（或「全部到期卡片」） */
  title: string;
  subjectId?: string;
  nodeId?: string;
  /** 本轮卡片 id 顺序（内容始终从复习卡存储实时读取） */
  cardIds: string[];
  index: number;
  revealed: boolean;
  /** 本轮已评价数量 */
  ratings: number;
  /** 本轮各档评分次数（结束时的成果记录用） */
  counts: Record<Grade, number>;
  lastGrade?: Grade;
  /** 最近一次角色/文案反馈，下一张卡片上轻量展示 */
  feedback?: string;
  startedAt: number;
}

type LearningEventBody =
  | { type: "started"; card?: StudyCard }
  | { type: "revealed"; card: StudyCard }
  | { type: "rated"; grade: Grade; card: StudyCard; state: LearningState }
  | { type: "advanced"; card?: StudyCard }
  | { type: "completed"; state: LearningState }
  | { type: "paused" }
  | { type: "ended" };

/** 事件携带 conversationId，订阅方（Live2D）只响应当前会话的事件 */
export type LearningEvent = LearningEventBody & { conversationId: string };

const STORE_KEY = "kimo_learning_sessions_v2";
/** 旧版全局会话：仅迁移到当前打开的会话一次，避免泄漏到其他会话 */
const LEGACY_KEY = "kimo_learning_session_v1";
const DEFAULT_CONVERSATION = "__default__";

const ZERO_COUNTS: Record<Grade, number> = {
  again: 0,
  hard: 0,
  good: 0,
  easy: 0,
};

const IDLE: LearningState = {
  status: "idle",
  mode: "compact",
  title: "",
  cardIds: [],
  index: 0,
  revealed: false,
  ratings: 0,
  counts: { ...ZERO_COUNTS },
  startedAt: 0,
};

/** conversationId → 独立的学习会话 */
let store: Record<string, LearningState> = {};
/** 当前 UI 正在展示的会话（由 AIChat 在切换会话时设置） */
let activeConversationId = DEFAULT_CONVERSATION;
const listeners = new Set<() => void>();
const eventListeners = new Set<(e: LearningEvent) => void>();
/** 防止同一张卡在快速点击/重复工具调用下被评价两次（按会话隔离） */
const ratedKeys = new Set<string>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

function emit(body: LearningEventBody, conversationId: string): void {
  const e = { ...body, conversationId } as LearningEvent;
  eventListeners.forEach((fn) => {
    try {
      fn(e);
    } catch {
      /* 订阅方异常不得影响学习流程 */
    }
  });
}

function conversationKey(conversationId?: string): string {
  return conversationId || activeConversationId || DEFAULT_CONVERSATION;
}

export function getActiveLearningConversation(): string {
  return activeConversationId;
}

/**
 * 切换当前展示的会话：只切换读取目标，不改动任何会话的背诵数据。
 * 旧会话的卡片/进度保存在自己的 conversationId 下，切回来时原样恢复。
 */
export function setLearningConversation(conversationId?: string | null): void {
  const next = conversationId || DEFAULT_CONVERSATION;
  if (next === activeConversationId) return;
  activeConversationId = next;
  notify();
}

function serialize(state: LearningState): Record<string, unknown> {
  return {
    status: state.status === "completed" ? "completed" : "active",
    mode: state.mode,
    title: state.title,
    subjectId: state.subjectId,
    nodeId: state.nodeId,
    cardIds: state.cardIds,
    index: state.index,
    revealed: state.revealed,
    ratings: state.ratings,
    counts: state.counts,
    lastGrade: state.lastGrade,
    feedback: state.feedback,
    startedAt: state.startedAt,
  };
}

function hydrate(raw: unknown): LearningState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.cardIds) || !r.startedAt) return null;
  const ids = r.cardIds.filter((id): id is string => typeof id === "string");
  const alive = new Set(loadCards().map((c) => c.id));
  const cardIds = ids.filter((id) => alive.has(id));
  if (!cardIds.length) return null;
  const index = Math.min(Math.max(0, Number(r.index) || 0), cardIds.length);
  return {
    status: r.status === "completed" ? "completed" : "active",
    mode: (["compact", "focused", "live2d"] as LearningMode[]).includes(
      r.mode as LearningMode,
    )
      ? (r.mode as LearningMode)
      : "compact",
    title: String(r.title || "复习"),
    subjectId: r.subjectId ? String(r.subjectId) : undefined,
    nodeId: r.nodeId ? String(r.nodeId) : undefined,
    cardIds,
    index,
    revealed: r.revealed === true && index < cardIds.length,
    ratings: Math.max(0, Number(r.ratings) || 0),
    counts: {
      again: Math.max(0, Number((r.counts as Record<string, number> | undefined)?.again) || 0),
      hard: Math.max(0, Number((r.counts as Record<string, number> | undefined)?.hard) || 0),
      good: Math.max(0, Number((r.counts as Record<string, number> | undefined)?.good) || 0),
      easy: Math.max(0, Number((r.counts as Record<string, number> | undefined)?.easy) || 0),
    },
    lastGrade: r.lastGrade as Grade | undefined,
    feedback: typeof r.feedback === "string" ? r.feedback : undefined,
    startedAt: Number(r.startedAt) || Date.now(),
  };
}

function persist(): void {
  try {
    const out: Record<string, unknown> = {};
    for (const [id, state] of Object.entries(store)) {
      if (state.status !== "idle") out[id] = serialize(state);
    }
    if (Object.keys(out).length) {
      localStorage.setItem(STORE_KEY, JSON.stringify(out));
    } else {
      localStorage.removeItem(STORE_KEY);
    }
  } catch {
    /* 忽略配额/隐私模式 */
  }
}

/** 刷新后恢复：按会话恢复，只保留仍然存在的卡片，缺失的自动剔除 */
function restore(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const next: Record<string, LearningState> = {};
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      const state = hydrate(value);
      if (state) next[id] = state;
    }
    store = next;
  } catch {
    /* 损坏的存档直接忽略 */
  }
}

if (typeof localStorage !== "undefined") restore();

/**
 * 旧版全局会话迁移：只在当前打开的会话还没有独立状态时接管一次。
 * 迁移后立即删除旧键，避免之后又被别的会话读到。
 */
export function adoptLegacyLearning(conversationId?: string | null): void {
  const cid = conversationId || activeConversationId;
  if (!cid) return;
  try {
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (!legacy) return;
    let state: LearningState | null = null;
    try {
      state = hydrate(JSON.parse(legacy));
    } catch {
      state = null;
    }
    localStorage.removeItem(LEGACY_KEY);
    if (!state || store[cid]) return;
    store[cid] = state;
    persist();
    notify();
  } catch {
    /* 忽略存储异常 */
  }
}

// ---- 只读订阅 ----

export function subscribeLearning(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function subscribeLearningEvent(
  fn: (e: LearningEvent) => void,
): () => void {
  eventListeners.add(fn);
  return () => eventListeners.delete(fn);
}

export function getLearningState(conversationId?: string): LearningState {
  return store[conversationKey(conversationId)] || IDLE;
}

/** 读取指定会话的背诵状态；不传则跟随当前展示的会话 */
export function useLearningState(conversationId?: string): LearningState {
  return useSyncExternalStore(
    subscribeLearning,
    () => getLearningState(conversationId),
    () => getLearningState(conversationId),
  );
}

function cardById(id: string): StudyCard | undefined {
  return loadCards().find((c) => c.id === id);
}

export function currentLearningCard(
  conversationId?: string,
): StudyCard | undefined {
  return currentCardOf(getLearningState(conversationId));
}

function currentCardOf(state: LearningState): StudyCard | undefined {
  return state.cardIds[state.index] ? cardById(state.cardIds[state.index]) : undefined;
}

function updateState(
  conversationId: string,
  patch: Partial<LearningState>,
): void {
  const current = store[conversationId] || IDLE;
  store[conversationId] = { ...current, ...patch };
  notify();
}

function clearRated(conversationId: string): void {
  const prefix = `${conversationId}|`;
  for (const key of ratedKeys) {
    if (key.startsWith(prefix)) ratedKeys.delete(key);
  }
}

// ---- 会话操作 ----

export interface StartLearningInput {
  cards: StudyCard[];
  title?: string;
  subjectId?: string;
  nodeId?: string;
  mode?: LearningMode;
  /** 背诵属于哪个聊天会话（Agent 工具调用必须传 ctx.sessionId） */
  conversationId?: string;
}

/** 创建学习会话；没有有效卡片时返回 false（不产生空会话） */
export function startLearning(input: StartLearningInput): boolean {
  const seen = new Set<string>();
  const cardIds: string[] = [];
  for (const c of input.cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    cardIds.push(c.id);
  }
  if (!cardIds.length) return false;
  const conversationId = conversationKey(input.conversationId);
  clearRated(conversationId);
  store[conversationId] = {
    status: "active",
    // 学习卡片默认直接进入 AI 消息流（compact），不再自动弹出专注层
    mode: input.mode || "compact",
    title: input.title?.trim() || "复习",
    subjectId: input.subjectId,
    nodeId: input.nodeId,
    cardIds,
    index: 0,
    revealed: false,
    ratings: 0,
    counts: { ...ZERO_COUNTS },
    startedAt: Date.now(),
  };
  persist();
  notify();
  emit({ type: "started", card: cardById(cardIds[0]) }, conversationId);
  return true;
}

export function revealAnswer(conversationId?: string): boolean {
  const cid = conversationKey(conversationId);
  const state = getLearningState(cid);
  if (state.status !== "active" || state.revealed) return false;
  const card = currentCardOf(state);
  if (!card) return false;
  updateState(cid, { revealed: true });
  persist();
  emit({ type: "revealed", card }, cid);
  return true;
}

export interface RateResult {
  ok: boolean;
  error?: string;
  completed?: boolean;
  next?: StudyCard;
}

/** 评分：先写入 SRS，再推进会话并派发事件 */
export function rateCurrent(grade: Grade, conversationId?: string): RateResult {
  const cid = conversationKey(conversationId);
  const state = getLearningState(cid);
  if (state.status !== "active")
    return { ok: false, error: "当前没有进行中的学习会话" };
  if (!state.revealed)
    return { ok: false, error: "请先显示答案，再评价这张卡片" };
  const card = currentCardOf(state);
  if (!card) return { ok: false, error: "当前卡片已不存在" };
  const key = `${cid}|${state.startedAt}|${card.id}`;
  if (ratedKeys.has(key))
    return { ok: false, error: "这张卡片已经评价过了，不需要重复提交" };
  const updated = gradeCard(card.id, grade);
  if (!updated) return { ok: false, error: "卡片已从复习库删除" };
  ratedKeys.add(key);
  const index = state.index + 1;
  const completed = index >= state.cardIds.length;
  const feedback = FEEDBACK_TEXT[grade];
  updateState(cid, {
    index,
    revealed: false,
    ratings: state.ratings + 1,
    counts: { ...state.counts, [grade]: (state.counts[grade] || 0) + 1 },
    lastGrade: grade,
    feedback,
    status: completed ? "completed" : "active",
  });
  persist();
  const nextState = getLearningState(cid);
  emit({ type: "rated", grade, card: updated, state: nextState }, cid);
  if (completed) {
    emit({ type: "completed", state: nextState }, cid);
    return { ok: true, completed: true };
  }
  const next = currentCardOf(nextState);
  emit({ type: "advanced", card: next }, cid);
  return { ok: true, completed: false, next };
}

/** 「下一张」：不评分直接跳过（用于用户主动要求换卡） */
export function skipCurrent(conversationId?: string): RateResult {
  const cid = conversationKey(conversationId);
  const state = getLearningState(cid);
  if (state.status !== "active")
    return { ok: false, error: "当前没有进行中的学习会话" };
  const index = state.index + 1;
  const completed = index >= state.cardIds.length;
  updateState(cid, {
    index,
    revealed: false,
    status: completed ? "completed" : "active",
    feedback: completed ? "这一轮完成了。" : undefined,
  });
  persist();
  const nextState = getLearningState(cid);
  if (completed) {
    emit({ type: "completed", state: nextState }, cid);
    return { ok: true, completed: true };
  }
  const next = currentCardOf(nextState);
  emit({ type: "advanced", card: next }, cid);
  return { ok: true, completed: false, next };
}

export function setLearningMode(
  mode: LearningMode,
  conversationId?: string,
): void {
  const cid = conversationKey(conversationId);
  const state = getLearningState(cid);
  if (state.status === "idle" || state.mode === mode) return;
  updateState(cid, { mode });
  persist();
}

/** 暂停：保留进度，回到聊天紧凑态 */
export function pauseLearning(conversationId?: string): void {
  const cid = conversationKey(conversationId);
  if (getLearningState(cid).status !== "active") return;
  updateState(cid, { mode: "compact" });
  persist();
  emit({ type: "paused" }, cid);
}

export function resumeLearning(conversationId?: string): void {
  const cid = conversationKey(conversationId);
  if (getLearningState(cid).status === "idle") return;
  updateState(cid, { mode: "focused" });
  persist();
}

/** 结束并清空当前会话的学习状态（复习记录已落库，不丢失；其他会话不受影响） */
export function endLearning(conversationId?: string): void {
  const cid = conversationKey(conversationId);
  if (!store[cid]) return;
  clearRated(cid);
  delete store[cid];
  persist();
  notify();
  emit({ type: "ended" }, cid);
}

export const FEEDBACK_TEXT: Record<Grade, string> = {
  again: "没关系，我们再记一次。",
  hard: "已经有印象了，再巩固一下。",
  good: "不错，这次记住了！",
  easy: "太棒了，这个单词已经很熟悉了！",
};

export interface LearningSummary {
  title: string;
  /** 本轮卡片总数 */
  total: number;
  /** 已评分数量 */
  rated: number;
  counts: Record<Grade, number>;
  /** 本轮用时（分钟，向上取整至少 1） */
  minutes: number;
}

/**
 * 结束时的成果快照：必须在 endLearning 之前读取（结束会清空会话状态，
 * 但评分早已落库，卡片调度不受影响）。
 */
export function learningSummary(
  conversationId?: string,
): LearningSummary | null {
  const s = getLearningState(conversationId);
  if (s.status === "idle") return null;
  return {
    title: s.title,
    total: s.cardIds.length,
    rated: s.ratings,
    counts: { ...ZERO_COUNTS, ...s.counts },
    minutes: Math.max(1, Math.round((Date.now() - s.startedAt) / 60000)),
  };
}

/** 给 AI 的一句话成果摘要（只描述事实，评价交给模型） */
export function formatLearningSummary(s: LearningSummary): string {
  const c = s.counts;
  const detail = `忘记 ${c.again}、模糊 ${c.hard}、认识 ${c.good}、熟练 ${c.easy}`;
  return `《${s.title}》共 ${s.total} 张，已评 ${s.rated} 张（${detail}），用时约 ${s.minutes} 分钟`;
}

/** 给 Agent 工具返回的简短上下文（不把整库塞进提示词） */
export function learningBrief(conversationId?: string): string {
  const state = getLearningState(conversationId);
  if (state.status === "idle") return "当前没有学习会话";
  const card = currentCardOf(state);
  const pos = Math.min(state.index + 1, state.cardIds.length);
  if (state.status === "completed")
    return `学习会话「${state.title}」已完成：${state.ratings}/${state.cardIds.length} 张`;
  return [
    `学习会话「${state.title}」进行中：${pos}/${state.cardIds.length}`,
    card ? `当前卡片正面：${card.front}` : "当前卡片不可用",
    state.revealed ? "答案已显示，等待用户评价" : "答案未显示",
  ].join("；");
}
