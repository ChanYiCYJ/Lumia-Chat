/**
 * 复习会话（对话内与独立复习页共用）
 * ------------------------------------------------------------------
 * 状态以服务端（本地 SRS 存储）为准：评分同步落库，卡片队列只是本次会话的快照。
 * 因此刷新/退出后重新进入即可从「今日到期」继续，不需要额外的会话状态。
 */
import { useEffect, useRef, useState } from "react";
import { gradeCard, intervalLabel } from "../lib/srs";
import { emitAvatarEvent } from "../lib/avatarEvents";
import type { Grade, StudyCard } from "../lib/srs";

const GRADES: { grade: Grade; label: string; cls: string }[] = [
  { grade: "again", label: "忘记", cls: "text-danger hover:bg-danger/10" },
  { grade: "hard", label: "模糊", cls: "text-warning-strong hover:bg-[var(--tone-warning-soft)]" },
  {
    grade: "good",
    label: "记住",
    cls: "text-success-strong hover:bg-[var(--tone-success-soft)]",
  },
  { grade: "easy", label: "简单", cls: "text-fg-muted hover:bg-[var(--tone-bg-hover)]" },
];

export function ReviewSession({
  cards,
  onExit,
}: {
  /** 本轮队列快照（进入时从到期卡片取，评分不改队列） */
  cards: StudyCard[];
  /** 结束本轮（独立复习页用于回到牌组列表；对话里不传） */
  onExit?: () => void;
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
    return <p className="text-xs text-fg-muted">还没有复习卡。</p>;
  }
  if (!card) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs leading-relaxed text-fg-muted">
          本轮完成 {cards.length} 张，已按评分排进复习队列。
        </p>
        {onExit && (
          <button
            onClick={onExit}
            className="shrink-0 cursor-pointer text-xs text-fg-muted underline underline-offset-2 transition hover:text-fg"
          >
            返回
          </button>
        )}
      </div>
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

  return (
    <div>
      <div className="flex items-center justify-between text-xs tabular-nums text-fg-muted">
        <span>
          {done + 1} / {cards.length}
        </span>
        <span className="flex items-center gap-2">
          <span>
            复习 {card.reps} 次{card.lapses ? ` · 遗忘 ${card.lapses}` : ""}
          </span>
          {onExit && (
            <button
              onClick={onExit}
              className="cursor-pointer underline-offset-2 transition hover:text-fg hover:underline"
            >
              结束
            </button>
          )}
        </span>
      </div>
      <div className="mt-1.5 rounded-control border border-line bg-surface px-3 py-2.5">
        <p className="text-sub font-medium leading-relaxed whitespace-pre-wrap text-fg">
          {card.front}
        </p>
        {revealed ? (
          <p className="mt-2 border-t border-line/60 pt-2 text-meta leading-relaxed whitespace-pre-wrap text-fg-muted">
            {card.back}
          </p>
        ) : (
          <button
            onClick={() => setRevealed(true)}
            className="mt-2 cursor-pointer text-xs text-fg-muted underline-offset-2 transition hover:text-fg hover:underline"
          >
            显示答案
          </button>
        )}
      </div>
      {revealed && (
        <div className="mt-1.5 grid grid-cols-4 gap-1">
          {GRADES.map((g) => (
            <button
              key={g.grade}
              onClick={() => grade(g.grade)}
              className={
                "cursor-pointer rounded-[6px] border border-line px-1 py-1.5 text-center transition " +
                g.cls
              }
            >
              <span className="block text-xs font-medium">{g.label}</span>
              <span className="block text-xs tabular-nums opacity-70">
                {intervalLabel(card, g.grade)}
              </span>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="mt-1 text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
