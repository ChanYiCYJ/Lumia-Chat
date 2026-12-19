/**
 * Anki 学习卡片：AI 消息流里的一种特殊消息。
 * 卡片直接嵌在原有消息列表中，宽度跟随消息容器；
 * 显示答案 / 评价 / 下一张都在卡片内部原地完成，不弹窗、不另起面板。
 * 数据与调度全部来自 srs.ts / learning/session.ts，这里只负责呈现与操作。
 */
import { useMemo } from "react";
import { intervalLabel } from "../lib/srs";
import type { Grade } from "../lib/srs";
import {
  currentLearningCard,
  endLearning,
  rateCurrent,
  revealAnswer,
  skipCurrent,
  useLearningState,
} from "../lib/learning/session";

const GRADES: { grade: Grade; label: string; cls: string }[] = [
  { grade: "again", label: "忘记", cls: "text-danger border-danger/25 hover:bg-danger/10" },
  {
    grade: "hard",
    label: "模糊",
 cls: "text-warning-strong border-[var(--tone-warning-border)] hover:bg-[var(--tone-warning-soft)] dark:text-warning-strong",
  },
  {
    grade: "good",
    label: "认识",
 cls: "text-success-strong border-[var(--tone-success-border)] hover:bg-[var(--tone-success-soft)] dark:text-success-strong",
  },
  {
    grade: "easy",
    label: "熟练",
 cls: "text-fg-muted border-line hover:bg-[var(--tone-bg-hover)] ",
  },
];

export function LearningCard({
  conversationId,
}: {
  /** 背诵严格绑定所属聊天会话：进度只从该会话读取 */
  conversationId: string;
}) {
  const s = useLearningState(conversationId);
  const card = useMemo(
    () => currentLearningCard(conversationId),
    // 会话推进/揭晓时重新读取实时卡片
    [conversationId, s.index, s.revealed, s.status, s.startedAt, s.cardIds.length],
  );

  if (s.status === "idle") return null;

  const total = s.cardIds.length;
  const pos = Math.min(s.index + 1, total);
  const done = s.status === "completed";

  const header = (
    <div className="flex items-center gap-2 text-xs text-fg-muted">
      <span className="min-w-0 flex-1 truncate font-medium text-fg/90">
        {s.title}
      </span>
      <span className="shrink-0 tabular-nums">
        {done ? `${s.ratings}/${total}` : `${pos}/${total}`}
      </span>
      <button
        onClick={() => endLearning(conversationId)}
        className="shrink-0 rounded-md px-1 py-0.5 text-xs text-fg-faint transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
        title="结束本轮学习"
      >
        结束
      </button>
    </div>
  );

  if (done) {
    return (
      <div className="rounded-card border border-line/60 bg-surface p-3">
        {header}
        <p className="mt-2 text-sub leading-relaxed text-fg">
          本轮完成 {s.ratings} 张卡片，复习记录已保存。
        </p>
        <p className="mt-1 text-xs text-fg-muted">
          可以继续向 Agent 提问，或结束本轮学习。
        </p>
        <button
          onClick={() => endLearning(conversationId)}
          className="mt-3 rounded-control bg-brand px-3 py-1.5 text-meta font-medium text-on-brand transition hover:opacity-90"
        >
          完成
        </button>
      </div>
    );
  }

  if (!card) {
    return (
      <div className="rounded-card border border-line/60 bg-surface p-3">
        {header}
        <p className="mt-2 text-xs text-fg-muted">
          当前卡片已不在复习库中，请结束本轮后重新开始。
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-card border border-line/60 bg-surface p-3">
      {header}

      {/* 正面：单词/题目是视觉主体 */}
      <div className="mt-2 rounded-control bg-sunken/40 px-3 py-2.5">
        <p className="text-body font-semibold leading-relaxed tracking-tight whitespace-pre-wrap break-words text-fg">
          {card.front}
        </p>
        {s.revealed && (
          <p className="mt-2 w-full border-t border-line/60 pt-3 text-left text-meta leading-relaxed whitespace-pre-wrap break-words text-fg-muted">
            {card.back}
          </p>
        )}
      </div>

      {/* 操作区：显示答案 / 四档评价 */}
      {!s.revealed ? (
        <button
          onClick={() => revealAnswer(conversationId)}
          className="mt-2 w-full cursor-pointer rounded-control border border-line bg-sunken/50 py-2 text-xs font-medium text-fg transition duration-[var(--dur-quick)] hover:bg-[var(--tone-bg-hover)] hover:text-fg"
        >
          显示答案
        </button>
      ) : (
        <>
          <div className="mt-2 grid grid-cols-4 gap-1">
            {GRADES.map((g) => (
              <button
                key={g.grade}
                onClick={() => rateCurrent(g.grade, conversationId)}
                className={
                  "cursor-pointer rounded-control border bg-surface px-0.5 py-2 text-center transition duration-[var(--dur-quick)] active:scale-[0.98] " +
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
          <div className="mt-1.5 flex items-center justify-between text-xs text-fg-faint">
            <span className="truncate pr-2">
              {s.feedback || "按实际回忆程度选择"}
            </span>
            <button
              onClick={() => skipCurrent(conversationId)}
              className="shrink-0 transition hover:text-fg hover:underline underline-offset-2"
            >
              跳过
            </button>
          </div>
        </>
      )}
    </div>
  );
}
