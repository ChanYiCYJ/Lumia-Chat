/**
 * Live2D 背诵面板
 * ------------------------------------------------------------------
 * 沉浸态专用：不再把一整张「AI 消息卡 + 学习卡」堆在角色前面，
 * 只保留必要的背诵要素（进度 / 正面 / 答案 / 四档评分），
 * 底部两个动作交给上层：
 *   - 解释这个词：把当前正面交给 AI 解释，不打断本轮复习；
 *   - 结束背诵：结束本轮并让 AI 生成成果记录。
 * 数据与调度全部复用 learning/session，不新建学习体系。
 */
import { useMemo } from "react";
import { intervalLabel } from "../lib/srs";
import type { Grade } from "../lib/srs";
import {
  currentLearningCard,
  rateCurrent,
  revealAnswer,
  skipCurrent,
  useLearningState,
} from "../lib/learning/session";

const GRADES: { grade: Grade; label: string; cls: string }[] = [
  { grade: "again", label: "忘记", cls: "text-danger border-danger/25 active:bg-danger/10" },
  {
    grade: "hard",
    label: "模糊",
    cls: "text-amber-600 border-amber-500/25 active:bg-amber-500/10 dark:text-amber-400",
  },
  {
    grade: "good",
    label: "认识",
    cls: "text-emerald-600 border-emerald-500/25 active:bg-emerald-500/10 dark:text-emerald-400",
  },
  {
    grade: "easy",
    label: "熟练",
    cls: "text-sky-600 border-sky-500/25 active:bg-sky-500/10 dark:text-sky-400",
  },
];

export function Live2DReviewPanel({
  conversationId,
  busy = false,
  onExplain,
  onFinish,
}: {
  conversationId: string;
  /** AI 正在回复：暂时不允许再发，避免排队错乱 */
  busy?: boolean;
  /** 需要解释的单词：把当前正面交给 AI */
  onExplain: (front: string) => void;
  /** 结束背诵：上层负责结束会话并请求成果记录 */
  onFinish: () => void;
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

  return (
    <div className="px-3 pb-1.5 pt-2.5">
      <div className="flex items-center gap-2 text-[11px] text-fg-faint">
        <span className="min-w-0 flex-1 truncate">{s.title}</span>
        <span className="shrink-0 tabular-nums">
          {done ? `${s.ratings}/${total} · 已结束` : `${pos}/${total}`}
        </span>
      </div>

      {done ? (
        <p className="mt-2 rounded-control bg-sunken/40 px-3 py-2.5 text-meta leading-relaxed text-fg-muted">
          本轮完成 {s.ratings} 张，评分已保存。下面是成果记录。
        </p>
      ) : card ? (
        <>
          <div className="mt-1.5 rounded-control bg-sunken/40 px-3 py-2.5">
            <p className="text-body font-semibold leading-relaxed tracking-tight whitespace-pre-wrap break-words text-fg">
              {card.front}
            </p>
            {s.revealed && (
              <p className="mt-1.5 border-t border-line/50 pt-2 text-meta leading-relaxed whitespace-pre-wrap break-words text-fg-muted">
                {card.back}
              </p>
            )}
          </div>

          {!s.revealed ? (
            <button
              type="button"
              onClick={() => revealAnswer(conversationId)}
              className="mt-1.5 w-full cursor-pointer rounded-control border border-line/70 bg-surface/60 py-1.5 text-xs font-medium text-fg transition duration-[var(--dur-quick)] active:bg-sunken"
            >
              显示答案
            </button>
          ) : (
            <div className="mt-1.5 grid grid-cols-4 gap-1">
              {GRADES.map((g) => (
                <button
                  key={g.grade}
                  type="button"
                  onClick={() => rateCurrent(g.grade, conversationId)}
                  className={
                    "cursor-pointer rounded-control border bg-surface/60 py-1.5 text-center transition duration-[var(--dur-quick)] active:scale-[0.98] " +
                    g.cls
                  }
                >
                  <span className="block text-xs font-medium">{g.label}</span>
                  <span className="block text-[10px] tabular-nums opacity-70">
                    {intervalLabel(card, g.grade)}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="mt-1 flex items-center justify-between text-[11px] text-fg-faint">
            <span className="min-w-0 truncate pr-2">
              {s.feedback || "按实际回忆程度选择"}
            </span>
            {s.revealed && (
              <button
                type="button"
                onClick={() => skipCurrent(conversationId)}
                className="shrink-0 cursor-pointer transition hover:text-fg hover:underline underline-offset-2"
              >
                跳过
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="mt-2 rounded-control bg-sunken/40 px-3 py-2.5 text-xs text-fg-muted">
          当前卡片已不在复习库中，结束本轮后重新开始。
        </p>
      )}

      {/* 两个动作：解释当前单词 / 结束背诵并看成果 */}
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => card && onExplain(card.front)}
          disabled={busy || done || !card}
          className="cursor-pointer rounded-control border border-line/70 bg-surface/60 py-1.5 text-xs font-medium text-fg-muted transition duration-[var(--dur-quick)] hover:text-fg active:bg-sunken disabled:cursor-not-allowed disabled:opacity-50"
        >
          解释这个词
        </button>
        <button
          type="button"
          onClick={onFinish}
          disabled={busy}
          className="cursor-pointer rounded-control bg-brand py-1.5 text-xs font-medium text-on-brand transition duration-[var(--dur-quick)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {done ? "结束并看成果" : "结束背诵"}
        </button>
      </div>
    </div>
  );
}

export default Live2DReviewPanel;
