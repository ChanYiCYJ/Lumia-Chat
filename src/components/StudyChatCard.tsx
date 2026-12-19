/**
 * 对话内的学习卡片（课件 / 练习 / 复习 / 路线图）
 * ------------------------------------------------------------------
 * 设计约束：
 *   - 卡片只存引用，内容实时来自学习库与 SRS 存储（改一次，处处一致）
 *   - 练习与复习直接在卡片里评分，评分即写入调度，不弹窗、不跳页
 *   - 需要 AI 出内容时只发一条自然语言请求（「练习：科目 / 知识点」），
 *     由 Agent 调工具生成新卡片，卡片自身不藏第二条生成通道
 *   - 视觉：ToneCard variant="subtle" 的辅助卡 —— 一条分隔线 + 文字，紧凑不抢戏；
 *     卡内分区只用间距 + 细分隔线，不再套第二层卡片
 */
import { memo, useMemo, useState } from "react";
import { FusionMarkdownLazy } from "../lib/FusionMarkdownLazy";
import {
  NODE_TYPE_LABEL,
  loadSubjects,
  subjectProgress,
  updateNode,
} from "../lib/study";
import type { StudyNode, StudySubject } from "../lib/study";
import {
  addCards,
  cardsForNode,
  cardsForSubject,
  dueCards,
  frontKey,
  loadCards,
} from "../lib/srs";
import type {
  StudyChatCardKind,
  StudyChatCardRef,
  StudyDraftItem,
} from "../lib/studyChat";
import { ReviewSession } from "./ReviewSession";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneEmptyState,
  ToneInput,
  ToneTextarea,
} from "./tone";

const KIND_LABEL: Record<StudyChatCardKind, string> = {
  plan: "学习路线",
  lesson: "课件",
  practice: "练习",
  review: "复习",
  draft: "待确认卡片",
};

const PENDING_TEXT: Record<StudyChatCardKind, string> = {
  plan: "正在整理学习路线…",
  lesson: "正在生成课件…",
  practice: "正在出题…",
  review: "正在统计到期卡片…",
  draft: "正在整理卡片…",
};

