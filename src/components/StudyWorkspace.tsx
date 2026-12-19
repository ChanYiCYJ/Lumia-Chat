/**
 * 学习库（AI 的后台数据）
 * ------------------------------------------------------------------
 * 学习的主舞台在对话里：课件、练习、复习都以卡片实时出现。
 * 这个页面只做「数据管理 + 观察」，类似知识库：
 *   - 看科目进度、知识点、课件摘要、卡片数量与到期情况
 *   - 删除科目/知识点（级联清理复习卡）
 *   - 想继续学习 → 一键回到对话，由 AI 生成卡片
 * 这里不再生成课件、不再出题、不再跑复习：避免两套流程互相打架。
 * 视觉：Tone 工作台 —— 页头 + 细分隔线分区，列表用字号/间距表达层级，不做卡片套卡片。
 */
import { useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  NODE_TYPE_LABEL,
  loadSubjects,
  removeNode,
  removeSubject,
  subjectProgress,
} from "../lib/study";
import type { StudyNode, StudySubject } from "../lib/study";
import {
  addCards,
  cardsForNode,
  dueCards,
  exportCards,
  parseCardsImport,
  removeCard,
  removeCardsForNode,
  removeCardsForSubject,
  srsStats,
  updateCard,
} from "../lib/srs";
import type { StudyCard } from "../lib/srs";
import { useToast } from "../lib/toast";
import { ConfirmDialog } from "./ConfirmDialog";
import { ReviewSession } from "./ReviewSession";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneEmptyState,
  ToneInput,
  TonePageHeader,
  ToneSegmented,
  ToneSection,
  ToneTextarea,
} from "./tone";

function TrashIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" />
    </svg>
  );
}

