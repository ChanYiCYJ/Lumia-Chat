/**
 * Anki 学习卡片：AI 消息流里的一种特殊消息。
 * 卡片直接嵌在原有消息列表中，宽度跟随消息容器；
 * 显示答案 / 评价 / 下一张都在卡片内部原地完成，不弹窗、不另起面板。
 * 数据与调度全部来自 srs.ts / learning/session.ts，这里只负责呈现与操作。
 * 视觉：一张 ToneCard —— 顶部进度、中间凹陷的题面/答案、底部四档语义按钮。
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
import { ToneBadge, ToneButton, ToneCard } from "./tone";

const GRADES: {
  grade: Grade;
  label: string;
  variant: "destructive" | "secondary" | "primary";
}[] = [
  { grade: "again", label: "忘记", variant: "destructive" },
  { grade: "hard", label: "模糊", variant: "secondary" },
  { grade: "good", label: "认识", variant: "primary" },
  { grade: "easy", label: "熟练", variant: "secondary" },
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
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-sub font-medium text-fg">
        {s.title}
      </span>
      <ToneBadge tone={done ? "success" : "neutral"}>
        {done ? `${s.ratings}/${total}` : `${pos}/${total}`}
      </ToneBadge>
      <ToneButton
        variant="ghost"
        size="xs"
        onClick={() => endLearning(conversationId)}
        title="结束本轮学习"
      >
        结束
      </ToneButton>
    </div>
  );

  if (done) {
    return (
      <ToneCard className="mt-2.5 p-3">
        {header}
        <p className="mt-2 text-sub leading-relaxed text-fg">
          本轮完成 {s.ratings} 张卡片，复习记录已保存。
        </p>
        <p className="mt-1 text-meta leading-relaxed text-fg-faint">
          可以继续向 Agent 提问，或结束本轮学习。
        </p>
        <ToneButton
          variant="primary"
          size="sm"
          className="mt-3"
          onClick={() => endLearning(conversationId)}
        >
          完成
        </ToneButton>
      </ToneCard>
    );
  }

  if (!card) {
    return (
      <ToneCard className="mt-2.5 p-3">
        {header}
        <p className="mt-2 text-meta leading-relaxed text-fg-muted">
          当前卡片已不在复习库中，请结束本轮后重新开始。
        </p>
      </ToneCard>
    );
  }

  return (
    <ToneCard className="mt-2.5 p-3">
      {header}

      {/* 正面：单词/题目是视觉主体 */}
      <div className="mt-2.5 rounded-[var(--tone-radius-md)] bg-sunken px-3 py-2.5">
        <p className="text-body font-semibold leading-relaxed tracking-tight break-words whitespace-pre-wrap text-fg">
          {card.front}
        </p>
        {s.revealed && (
          <p className="mt-2 border-t border-line/60 pt-2.5 text-sub leading-relaxed break-words whitespace-pre-wrap text-fg-muted">
            {card.back}
          </p>
        )}
      </div>

      {/* 操作区：显示答案 / 四档评价 */}
      {!s.revealed ? (
        <ToneButton
          variant="secondary"
          className="mt-2 w-full"
          onClick={() => revealAnswer(conversationId)}
        >
          显示答案
        </ToneButton>
      ) : (
        <>
          <div
            className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4"
            role="group"
            aria-label="评价这张卡"
          >
            {GRADES.map((g) => (
              <ToneButton
                key={g.grade}
                variant={g.variant}
                size="sm"
                className="h-auto py-1.5"
                onClick={() => rateCurrent(g.grade, conversationId)}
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
          <div className="mt-1.5 flex items-center justify-between gap-2 text-meta text-fg-faint">
            <span className="min-w-0 truncate">
              {s.feedback || "按实际回忆程度选择"}
            </span>
            <ToneButton
              variant="link"
              size="xs"
              onClick={() => skipCurrent(conversationId)}
            >
              跳过
            </ToneButton>
          </div>
        </>
      )}
    </ToneCard>
  );
}