function untilText(ts: number, now = Date.now()): string {
  const diff = Math.max(0, ts - now);
  const min = Math.round(diff / 60_000);
  if (min < 1) return "现在";
  if (min < 60) return `${min} 分钟后`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时后`;
  return `${Math.round(hour / 24)} 天后`;
}

/**
 * 草稿卡：AI 刚生成的问答先按草稿展示，可改、可删单张、可丢弃；
 * 只有点「保存」才写入复习队列。判断「是否已保存」直接和库里题干比对，
 * 因此刷新/切回会话后不会重复要求保存，也不需要在会话里额外存状态。
 */
function DraftBody({
  subject,
  node,
  items,
  sessionId,
  busy,
  onAsk,
}: {
  subject: StudySubject;
  node: StudyNode;
  items: StudyDraftItem[];
  sessionId?: string;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const [rows, setRows] = useState(() =>
    items.map((it) => ({ front: it.front, back: it.back })),
  );
  const [dropped, setDropped] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // 保存后 +1：重新读库，让「已保存」状态跟上
  const [tick, setTick] = useState(0);

  const existing = useMemo(
    () => new Set(cardsForNode(node.id).map((c) => frontKey(c.front))),
    [node.id, tick],
  );

  if (dropped) {
    return (
      <p className="m-0 text-meta text-fg-muted">
        已丢弃这批草稿，复习队列没有变化。
      </p>
    );
  }

  const valid = rows.filter(
    (r) => r.front.trim().length >= 2 && r.back.trim().length >= 1,
  );
  const invalid = rows.length - valid.length;
  const unsaved = valid.filter((r) => !existing.has(frontKey(r.front)));

  if (!rows.length) {
    return <p className="m-0 text-meta text-fg-muted">这次没有可保存的卡片。</p>;
  }
  if (!unsaved.length) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 min-w-0 flex-1 text-meta leading-relaxed text-fg-muted">
          已保存 {valid.length} 张到「{node.title}」，可在复习卡里评分。
        </p>
        <ToneButton
          variant="link"
          size="xs"
          disabled={busy}
          onClick={() => onAsk(`练习：${subject.name} / ${node.title}`)}
        >
          去练习
        </ToneButton>
      </div>
    );
  }

  const updateRow = (i: number, patch: Partial<StudyDraftItem>) => {
    setRows((prev) =>
      prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)),
    );
    setNotice(null);
  };
  const removeRow = (i: number) => {
    setRows((prev) => prev.filter((_, idx) => idx !== i));
    setNotice(null);
  };
  const save = () => {
    if (busy || !unsaved.length) return;
    const added = addCards(
      subject.id,
      node.id,
      unsaved.map((r) => ({ front: r.front, back: r.back })),
      Date.now(),
      { type: "chat", ...(sessionId ? { sessionId } : {}) },
    );
    if (added && node.status === "todo") {
      updateNode(subject.id, node.id, { status: "doing" });
    }
    if (!added) setNotice("这些题目已存在，没有新增。");
    setTick((t) => t + 1);
  };

  return (
    <div>
      <div>
        {rows.map((r, i) => {
          const bad = !r.front.trim() || !r.back.trim();
          const saved = existing.has(frontKey(r.front));
          return (
            <div
              key={i}
              className="border-t border-line/60 py-2 first:border-t-0 first:pt-0"
            >
              <div className="flex items-center gap-1.5">
                <ToneInput
                  size="sm"
                  value={r.front}
                  onChange={(e) => updateRow(i, { front: e.target.value })}
                  placeholder="问题"
                  aria-label="问题"
                  className="min-w-0 flex-1"
                />
                {saved ? (
                  <ToneBadge tone="success">已存在</ToneBadge>
                ) : (
                  <ToneButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label="移除这张"
                    title="移除这张"
                    onClick={() => removeRow(i)}
                  >
                    ×
                  </ToneButton>
                )}
              </div>
              <ToneTextarea
                value={r.back}
                onChange={(e) => updateRow(i, { back: e.target.value })}
                rows={2}
                placeholder="答案"
                aria-label="答案"
                aria-invalid={bad ? true : undefined}
                className="mt-1.5 min-h-0 py-1.5 text-sub leading-relaxed"
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-meta tabular-nums text-fg-faint">
          {invalid
            ? `${invalid} 张问题/答案不完整`
            : `${unsaved.length} 张待保存`}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <ToneButton
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => setDropped(true)}
          >
            丢弃
          </ToneButton>
          <ToneButton
            variant="secondary"
            size="xs"
            disabled={busy || !unsaved.length}
            onClick={save}
          >
            保存到复习队列
          </ToneButton>
        </div>
      </div>
      {notice && (
        <p className="m-0 mt-1.5 text-meta text-danger" role="alert">
          {notice}
        </p>
      )}
    </div>
  );
}

/** 科目概览：进度 + 知识点路线（点一行 = 让 AI 讲这节） */
function PlanBody({
  subject,
  busy,
  onAsk,
}: {
  subject: StudySubject;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const progress = subjectProgress(subject);
  const shown = subject.nodes.slice(0, 10);
  return (
    <div>
      {subject.goal && (
        <p className="m-0 text-meta leading-relaxed text-fg-muted">
          {subject.goal}
        </p>
      )}
      <p className="m-0 mt-1 text-meta tabular-nums text-fg-faint">
        {progress.done}/{progress.total} 完成
        {progress.current ? ` · 当前：${progress.current.title}` : " · 已全部完成"}
      </p>
      {shown.length > 0 && (
        <ul className="mt-1.5 divide-y divide-line/60">
          {shown.map((n, i) => (
            <li key={n.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onAsk(`讲课件：${subject.name} / ${n.title}`)}
                className="flex w-full cursor-pointer items-center gap-2 py-1.5 text-left transition hover:bg-sunken/60 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="w-4 shrink-0 text-center text-meta text-fg-faint">
                  {n.status === "done" ? "✓" : i + 1}
                </span>
                <span className="min-w-0 flex-1 truncate text-sub text-fg">
                  {n.title}
                </span>
                <span className="shrink-0 text-meta text-fg-faint">
                  {NODE_TYPE_LABEL[n.type]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {subject.nodes.length > shown.length && (
        <p className="m-0 mt-1.5 text-meta text-fg-faint">
          还有 {subject.nodes.length - shown.length} 个知识点，见学习库
        </p>
      )}
      {progress.current && (
        <ToneButton
          variant="secondary"
          size="sm"
          className="mt-2 w-full"
          disabled={busy}
          onClick={() =>
            onAsk(`讲课件：${subject.name} / ${progress.current!.title}`)
          }
        >
          <span className="min-w-0 truncate">
            开始学「{progress.current.title}」
          </span>
        </ToneButton>
      )}
    </div>
  );
}

function LessonBody({
  subject,
  node,
  busy,
  onAsk,
}: {
  subject: StudySubject;
  node: StudyNode;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  if (!node.content.trim()) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-meta text-fg-muted">课件还没生成。</p>
        <ToneButton
          variant="secondary"
          size="xs"
          disabled={busy}
          onClick={() => onAsk(`讲课件：${subject.name} / ${node.title}`)}
        >
          生成课件
        </ToneButton>
      </div>
    );
  }
  return (
    <div>
      <div className="chat-md text-sub leading-6">
        <FusionMarkdownLazy content={node.content} />
      </div>
      <ToneButton
        variant="secondary"
        size="xs"
        className="mt-2.5"
        disabled={busy}
        onClick={() => onAsk(`练习：${subject.name} / ${node.title}`)}
      >
        出题练习
      </ToneButton>
    </div>
  );
}

function PracticeBody({
  subject,
  node,
  busy,
  onAsk,
}: {
  subject: StudySubject;
  node: StudyNode;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const cards = useMemo(
    () => [...cardsForNode(node.id)].sort((a, b) => a.due - b.due),
    [node.id],
  );
  if (!cards.length) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-meta text-fg-muted">
          这个知识点还没有练习卡。
        </p>
        <ToneButton
          variant="secondary"
          size="xs"
          disabled={busy}
          onClick={() => onAsk(`练习：${subject.name} / ${node.title}`)}
        >
          出 3 道题
        </ToneButton>
      </div>
    );
  }
  return (
    <ReviewSession key={`${node.id}-${cards.length}`} cards={cards} embedded />
  );
}

function ReviewBody({
  subject,
  busy,
  onAsk,
}: {
  subject?: StudySubject;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const due = useMemo(() => dueCards(subject?.id), [subject?.id]);
  const nextDue = useMemo(() => {
    const all = subject ? cardsForSubject(subject.id) : loadCards();
    const future = all
      .map((c) => c.due)
      .filter((t) => t > Date.now())
      .sort((a, b) => a - b);
    return future[0];
  }, [subject?.id]);

  if (due.length) {
    return (
      <ReviewSession
        key={`${subject?.id || "all"}-${due.length}`}
        cards={due}
        embedded
      />
    );
  }
  const progress = subject ? subjectProgress(subject) : undefined;
  return (
    <ToneEmptyState
      compact
      title="今天没有到期卡片"
      description={
        nextDue
          ? `下一张在 ${untilText(nextDue)}，可以先把当前章节学完。`
          : "复习队列是空的，先去对话里学一会儿。"
      }
      actions={
        progress?.current ? (
          <ToneButton
            variant="secondary"
            size="sm"
            className="max-w-full"
            disabled={busy}
            onClick={() =>
              onAsk(`讲课件：${subject!.name} / ${progress.current!.title}`)
            }
          >
            <span className="min-w-0 truncate">
              继续学「{progress.current.title}」
            </span>
          </ToneButton>
        ) : undefined
      }
    />
  );
}

export const StudyChatCard = memo(function StudyChatCard({
  card,
  busy,
  sessionId,
  onAsk,
  onOpen,
}: {
  card: StudyChatCardRef;
  /** 正在生成别的回复：卡片动作先禁用，避免点了没反应 */
  busy: boolean;
  /** 当前会话 id：保存草稿时写进 source，便于回溯卡片来自哪次对话 */
  sessionId?: string;
  onAsk: (text: string) => void;
  onOpen: (subjectId?: string) => void;
}) {
  const subjects = useMemo(() => loadSubjects(), [card]);
  const subject = card.subjectId
    ? subjects.find((s) => s.id === card.subjectId)
    : undefined;
  const node = subject
    ? card.nodeId
      ? subject.nodes.find((n) => n.id === card.nodeId)
      : card.kind === "lesson" || card.kind === "practice"
        ? subjectProgress(subject).current
        : undefined
    : undefined;

  const title = subject
    ? `${subject.name}${node ? ` · ${node.title}` : ""}`
    : card.kind === "review"
      ? "全部科目"
      : KIND_LABEL[card.kind];
  const askText = (() => {
    if (!subject) return "继续学习";
    if (card.kind === "review") return "今天要复习什么";
    if (!node) return `继续学：${subject.name}`;
    if (card.kind === "draft")
      return `整理复习卡：${subject.name} / ${node.title}`;
    return card.kind === "practice"
      ? `练习：${subject.name} / ${node.title}`
      : `讲课件：${subject.name} / ${node.title}`;
  })();

  return (
    <ToneCard variant="subtle" className="mt-2.5">
      <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
        <ToneBadge tone={card.error ? "destructive" : "neutral"}>
          {KIND_LABEL[card.kind]}
        </ToneBadge>
        <span className="min-w-0 flex-1 truncate text-sub font-medium text-fg">
          {title}
        </span>
        <ToneButton
          variant="link"
          size="xs"
          onClick={() => onOpen(subject?.id)}
          title="打开学习库（后台数据）"
        >
          学习库
        </ToneButton>
      </div>

      <div className="px-3 py-2.5">
        {card.pending ? (
          <p className="m-0 animate-pulse text-meta text-fg-faint">
            {PENDING_TEXT[card.kind]}
          </p>
        ) : card.error ? (
          <div className="flex items-center justify-between gap-2">
            <p className="m-0 min-w-0 flex-1 truncate text-meta text-danger">
              {card.error}
            </p>
            <ToneButton
              variant="link"
              size="xs"
              disabled={busy}
              onClick={() => onAsk(askText)}
            >
              重试
            </ToneButton>
          </div>
        ) : card.kind === "review" ? (
          <ReviewBody subject={subject} busy={busy} onAsk={onAsk} />
        ) : !subject ? (
          <p className="m-0 text-meta text-fg-muted">
            这张卡片对应的内容已从学习库删除。
          </p>
        ) : card.kind === "draft" ? (
          !node || !card.draft?.length ? (
            <p className="m-0 text-meta text-fg-muted">
              没有可保存的草稿（可能已保存或知识点已被删除）。
            </p>
          ) : (
            <DraftBody
              subject={subject}
              node={node}
              items={card.draft}
              sessionId={sessionId}
              busy={busy}
              onAsk={onAsk}
            />
          )
        ) : card.kind === "plan" ? (
          <PlanBody subject={subject} busy={busy} onAsk={onAsk} />
        ) : card.kind === "lesson" && node ? (
          <LessonBody
            subject={subject}
            node={node}
            busy={busy}
            onAsk={onAsk}
          />
        ) : card.kind === "practice" && node ? (
          <PracticeBody
            subject={subject}
            node={node}
            busy={busy}
            onAsk={onAsk}
          />
        ) : (
          <p className="m-0 text-meta text-fg-muted">
            这个知识点已不在科目里，打开学习库查看最新内容。
          </p>
        )}
      </div>
    </ToneCard>
  );
});