/** 知识点的卡片管理：查看、改题面/答案、删除、导入 JSON */
function NodeCards({
  subjectId,
  node,
  cards,
  onChanged,
}: {
  subjectId: string;
  node: StudyNode;
  cards: StudyCard[];
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{
    id: string;
    front: string;
    back: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<StudyCard | null>(null);

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const pairs = parseCardsImport(await file.text());
    if (!pairs) {
      toast("无法解析：不是卡片 JSON");
      return;
    }
    if (!pairs.length) {
      toast("文件里没有可导入的卡片");
      return;
    }
    const added = addCards(subjectId, node.id, pairs, Date.now(), {
      type: "manual",
    });
    toast(
      added
        ? `导入 ${added} 张${added < pairs.length ? `，跳过 ${pairs.length - added} 张重复` : ""}`
        : "全部重复，没有新增",
    );
    onChanged();
  };

  const saveEdit = () => {
    if (!editing) return;
    const updated = updateCard(editing.id, {
      front: editing.front,
      back: editing.back,
    });
    if (!updated) {
      toast("保存失败：题目为空或与已有卡片重复");
      return;
    }
    setEditing(null);
    onChanged();
  };

  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta tabular-nums text-fg-faint">
          卡片 {cards.length} 张
        </span>
        <ToneButton
          variant="link"
          size="xs"
          onClick={() => fileRef.current?.click()}
        >
          导入 JSON
        </ToneButton>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          onChange={onImport}
          className="hidden"
        />
      </div>

      {cards.length > 0 && (
        <ul className="mt-1">
          {cards.map((c) => {
            const isDue = c.due <= Date.now();
            return (
              <li
                key={c.id}
                className="border-t border-line/60 py-2 first:border-t-0 first:pt-0"
              >
                {editing?.id === c.id ? (
                  <div className="flex flex-col gap-1.5">
                    <ToneInput
                      size="sm"
                      aria-label="题面"
                      value={editing.front}
                      onChange={(e) =>
                        setEditing({ ...editing, front: e.target.value })
                      }
                    />
                    <ToneTextarea
                      aria-label="答案"
                      rows={2}
                      value={editing.back}
                      onChange={(e) =>
                        setEditing({ ...editing, back: e.target.value })
                      }
                      className="min-h-0 py-1.5 text-sub"
                    />
                    <div className="flex justify-end gap-1.5">
                      <ToneButton
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditing(null)}
                      >
                        取消
                      </ToneButton>
                      <ToneButton
                        variant="primary"
                        size="xs"
                        onClick={saveEdit}
                      >
                        保存
                      </ToneButton>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-sub leading-relaxed break-words text-fg">
                        {c.front}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-meta leading-relaxed break-words text-fg-muted">
                        {c.back}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta tabular-nums text-fg-faint">
                        <span>
                          复习 {c.reps} 次
                          {c.lapses ? ` · 遗忘 ${c.lapses}` : ""}
                        </span>
                        <ToneBadge tone={isDue ? "warning" : "neutral"}>
                          {isDue ? "待复习" : "已排期"}
                        </ToneBadge>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <ToneButton
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          setEditing({
                            id: c.id,
                            front: c.front,
                            back: c.back,
                          })
                        }
                      >
                        改
                      </ToneButton>
                      <ToneButton
                        variant="ghost"
                        size="icon-sm"
                        aria-label="删除卡片"
                        title="删除卡片"
                        className="text-fg-faint hover:text-danger"
                        onClick={() => setDeleting(c)}
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </ToneButton>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={!!deleting}
        title="删除这张卡片？"
        message={deleting ? deleting.front : undefined}
        confirmText="删除"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) {
            removeCard(deleting.id);
            toast("已删除卡片");
            onChanged();
          }
          setDeleting(null);
        }}
      />
    </div>
  );
}

export function StudyWorkspace({
  onAsk,
  focusSubjectId,
}: {
  /** 回到对话并发送一条消息（继续学习 / 讲这节 / 复习） */
  onAsk: (text: string) => void;
  focusSubjectId?: string;
}) {
  const { toast } = useToast();
  const [version, setVersion] = useState(0);
  const [subjectId, setSubjectId] = useState(focusSubjectId);
  const [openNodeId, setOpenNodeId] = useState<string>();
  /** 独立复习页：牌组列表 → 本轮队列（队列只是快照，真状态在 SRS 存储里） */
  const [mode, setMode] = useState<"data" | "review">("data");
  const [review, setReview] = useState<{
    title: string;
    cards: StudyCard[];
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    message?: string;
    onConfirm: () => void;
  } | null>(null);

  const subjects = useMemo(() => loadSubjects(), [version]);
  const subject =
    (subjectId ? subjects.find((s) => s.id === subjectId) : undefined) ||
    subjects[0];
  const progress = subject ? subjectProgress(subject) : null;
  const stats = srsStats();
  const dueAll = dueCards().length;
  const subjectDue = subject ? dueCards(subject.id).length : 0;
  const subjectTotal = subject ? srsStats(subject.id).total : 0;
  const refresh = () => setVersion((v) => v + 1);

  /** 开始一轮复习：进入时取一次到期队列，评分落库后由存储决定下次到期 */
  const startReview = (deckId?: string, title = "全部科目") => {
    const cards = dueCards(deckId);
    if (!cards.length) {
      toast("今天没有到期卡片");
      return;
    }
    setReview({ title, cards });
  };

  const askDeleteSubject = (s: StudySubject) =>
    setConfirm({
      title: `删除科目「${s.name}」？`,
      message: `${s.nodes.length} 个知识点及其复习卡会一起删除，无法恢复。`,
      onConfirm: () => {
        removeSubject(s.id);
        removeCardsForSubject(s.id);
        setConfirm(null);
        setSubjectId(undefined);
        setOpenNodeId(undefined);
        refresh();
        toast("已删除科目");
      },
    });

  /** 导出该科目卡片为 JSON（用于备份/迁移；id 与调度状态不随文件迁移） */
  const exportDeck = (s: StudySubject) => {
    const payload = exportCards(s.id);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lumia-cards-${s.name}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`已导出 ${payload.cards.length} 张卡片`);
  };

  const decks = [
    { id: undefined as string | undefined, name: "全部科目", due: dueAll, total: stats.total },
    ...subjects.map((s) => ({
      id: s.id as string | undefined,
      name: s.name,
      due: dueCards(s.id).length,
      total: srsStats(s.id).total,
    })),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* 页头：标题 + 一句说明 + 视图切换 + 唯一主操作 */}
      <div className="shrink-0 border-b border-line px-4 pt-5 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <TonePageHeader
            title="学习库"
            description="课件、练习与复习卡都在对话里生成；这里只管理科目、知识点与复习调度。"
            actions={
              <>
                <ToneSegmented
                  value={mode}
                  label="学习库视图"
                  options={[
                    { value: "data" as const, label: "数据" },
                    { value: "review" as const, label: "复习" },
                  ]}
                  onChange={(m) => {
                    setMode(m);
                    if (m === "data") setReview(null);
                  }}
                />
                <ToneButton
                  variant="primary"
                  size="sm"
                  onClick={() => onAsk("今天要复习什么")}
                >
                  在对话里复习
                </ToneButton>
              </>
            }
          />
          <div className="flex flex-wrap items-center gap-1.5 pb-3">
            <ToneBadge tone="neutral">{stats.total} 张卡</ToneBadge>
            <ToneBadge tone={dueAll ? "warning" : "neutral"}>
              {dueAll ? `${dueAll} 张待复习` : "今天没有到期"}
            </ToneBadge>
          </div>
        </div>
      </div>

      {mode === "review" ? (
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto w-full max-w-2xl">
            {review ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-title-sm font-semibold text-fg">
                      {review.title}
                    </h2>
                    <p className="mt-1 text-meta text-fg-faint">
                      本轮 {review.cards.length} 张 · 评分即时保存，退出后重进会从剩余到期卡继续
                    </p>
                  </div>
                  <ToneButton
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setReview(null);
                      refresh();
                    }}
                  >
                    返回牌组
                  </ToneButton>
                </div>
                <ReviewSession
                  cards={review.cards}
                  onExit={() => {
                    setReview(null);
                    refresh();
                  }}
                />
              </div>
            ) : (
              <ToneSection
                title="选择牌组"
                description="评分会写进复习记录并安排下次到期。"
              >
                <div className="flex flex-col gap-2">
                  {decks.map((d) => (
                    <ToneCard
                      key={d.id ?? "all"}
                      radius="md"
                      className="px-3.5 py-3"
                    >
                      <div className="flex items-center gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-body font-semibold text-fg">
                            {d.name}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-meta tabular-nums text-fg-faint">
                            <span>{d.total} 张卡</span>
                            <ToneBadge tone={d.due ? "warning" : "neutral"}>
                              {d.due ? `${d.due} 到期` : "无到期"}
                            </ToneBadge>
                          </p>
                        </div>
                        <ToneButton
                          variant="secondary"
                          size="sm"
                          disabled={!d.due}
                          onClick={() => startReview(d.id, d.name)}
                        >
                          开始
                        </ToneButton>
                      </div>
                    </ToneCard>
                  ))}
                </div>
                {!subjects.length && (
                  <p className="m-0 text-meta leading-relaxed text-fg-faint">
                    还没有牌组。先在对话里学一会儿，AI
                    会把练习卡存进对应科目。
                  </p>
                )}
              </ToneSection>
            )}
          </div>
        </main>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* 科目：仅在有科目时出现，空态直接给主区一个明确入口 */}
          {subjects.length > 0 && (
            <aside className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-line px-3 py-3 sm:px-6 lg:max-h-none lg:w-60 lg:border-b-0 lg:border-r lg:px-3">
              <p className="m-0 px-2 text-meta font-medium text-fg-faint">科目</p>
              <nav
                className="mt-1.5 flex flex-col gap-0.5"
                aria-label="科目列表"
              >
                {subjects.map((s) => {
                  const p = subjectProgress(s);
                  const due = dueCards(s.id).length;
                  const on = subject?.id === s.id;
                  return (
                    <div key={s.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => {
                          setSubjectId(s.id);
                          setOpenNodeId(undefined);
                        }}
                        className={
                          "flex w-full cursor-pointer items-center gap-2 rounded-[var(--tone-radius-md)] px-2 py-1.5 pr-8 text-left transition " +
                          (on
                            ? "bg-sunken text-fg"
                            : "text-fg-muted hover:bg-sunken/60 hover:text-fg")
                        }
                      >
                        <span
                          className={
                            "min-w-0 flex-1 truncate text-sub " +
                            (on ? "font-medium" : "")
                          }
                        >
                          {s.name}
                        </span>
                        {due > 0 && (
                          <ToneBadge tone="warning">{due}</ToneBadge>
                        )}
                        <span className="shrink-0 text-meta tabular-nums text-fg-faint">
                          {p.done}/{p.total}
                        </span>
                      </button>
                      <ToneButton
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => askDeleteSubject(s)}
                        aria-label={`删除科目 ${s.name}`}
                        title="删除科目"
                        className="absolute top-1/2 right-0.5 -translate-y-1/2 text-fg-faint opacity-100 hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </ToneButton>
                    </div>
                  );
                })}
              </nav>
            </aside>
          )}

          {/* 科目详情 */}
          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            {!subject ? (
              <div className="grid h-full place-items-center">
                <ToneEmptyState
                  title="还没有科目"
                  description="课件、练习与复习卡都在对话里生成，这里只保留大纲与进度。"
                  actions={
                    <ToneButton
                      variant="primary"
                      onClick={() => onAsk("我想学线性代数")}
                    >
                      让 AI 建一个科目
                    </ToneButton>
                  }
                />
              </div>
            ) : (
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="truncate text-title-sm font-semibold text-fg">
                      {subject.name}
                    </h2>
                    {subject.goal && (
                      <p className="mt-1 break-words text-sub text-fg-muted">
                        {subject.goal}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <ToneBadge tone="success">
                        {progress?.done}/{progress?.total} 完成
                      </ToneBadge>
                      <ToneBadge tone="neutral">{subjectTotal} 张卡</ToneBadge>
                      <ToneBadge tone={subjectDue ? "warning" : "neutral"}>
                        {subjectDue ? `${subjectDue} 待复习` : "无到期"}
                      </ToneBadge>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <ToneButton
                      variant="secondary"
                      size="sm"
                      className="max-w-full"
                      onClick={() =>
                        onAsk(
                          progress?.current
                            ? `讲课件：${subject.name} / ${progress.current.title}`
                            : `继续学：${subject.name}`,
                        )
                      }
                    >
                      <span className="min-w-0 truncate">
                        {progress?.current
                          ? `学「${progress.current.title}」`
                          : "继续学"}
                      </span>
                    </ToneButton>
                    <ToneButton
                      variant="ghost"
                      size="sm"
                      onClick={() => exportDeck(subject)}
                    >
                      导出卡片
                    </ToneButton>
                    <ToneButton
                      variant="ghost"
                      size="sm"
                      className="text-danger"
                      onClick={() => askDeleteSubject(subject)}
                    >
                      删除
                    </ToneButton>
                  </div>
                </div>

                <ToneSection
                  title="知识点"
                  description={
                    subject.nodes.length
                      ? `${subject.nodes.length} 个知识点，点一行展开课件与卡片`
                      : undefined
                  }
                >
                  <ul className="divide-y divide-line/60">
                    {subject.nodes.map((n, i) => {
                      const nCards = cardsForNode(n.id);
                      const nDue = nCards.filter(
                        (c) => c.due <= Date.now(),
                      ).length;
                      const open = openNodeId === n.id;
                      return (
                        <li key={n.id} className="group">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setOpenNodeId(open ? undefined : n.id)
                              }
                              aria-expanded={open}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[var(--tone-radius-md)] px-2 py-2 text-left transition hover:bg-sunken/60"
                            >
                              <span
                                className={
                                  "grid h-5 w-5 shrink-0 place-items-center rounded-full border text-meta tabular-nums " +
                                  (n.status === "done"
                                    ? "border-line text-success"
                                    : "border-line text-fg-faint")
                                }
                              >
                                {n.status === "done" ? "✓" : i + 1}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-sub text-fg">
                                {n.title}
                              </span>
                              <span className="hidden shrink-0 text-meta text-fg-faint sm:inline">
                                {NODE_TYPE_LABEL[n.type]}
                                {n.content ? " · 课件" : ""}
                                {nCards.length ? ` · ${nCards.length} 卡` : ""}
                              </span>
                              {nDue > 0 && (
                                <ToneBadge tone="warning">{nDue}</ToneBadge>
                              )}
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5 sm:opacity-0 sm:transition sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                              <ToneButton
                                variant="ghost"
                                size="xs"
                                title="让 AI 讲这节"
                                onClick={() =>
                                  onAsk(`讲课件：${subject.name} / ${n.title}`)
                                }
                              >
                                学
                              </ToneButton>
                              <ToneButton
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`删除知识点 ${n.title}`}
                                title="删除知识点"
                                className="text-fg-faint hover:text-danger"
                                onClick={() =>
                                  setConfirm({
                                    title: `删除知识点「${n.title}」？`,
                                    message:
                                      "课件与该知识点的复习卡会一起删除。",
                                    onConfirm: () => {
                                      removeNode(subject.id, n.id);
                                      removeCardsForNode(n.id);
                                      setConfirm(null);
                                      refresh();
                                      toast("已删除知识点");
                                    },
                                  })
                                }
                              >
                                <TrashIcon className="h-3.5 w-3.5" />
                              </ToneButton>
                            </div>
                          </div>
                          {open && (
                            <div className="mb-2 pl-2">
                              <ToneCard
                                variant="subtle"
                                radius="md"
                                className="px-3 py-2.5"
                              >
                                {n.content ? (
                                  <p className="line-clamp-4 text-sub leading-relaxed whitespace-pre-wrap break-words text-fg-muted">
                                    {n.content
                                      .replace(/[#*`>]/g, "")
                                      .slice(0, 400)}
                                  </p>
                                ) : (
                                  <p className="text-sub text-fg-muted">
                                    还没有课件，点「学」让 AI 生成。
                                  </p>
                                )}
                                <NodeCards
                                  subjectId={subject.id}
                                  node={n}
                                  cards={nCards}
                                  onChanged={refresh}
                                />
                              </ToneCard>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {subject.nodes.length === 0 && (
                    <ToneEmptyState
                      compact
                      title="还没有知识点"
                      description={`对 AI 说「给「${subject.name}」加几个知识点」。`}
                    />
                  )}
                </ToneSection>

                <p className="m-0 text-meta leading-relaxed text-fg-faint">
                  数据页只管理内容；要连续刷题切到「复习」，课件与出题仍在对话卡片里完成。
                </p>
              </div>
            )}
          </main>
        </div>
      )}

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title || ""}
        message={confirm?.message}
        confirmText="删除"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm?.onConfirm()}
      />
    </div>
  );
}
