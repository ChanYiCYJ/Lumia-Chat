/**
 * 复习会话（对话内与独立复习页共用）
 * ------------------------------------------------------------------
 * 状态以服务端（本地 SRS 存储）为准：评分同步落库，卡片队列只是本次会话的快照。
 * 因此刷新/退出后重新进入即可从「今日到期」继续，不需要额外的会话状态。
 * 视觉：一屏聚焦 —— 细进度条 + 主卡承载问题/答案 + 四档评分。
 */
import { useEffect, useRef, useState } from "react";
import { gradeCard, intervalLabel } from "../lib/srs";
import { emitAvatarEvent } from "../lib/avatarEvents";
import type { Grade, StudyCard } from "../lib/srs";
import { ToneBadge, ToneButton, ToneCard, ToneEmptyState } from "./tone";

const GRADES: {
  grade: Grade;
  label: string;
  variant: "destructive" | "secondary" | "primary";
}[] = [
  { grade: "again", label: "忘记", variant: "destructive" },
  { grade: "hard", label: "模糊", variant: "secondary" },
  { grade: "good", label: "记住", variant: "primary" },
  { grade: "easy", label: "简单", variant: "secondary" },
];

export function ReviewSession({
  cards,
  onExit,
  embedded = false,
}: {
  /** 本轮队列快照（进入时从到期卡片取，评分不改队列） */
  cards: StudyCard[];
  /** 结束本轮（独立复习页用于回到牌组列表；对话里不传） */
  onExit?: () => void;
  /** 嵌在别的卡片里时不再套主卡（避免卡片套卡片） */
  embedded?: boolean;
}) {
  const [queue, setQueue] = useState(cards);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 评分是同步落库：用 ref 挡住同一张卡的连点，避免一次“记住”被调度两次
  const busy = useRef(false);
  const card = queue[0];
  const done = cards.length - queue.length;

  // 进入复习：角色进入「陪着你复习」的状态（由订阅方决定具体表情）
  useEffect(() => {
    if (cards.length) emitAvatarEvent("review-start");
  }, [cards.length]);

  if (!cards.length) {
    return (
      <ToneEmptyState
        compact
        title="还没有复习卡"
        description="先在对话里生成几张卡片，再回来复习。"
      />
    );
  }
  if (!card) {
    return (
      <ToneEmptyState
        compact
        title={`本轮完成 ${cards.length} 张`}
        description="已按评分排进复习队列，下次到期会自动出现。"
        actions={
          onExit ? (
            <ToneButton variant="primary" size="sm" onClick={onExit}>
              返回
            </ToneButton>
          ) : undefined
        }
      />
    );
  }

  const grade = (g: Grade) => {
    if (busy.current) return;
    busy.current = true;
    const updated = gradeCard(card.id, g);
    busy.current = false;
    if (!updated) {
      setError("这张卡已被删除或保存冲突，请刷新后重试。");
      return;
    }
    setError(null);
    setRevealed(false);
    const rest = queue.slice(1);
    setQueue(rest);
    // 角色反馈由真实评分驱动：忘记→失落、记住/简单→开心、完成→平静
    emitAvatarEvent(
      g === "again"
        ? "review-again"
        : g === "hard"
          ? "review-hard"
          : g === "good"
            ? "review-good"
            : "review-easy",
    );
    if (!rest.length) emitAvatarEvent("review-done");
  };

  const pos = Math.min(done + 1, cards.length);
  const pct = Math.round((done / cards.length) * 100);

  const body = (
    <>
      <p className="text-meta text-fg-faint">问题</p>
      <p className="mt-1.5 text-body font-semibold leading-relaxed break-words whitespace-pre-wrap text-fg">
        {card.front}
      </p>
      {revealed ? (
        <div className="mt-3 border-t border-line/60 pt-3">
          <p className="text-meta text-fg-faint">答案</p>
          <p className="mt-1.5 text-sub leading-relaxed break-words whitespace-pre-wrap text-fg-muted">
            {card.back}
          </p>
        </div>
      ) : (
        <ToneButton
          variant="secondary"
          className="mt-3 w-full"
          onClick={() => setRevealed(true)}
        >
          显示答案
        </ToneButton>
      )}
      <p className="mt-3 text-meta tabular-nums text-fg-faint">
        复习 {card.reps} 次
        {card.lapses ? ` · 遗忘 ${card.lapses}` : ""}
      </p>
    </>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <ToneBadge tone="accent">
          {pos} / {cards.length}
        </ToneBadge>
        <div
          className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-sunken"
          role="progressbar"
          aria-label="本轮复习进度"
          aria-valuemin={0}
          aria-valuemax={cards.length}
          aria-valuenow={done}
        >
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        {onExit && (
          <ToneButton variant="ghost" size="xs" onClick={onExit}>
            结束
          </ToneButton>
        )}
      </div>

      {embedded ? (
        <div>{body}</div>
      ) : (
        <ToneCard className="p-4 sm:p-5">{body}</ToneCard>
      )}

      {revealed && (
        <div
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          role="group"
          aria-label="评分"
        >
          {GRADES.map((g) => (
            <ToneButton
              key={g.grade}
              variant={g.variant}
              size="md"
              onClick={() => grade(g.grade)}
              className="h-auto py-2"
            >
              <span className="flex flex-col items-center gap-0.5 leading-tight">
                <span className="text-sub font-semibold">{g.label}</span>
                <span className="text-meta font-normal opacity-70">
                  {intervalLabel(card, g.grade)}
                </span>
              </span>
            </ToneButton>
          ))}
        </div>
      )}

      {error && (
        <p className="m-0 text-meta text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
