/**
 * 学习库（AI 的后台数据）
 * ------------------------------------------------------------------
 * 学习的主舞台在对话里：课件、练习、复习都以卡片实时出现。
 * 这个页面只做「数据管理 + 观察」，类似知识库：
 *   - 看科目进度、知识点、课件摘要、卡片数量与到期情况
 *   - 删除科目/知识点（级联清理复习卡）
 *   - 想继续学习 → 一键回到对话，由 AI 生成卡片
 * 这里不再生成课件、不再出题、不再跑复习：避免两套流程互相打架。
 */
import { useMemo, useState } from "react";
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
    <div className="mt-2">
      <div className="flex items-center justify-between gap-2 text-[10px] text-fg-muted">
        <span className="tabular-nums">卡片 {cards.length} 张</span>
        <label className="cursor-pointer underline-offset-2 transition hover:text-fg hover:underline">
          导入 JSON
          <input
            type="file"
            accept=".json,application/json"
            onChange={onImport}
            className="hidden"
          />
        </label>
      </div>

      {cards.length > 0 && (
        <ul className="mt-1 space-y-1">
          {cards.map((c) => (
            <li
              key={c.id}
              className="rounded-[6px] border border-line/70 bg-surface px-2 py-1.5"
            >
              {editing?.id === c.id ? (
                <div>
                  <input
                    value={editing.front}
                    onChange={(e) =>
                      setEditing({ ...editing, front: e.target.value })
                    }
                    className="w-full bg-transparent text-[11.5px] font-medium text-fg outline-none"
                  />
                  <textarea
                    value={editing.back}
                    onChange={(e) =>
                      setEditing({ ...editing, back: e.target.value })
                    }
                    rows={2}
                    className="mt-1 w-full resize-none bg-transparent text-[11px] leading-relaxed text-fg-muted outline-none"
                  />
                  <div className="mt-1 flex justify-end gap-2 text-[10px]">
                    <button
                      onClick={() => setEditing(null)}
                      className="cursor-pointer text-fg-muted transition hover:text-fg"
                    >
                      取消
                    </button>
                    <button
                      onClick={saveEdit}
                      className="cursor-pointer rounded-control border border-line px-2 py-0.5 text-fg transition hover:bg-sunken"
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] leading-relaxed text-fg">
                      {c.front}
                    </p>
                    <p className="line-clamp-2 text-[10.5px] leading-relaxed text-fg-muted">
                      {c.back}
                    </p>
                    <p className="mt-0.5 text-[9px] tabular-nums text-fg-muted">
                      复习 {c.reps} 次
                      {c.lapses ? ` · 遗忘 ${c.lapses}` : ""} ·{" "}
                      {c.due <= Date.now() ? "待复习" : "已排期"}
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      setEditing({ id: c.id, front: c.front, back: c.back })
                    }
                    className="shrink-0 cursor-pointer px-1 text-[10px] text-fg-muted transition hover:text-fg"
                  >
                    改
                  </button>
                  <button
                    onClick={() => setDeleting(c)}
                    aria-label="删除卡片"
                    title="删除卡片"
                    className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-[6px] text-fg-muted transition hover:bg-danger/10 hover:text-danger"
                  >
                    <TrashIcon className="h-3 w-3" />
                  </button>
                </div>
              )}
            </li>
          ))}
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* 顶栏 */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-6">
        <div className="min-w-0">
          <h1 className="text-base font-semibold text-fg">学习库</h1>
          <p className="mt-0.5 truncate text-[11px] text-fg-muted">
            科目 · 知识点 · 卡片（课件与练习在对话里生成）
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-fg-muted">
          <div className="flex rounded-control border border-line p-0.5">
            {(
              [
                { id: "data", label: "数据" },
                { id: "review", label: "复习" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  setMode(m.id);
                  if (m.id === "data") setReview(null);
                }}
                className={
                  "cursor-pointer rounded-[5px] px-2 py-0.5 transition " +
                  (mode === m.id
                    ? "bg-sunken text-fg"
                    : "text-fg-muted hover:text-fg")
                }
              >
                {m.label}
              </button>
            ))}
          </div>
          <span>{stats.total} 张卡</span>
          {dueAll > 0 && <span className="text-accent">{dueAll} 待复习</span>}
          <button
            onClick={() => onAsk("今天要复习什么")}
            className="cursor-pointer rounded-control border border-line px-2 py-1 text-[11px] text-fg-muted transition hover:bg-sunken hover:text-fg"
          >
            在对话里复习
          </button>
        </div>
      </div>

      {mode === "review" ? (
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto w-full max-w-2xl">
            {review ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="min-w-0 truncate text-base font-semibold text-fg">
                    {review.title}
                  </h2>
                  <button
                    onClick={() => {
                      setReview(null);
                      refresh();
                    }}
                    className="shrink-0 cursor-pointer text-[11px] text-fg-muted transition hover:text-fg"
                  >
                    返回牌组
                  </button>
                </div>
                <p className="mt-0.5 text-[11px] tabular-nums text-fg-muted">
                  本轮 {review.cards.length} 张 · 评分即时保存，退出后重进会从剩余到期卡继续
                </p>
                <div className="mt-3">
                  <ReviewSession
                    cards={review.cards}
                    onExit={() => {
                      setReview(null);
                      refresh();
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                <h2 className="text-base font-semibold text-fg">复习</h2>
                <p className="mt-0.5 text-[11px] text-fg-muted">
                  选一个牌组开始；评分会写进复习记录并安排下次到期。
                </p>
                <ul className="mt-3 divide-y divide-line/60">
                  <li>
                    <button
                      onClick={() => startReview()}
                      className="flex w-full cursor-pointer items-center gap-2 px-1 py-2.5 text-left transition hover:bg-sunken"
                    >
                      <span className="min-w-0 flex-1 truncate text-xs text-fg">
                        全部科目
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-fg-muted">
                        {dueAll} 待复习
                      </span>
                    </button>
                  </li>
                  {subjects.map((s) => {
                    const due = dueCards(s.id).length;
                    return (
                      <li key={s.id}>
                        <button
                          disabled={!due}
                          onClick={() => startReview(s.id, s.name)}
                          className="flex w-full cursor-pointer items-center gap-2 px-1 py-2.5 text-left transition hover:bg-sunken disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                        >
                          <span className="min-w-0 flex-1 truncate text-xs text-fg">
                            {s.name}
                          </span>
                          <span className="shrink-0 text-[10px] tabular-nums text-fg-muted">
                            {due ? `${due} 待复习` : "无到期"} ·{" "}
                            {srsStats(s.id).total} 卡
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {!subjects.length && (
                  <p className="mt-4 text-[11px] leading-relaxed text-fg-muted">
                    还没有牌组。先在对话里学一会儿，AI 会把练习卡存进对应科目。
                  </p>
                )}
              </>
            )}
          </div>
        </main>
      ) : (
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* 科目 */}
        <aside className="shrink-0 overflow-y-auto border-b border-line p-2.5 lg:w-52 lg:border-b-0 lg:border-r">
          {subjects.length === 0 ? (
            <p className="px-1 py-3 text-[11px] leading-relaxed text-fg-muted">
              还没有内容。回到对话说「我想学线性代数」，AI
              会建科目、排路线并生成课件卡片。
            </p>
          ) : (
            <div className="space-y-0.5">
              {subjects.map((s) => {
                const p = subjectProgress(s);
                const due = dueCards(s.id).length;
                const on = subject?.id === s.id;
                return (
                  <div key={s.id} className="group relative">
                    <button
                      onClick={() => {
                        setSubjectId(s.id);
                        setOpenNodeId(undefined);
                      }}
                      className={
                        "w-full cursor-pointer rounded-[7px] px-2 py-1.5 pr-8 text-left transition " +
                        (on
                          ? "bg-sunken text-fg"
                          : "text-fg-muted hover:bg-sunken hover:text-fg")
                      }
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs">{s.name}</span>
                        <span className="shrink-0 text-[10px] tabular-nums opacity-70">
                          {p.done}/{p.total}
                        </span>
                      </span>
                      {due > 0 && (
                        <span className="mt-0.5 block text-[9px] text-accent">
                          {due} 张待复习
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() => askDeleteSubject(s)}
                      aria-label={`删除科目 ${s.name}`}
                      title="删除科目"
                      className="absolute right-1 top-1.5 grid h-6 w-6 cursor-pointer place-items-center rounded-[6px] text-fg-muted opacity-0 transition hover:bg-danger/10 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <TrashIcon className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* 科目详情 */}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {!subject ? (
            <div className="grid h-full place-items-center text-center">
              <div className="max-w-sm">
                <p className="text-xs leading-relaxed text-fg-muted">
                  学习库是 AI 的后台：它读取这里的大纲与进度，把课件、练习、复习
                  做成对话卡片。先回对话里说一句「我想学…」。
                </p>
                <button
                  onClick={() => onAsk("我想学线性代数")}
                  className="mt-3 cursor-pointer rounded-control border border-line px-2.5 py-1 text-[11px] text-fg-muted transition hover:bg-sunken hover:text-fg"
                >
                  让 AI 建一个科目
                </button>
              </div>
            </div>
          ) : (
            <div className="mx-auto w-full max-w-2xl">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-fg">
                    {subject.name}
                  </h2>
                  {subject.goal && (
                    <p className="mt-0.5 text-[11px] text-fg-muted">
                      {subject.goal}
                    </p>
                  )}
                  <p className="mt-1 text-[11px] tabular-nums text-fg-muted">
                    {progress?.done}/{progress?.total} 完成 ·{" "}
                    {srsStats(subject.id).total} 张卡 ·{" "}
                    {dueCards(subject.id).length} 待复习
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() =>
                      onAsk(
                        progress?.current
                          ? `讲课件：${subject.name} / ${progress.current.title}`
                          : `继续学：${subject.name}`,
                      )
                    }
                    className="cursor-pointer rounded-control border border-line px-2 py-1 text-[11px] text-fg-muted transition hover:bg-sunken hover:text-fg"
                  >
                    {progress?.current
                      ? `学「${progress.current.title}」`
                      : "继续学"}
                  </button>
                  <button
                    onClick={() => exportDeck(subject)}
                    className="cursor-pointer rounded-control border border-line px-2 py-1 text-[11px] text-fg-muted transition hover:bg-sunken hover:text-fg"
                  >
                    导出卡片
                  </button>
                  <button
                    onClick={() => askDeleteSubject(subject)}
                    className="cursor-pointer rounded-control px-2 py-1 text-[11px] text-danger transition hover:bg-danger/10"
                  >
                    删除
                  </button>
                </div>
              </div>

              <ul className="mt-3 divide-y divide-line/60">
                {subject.nodes.map((n, i) => {
                  const nCards = cardsForNode(n.id);
                  const nDue = nCards.filter((c) => c.due <= Date.now()).length;
                  const open = openNodeId === n.id;
                  return (
                    <li key={n.id} className="group">
                      <div className="relative">
                        <button
                          onClick={() => setOpenNodeId(open ? undefined : n.id)}
                          className="flex w-full cursor-pointer items-center gap-2 px-1 py-2 pr-20 text-left transition hover:bg-sunken"
                        >
                          <span className="w-5 shrink-0 text-center text-[10px] text-fg-muted">
                            {n.status === "done" ? "✓" : i + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-fg">
                            {n.title}
                          </span>
                          <span className="shrink-0 text-[10px] tabular-nums text-fg-muted">
                            {NODE_TYPE_LABEL[n.type]}
                            {n.content ? " · 课件" : ""}
                            {nCards.length ? ` · ${nCards.length} 卡` : ""}
                            {nDue ? ` · ${nDue} 待复习` : ""}
                          </span>
                        </button>
                        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            onClick={() =>
                              onAsk(`讲课件：${subject.name} / ${n.title}`)
                            }
                            title="让 AI 讲这节"
                            className="cursor-pointer rounded-[6px] px-1.5 py-1 text-[10px] text-fg-muted transition hover:bg-sunken hover:text-fg"
                          >
                            学
                          </button>
                          <button
                            onClick={() =>
                              setConfirm({
                                title: `删除知识点「${n.title}」？`,
                                message: "课件与该知识点的复习卡会一起删除。",
                                onConfirm: () => {
                                  removeNode(subject.id, n.id);
                                  removeCardsForNode(n.id);
                                  setConfirm(null);
                                  refresh();
                                  toast("已删除知识点");
                                },
                              })
                            }
                            aria-label={`删除知识点 ${n.title}`}
                            title="删除知识点"
                            className="grid h-6 w-6 cursor-pointer place-items-center rounded-[6px] text-fg-muted transition hover:bg-danger/10 hover:text-danger"
                          >
                            <TrashIcon className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {open && (
                        <div className="mb-2 ml-7 mr-1 rounded-control border border-line/70 bg-sunken/40 px-3 py-2">
                          {n.content ? (
                            <p className="line-clamp-4 text-[11px] leading-relaxed whitespace-pre-wrap text-fg-muted">
                              {n.content
                                .replace(/[#*`>]/g, "")
                                .slice(0, 400)}
                            </p>
                          ) : (
                            <p className="text-[11px] text-fg-muted">
                              还没有课件，点「学」让 AI 生成。
                            </p>
                          )}
                          <NodeCards
                            subjectId={subject.id}
                            node={n}
                            cards={nCards}
                            onChanged={refresh}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
                {subject.nodes.length === 0 && (
                  <li className="px-1 py-6 text-center text-[11px] text-fg-muted">
                    还没有知识点。对 AI 说「给「{subject.name}」加几个知识点」。
                  </li>
                )}
              </ul>

              <p className="mt-4 text-[10px] leading-relaxed text-fg-muted">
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
