/**
 * Anki 式复习插件
 * ------------------------------------------------------------------
 * 到期队列、建卡，以及学习会话的编排工具：
 *   - 数据与调度仍然只由 srs.ts 负责（评分映射、间隔计算都在那里）
 *   - anki_start_session / anki_review_action 只操作用户可见的学习会话
 *   - Agent 不自行计算复习时间，普通聊天也不会自动评分
 */
import type { AgentPlugin, ToolContext } from "./types";
import { fail, ok } from "./shared";
import {
  cardsForNode,
  cardsForSubject,
  dueCards,
  frontKey,
  loadCards,
  reviewLogs,
  srsStats,
} from "../../srs";
import { resolveNode, resolveSubject } from "../../study";
import {
  currentLearningCard,
  endLearning,
  FEEDBACK_TEXT,
  learningBrief,
  pauseLearning,
  rateCurrent,
  revealAnswer,
  skipCurrent,
  startLearning,
} from "../../learning/session";

function requireSubject(key: string) {
  const s = resolveSubject(key);
  if (!s) fail(`没有找到科目：${key || "(空)"}`);
  return s as NonNullable<typeof s>;
}

const plugin: AgentPlugin = {
  id: "anki",
  name: "间隔重复复习",
  priority: 38,

  ui: {
    anki_due: { type: "复习" },
    anki_add_cards: { type: "复习" },
    anki_stats: { type: "复习" },
    anki_start_session: { type: "复习" },
    anki_review_action: { type: "复习" },
  },

  promptLines: () =>
    `- 【复习】用户问「今天要复习什么」：anki_due。到期卡片会直接在对话里显示，用户点评分即可完成复习。
- 用户问「学得怎么样 / 哪里薄弱 / 为什么总忘」：anki_stats，用它的留存率与最容易忘的卡片来解释，不要凭空猜。
- 普通练习优先 study_practice；只有用户明确要求补卡/整理记忆卡时才用 anki_add_cards：front 是具体问题（≤60 字），back 是可判断的答案（≤80 字），一次最多 10 张。
- anki_add_cards 只生成**草稿**，不会写库：草稿在对话卡片里由用户确认保存。说“已生成草稿，确认后进复习队列”，不要说“已添加”。
- 【背诵】用户说「陪我背这组 / 开始背诵」：先 anki_due 了解数量，再 anki_start_session（可带 subject/node），界面会进入专注背诵并弹出卡片。之后用户说「显示答案」→ anki_review_action(action=reveal)；说「忘了/模糊/认识/记住了/熟练」→ again/hard/good/easy；「下一张」→ next；「先不背了」→ pause；「结束」→ end。
- 只有在学习会话进行中、且用户明确表达评价时才能评分；解释单词、举例句时绝对不要调用评分，也不要自行计算复习时间。
- 不要凭空说“已经复习 / 已经记住”：真实评分只发生在 anki_review_action 或卡片按钮里，工具结果会返回当前进度。
`,

  tools: (ctx: ToolContext) => {
    // 背诵会话严格绑定触发它的聊天会话：后台任务写回原会话，不污染当前页面
    const conversationId = ctx?.sessionId;
    return [
    {
      name: "anki_due",
      label: "查看待复习",
      description: "列出到期复习卡数量与最近几张卡的题目。可按科目过滤。",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "科目名或 id（可选）" },
        },
        additionalProperties: false,
      },
      execute: async (_id, raw) => {
        const p = raw as { subject?: string };
        let sid: string | undefined;
        if (p.subject) {
          sid = requireSubject(String(p.subject)).id;
        }
        const stats = srsStats(sid);
        const due = dueCards(sid);
        if (!stats.total) {
          return ok("还没有复习卡。先说要学什么，课件卡里可以直接出题。");
        }
        const sample = due
          .slice(0, 5)
          .map((c) => `- ${c.front}`)
          .join("\n");
        return ok(
          `共 ${stats.total} 张卡：${stats.due} 张到期、${stats.fresh} 张新卡、${stats.mature} 张长期卡。${
            sample ? `\n到期示例：\n${sample}` : "\n今天没有到期卡片。"
          }`,
          { total: stats.total, due: stats.due, card: { kind: "review", subjectId: sid } },
        );
      },
    },
    {
      name: "anki_stats",
      label: "复习统计",
      description:
        "统计卡片总数/到期/新卡/长期卡，最近 7 天四档评分分布与留存率，并列出最容易忘的卡片。用于解释学习进度与薄弱点，可按科目过滤。",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "科目名或 id（可选）" },
        },
        additionalProperties: false,
      },
      execute: async (_id, raw) => {
        const p = raw as { subject?: string };
        let sid: string | undefined;
        if (p.subject) sid = requireSubject(String(p.subject)).id;
        const stats = srsStats(sid);
        if (!stats.total) {
          return ok("还没有复习卡，暂时没有可统计的复习记录。");
        }
        const cards = sid ? cardsForSubject(sid) : loadCards();
        const ids = new Set(cards.map((c) => c.id));
        const weekAgo = Date.now() - 7 * 86_400_000;
        const logs = reviewLogs().filter(
          (l) => l.at >= weekAgo && ids.has(l.cardId),
        );
        const count: Record<string, number> = {
          again: 0,
          hard: 0,
          good: 0,
          easy: 0,
        };
        logs.forEach((l) => {
          count[l.grade] = (count[l.grade] || 0) + 1;
        });
        const graded = logs.length;
        const retention = graded
          ? Math.round(((count.good + count.easy) / graded) * 100)
          : 0;
        const weak = [...cards]
          .filter(
            (c) => c.reps > 0 && (c.lapses > 0 || c.state === "relearning"),
          )
          .sort(
            (a, b) =>
              b.lapses - a.lapses ||
              (b.difficulty ?? 0) - (a.difficulty ?? 0),
          )
          .slice(0, 5);
        const lines = [
          `共 ${stats.total} 张：${stats.due} 张到期、${stats.fresh} 张新卡、${stats.mature} 张长期卡。`,
          graded
            ? `最近 7 天复习 ${graded} 次：忘记 ${count.again} / 模糊 ${count.hard} / 记住 ${count.good} / 简单 ${count.easy}，留存率 ${retention}%。`
            : "最近 7 天还没有复习记录。",
        ];
        if (weak.length) {
          lines.push(
            `最容易忘：\n${weak
              .map(
                (c) =>
                  `- ${c.front}（遗忘 ${c.lapses} 次，难度 ${(c.difficulty ?? 0).toFixed(1)}）`,
              )
              .join("\n")}`,
          );
        }
        return ok(lines.join("\n"), { total: stats.total, due: stats.due });
      },
    },
    {
      name: "anki_add_cards",
      label: "生成卡片草稿",
      description:
        "给某科目/知识点生成问答复习卡草稿（不直接写库，由用户在对话卡片里确认保存）。front 是问题，back 是简明答案；与已有题干重复的自动跳过。",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "科目名或 id" },
          node: { type: "string", description: "知识点标题或 id" },
          cards: {
            type: "array",
            items: {
              type: "object",
              properties: {
                front: { type: "string", description: "问题" },
                back: { type: "string", description: "答案" },
              },
              required: ["front", "back"],
            },
            description: "最多 10 张",
          },
        },
        required: ["subject", "node", "cards"],
        additionalProperties: false,
      },
      execute: async (_id, raw) => {
        const p = raw as {
          subject?: string;
          node?: string;
          cards?: { front?: string; back?: string }[];
        };
        const subject = requireSubject(String(p.subject || ""));
        const n = resolveNode(subject, String(p.node || ""));
        if (!n) fail(`「${subject.name}」里没有知识点：${p.node}`);
        const node = n as NonNullable<typeof n>;
        const pairs = (p.cards || [])
          .map((c) => ({
            front: String(c.front || "").trim(),
            back: String(c.back || "").trim(),
          }))
          .filter((c) => c.front.length >= 2 && c.back.length >= 1)
          .slice(0, 10);
        if (!pairs.length) fail("cards 不能为空（front/back 都要写）");
        // 草稿先跟已有卡片比对：重复的直接去掉，避免用户确认时才发现全是重复
        const existing = new Set(
          cardsForNode(node.id).map((c) => frontKey(c.front)),
        );
        const seen = new Set<string>();
        const fresh = pairs.filter((c) => {
          const key = frontKey(c.front);
          if (existing.has(key) || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const skipped = pairs.length - fresh.length;
        if (!fresh.length) {
          return ok(
            `这些题目在「${subject.name} / ${node.title}」里已经有了，没有新增。可以直接在卡片里复习。`,
            {
              card: {
                kind: "practice",
                subjectId: subject.id,
                nodeId: node.id,
              },
              skipped,
            },
          );
        }
        const total = cardsForNode(node.id).length;
        return ok(
          `已生成 ${fresh.length} 张卡片草稿${skipped ? `（跳过 ${skipped} 张重复）` : ""}，尚未写入复习队列（该知识点现有 ${total} 张）。请用户在卡片里确认保存或丢弃。`,
          {
            card: {
              kind: "draft",
              subjectId: subject.id,
              nodeId: node.id,
              draft: fresh,
            },
            skipped,
          },
        );
      },
    },
    {
      name: "anki_start_session",
      label: "开始背诵",
      description:
        "用户明确要开始背诵/复习卡片时调用：按科目或知识点创建学习会话并进入专注背诵。之后才能用 anki_review_action。",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "科目名或 id（可选）" },
          node: { type: "string", description: "知识点标题或 id（可选）" },
          limit: { type: "number", description: "本轮最多几张，默认 10" },
        },
        additionalProperties: false,
      },
      execute: async (_id, raw) => {
        const p = raw as { subject?: string; node?: string; limit?: number };
        const subject = p.subject
          ? requireSubject(String(p.subject))
          : undefined;
        const node =
          subject && p.node ? resolveNode(subject, String(p.node)) : undefined;
        if (p.node && !node)
          fail(`「${subject?.name || ""}」里没有知识点：${p.node}`);
        const pool = node ? cardsForNode(node.id) : dueCards(subject?.id);
        if (!pool.length) {
          fail(
            node
              ? `「${node.title}」还没有复习卡，先 study_practice 出题`
              : "今天没有到期卡片，可以先用 study_practice 出题",
          );
        }
        const limit = Math.min(
          20,
          Math.max(1, Math.round(Number(p.limit) || 10)),
        );
        const cards = pool.slice(0, limit);
        const title = subject
          ? `${subject.name}${node ? ` · ${node.title}` : ""}`
          : "全部到期卡片";
        if (
          !startLearning({
            cards,
            title,
            subjectId: subject?.id,
            nodeId: node?.id,
            conversationId,
          })
        )
          fail("没有可背诵的卡片");
        return ok(
          `开始背诵「${title}」，共 ${cards.length} 张。第 1 张：${cards[0].front}\n请用户先回忆，需要时再显示答案。`,
          { count: cards.length, subjectId: subject?.id, nodeId: node?.id },
        );
      },
    },
    {
      name: "anki_review_action",
      label: "背诵操作",
      description:
        "学习会话进行中：reveal 显示答案；again/hard/good/easy 提交评价；next 跳过；pause 暂停；end 结束。只能在背诵会话中使用，普通聊天禁止评分。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "reveal",
              "again",
              "hard",
              "good",
              "easy",
              "next",
              "pause",
              "end",
            ],
            description: "要执行的学习动作",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (_id, raw) => {
        const p = raw as { action?: string };
        const action = String(p.action || "");
        if (
          ![
            "reveal",
            "again",
            "hard",
            "good",
            "easy",
            "next",
            "pause",
            "end",
          ].includes(action)
        )
          fail(`未知的学习动作：${action || "(空)"}`);
        if (action === "reveal") {
          if (!revealAnswer(conversationId)) fail("当前没有可显示答案的卡片");
          const c = currentLearningCard(conversationId);
          return ok(`答案：${c?.back || ""}\n${learningBrief(conversationId)}`, {
            revealed: true,
          });
        }
        if (action === "next") {
          const r = skipCurrent(conversationId);
          if (!r.ok) fail(r.error || "无法切换下一张");
          return ok(
            r.completed
              ? `本轮已完成。${learningBrief(conversationId)}`
              : `下一张：${r.next?.front || ""}\n${learningBrief(conversationId)}`,
            { completed: !!r.completed },
          );
        }
        if (action === "pause") {
          pauseLearning(conversationId);
          return ok(`已暂停，进度保留。${learningBrief(conversationId)}`, {
            paused: true,
          });
        }
        if (action === "end") {
          endLearning(conversationId);
          return ok("已结束本轮学习，复习记录已保存。", { ended: true });
        }
        const grade = action as "again" | "hard" | "good" | "easy";
        const r = rateCurrent(grade, conversationId);
        if (!r.ok) fail(r.error || "评分失败");
        return ok(
          `${FEEDBACK_TEXT[grade]}${
            r.completed ? "本轮已完成。" : `下一张：${r.next?.front || ""}`
          }\n${learningBrief(conversationId)}`,
          { grade, completed: !!r.completed },
        );
      },
    },
    ];
  },
};

export default plugin;
