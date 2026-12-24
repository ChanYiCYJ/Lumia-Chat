/**
 * 学习 / 复习统一工具插件
 * ------------------------------------------------------------------
 * 把「学习库检索、资料阅读、练习生成、进度更新」与「Anki 卡片/复习」暴露成
 * 一组稳定工具名，供 Chat 与 Agent 共用。所有读写都落到原有存储：
 *   - 学习库：study.ts（kimo_study_v1）
 *   - 复习卡与复习记录：srs.ts（kimo_study_cards_v1 / kimo_srs_reviews_v1）
 * 不新增任何数据表，也不复制调度算法。
 */
import type { AgentPlugin, ToolContext } from "./types";
import { fail, ok } from "./shared";
import {
  loadSubjects,
  resolveNode,
  resolveSubject,
  subjectProgress,
  updateNode,
  QUIZ_SYSTEM,
  quizPrompt,
  type StudyNodeStatus,
  type StudySubject,
} from "../../study";
import {
  addCards,
  cardsForSubject,
  dueCards,
  frontKey,
  gradeCard,
  loadCards,
  reviewLogs,
  srsStats,
  type Grade,
} from "../../srs";
import { loadKbEntries } from "../../kb";

const WRITE_TOOLS = new Set(["save_anki_cards", "update_learning_progress"]);

function requireSubject(key: string): StudySubject {
  const subject = resolveSubject(key);
  if (!subject) fail(`没有找到科目：${key || "(空)"}。可先用 study_add_subject 创建。`);
  return subject as StudySubject;
}

function snippet(text: string, max = 120): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max) + "…" : clean;
}

/** 简易相关度：查询词命中标题/正文的次数，避免引入检索依赖 */
function scoreText(text: string, terms: string[]): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  return terms.reduce(
    (sum, term) => (term && lower.includes(term) ? sum + 1 : sum),
    0,
  );
}

function termsOf(query: string): string[] {
  return (query || "")
    .toLowerCase()
    .split(/[\s,，。;；、]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const plugin: AgentPlugin = {
  id: "learning",
  name: "学习库与统一复习",
  priority: 39,

  ui: {
    search_learning_material: { type: "学习" },
    read_learning_material: { type: "学习" },
    generate_quiz: { type: "学习" },
    get_learning_progress: { type: "学习" },
    update_learning_progress: { type: "学习" },
    create_anki_cards: { type: "复习" },
    save_anki_cards: { type: "复习" },
    search_anki_cards: { type: "复习" },
    review_anki_card: { type: "复习" },
    get_anki_statistics: { type: "复习" },
  },

  guard: (ctx: ToolContext, toolName?: string) => {
    if (
      ctx.permission === "read" &&
      toolName &&
      WRITE_TOOLS.has(toolName)
    ) {
      return "当前为只读权限：保存卡片 / 更新进度已被禁用。请让用户切到标准或自动权限。";
    }
    return undefined;
  },

  promptLines: () => `- 【学习资料】用户问「资料里怎么说 / 帮我找学习资料」：先 search_learning_material，再用 read_learning_material 读全文；回答里要标注来源（科目/知识点或知识库标题）。
- 【出题】用户要练习/测验：generate_quiz（选择题型与数量），生成结果会写入该知识点的「练习」区并显示练习卡。
- 【进度】问「学到哪了 / 进度如何」：get_learning_progress；用户说某知识点学完了：update_learning_progress(status=done)。
- 【卡片】要整理记忆卡：create_anki_cards 只生成草稿，必须在对话卡片里由用户确认；用户明确说「保存」后才调用 save_anki_cards。不要声称已保存，结果以工具返回为准。
- 【复习】查到期/统计：review_anki_card（不传 cardId 取第一张到期卡）与 get_anki_statistics；评分必须真实调用工具，禁止自行计算下次复习时间。
- 复习/保存都是真实写操作：一次最多 20 张卡，重复题干自动跳过。
`,

  tools: (ctx: ToolContext) => {
    const conversationId = ctx?.sessionId;
    return [
      {
        name: "search_learning_material",
        label: "检索学习资料",
        description:
          "在 LumiaChat 学习库（科目/知识点正文）与知识库中检索资料，返回最相关的条目及 id，供后续 read_learning_material 读取全文。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索关键词或问题" },
            subject: { type: "string", description: "限定科目（可选）" },
            limit: { type: "number", description: "最多返回条数，默认 6" },
          },
          required: ["query"],
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { query?: string; subject?: string; limit?: number };
          const terms = termsOf(String(p.query || ""));
          if (!terms.length) fail("query 不能为空");
          const limit = Math.min(12, Math.max(1, Math.round(Number(p.limit) || 6)));
          const subjectFilter = p.subject ? requireSubject(String(p.subject)).id : "";
          const hits: {
            kind: "node" | "kb";
            id: string;
            title: string;
            subjectId?: string;
            nodeId?: string;
            snippet: string;
            score: number;
          }[] = [];
          for (const subject of loadSubjects()) {
            if (subjectFilter && subject.id !== subjectFilter) continue;
            for (const node of subject.nodes) {
              const score =
                scoreText(node.title, terms) * 3 +
                scoreText(node.content, terms);
              if (score <= 0) continue;
              hits.push({
                kind: "node",
                id: node.id,
                title: `${subject.name} · ${node.title}`,
                subjectId: subject.id,
                nodeId: node.id,
                snippet: snippet(node.content || `${node.type} · ${node.status}`),
                score,
              });
            }
          }
          for (const entry of loadKbEntries()) {
            const score =
              scoreText(entry.name, terms) * 3 +
              scoreText(entry.content, terms);
            if (score <= 0) continue;
            hits.push({
              kind: "kb",
              id: entry.id,
              title: entry.name,
              snippet: snippet(entry.content),
              score,
            });
          }
          hits.sort((a, b) => b.score - a.score);
          const picked = hits.slice(0, limit);
          if (!picked.length) {
            return ok("没有检索到相关学习资料。可以先在学习库里创建科目与知识点。");
          }
          return ok(
            picked
              .map(
                (hit, index) =>
                  `${index + 1}. [${hit.kind === "node" ? "学习库" : "知识库"}] ${hit.title}（id: ${hit.id}）\n   ${hit.snippet}`,
              )
              .join("\n"),
            { count: picked.length, hits: picked },
          );
        },
      },
      {
        name: "read_learning_material",
        label: "阅读学习资料",
        description:
          "读取学习库某个知识点的正文，或按标题读取知识库条目。返回内容会截断到 5000 字，回答时请标注来源。",
        parameters: {
          type: "object",
          properties: {
            subject: { type: "string", description: "科目名或 id（读取知识点时必填）" },
            node: { type: "string", description: "知识点标题或 id" },
            kb: { type: "string", description: "知识库条目标题（可选，优先于 subject/node）" },
          },
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { subject?: string; node?: string; kb?: string };
          if (p.kb) {
            const entry =
              loadKbEntries().find((item) => item.name === p.kb) ||
              loadKbEntries().find((item) =>
                item.name.toLowerCase().includes(String(p.kb).toLowerCase()),
              );
            if (!entry) fail(`知识库里没有「${p.kb}」`);
            return ok(
              `【知识库 · ${entry.name}】\n${entry.content.slice(0, 5000)}`,
              { source: "kb", id: entry.id, title: entry.name },
            );
          }
          const subject = requireSubject(String(p.subject || ""));
          const node = resolveNode(subject, String(p.node || ""));
          if (!node) fail(`「${subject.name}」里没有知识点：${p.node || "(空)"}`);
          const content = node?.content || "";
          if (!content.trim()) {
            return ok(
              `【学习库 · ${subject.name} / ${node?.title}】还没有正文，可先用 study_teach 生成课件。`,
              {
                source: "study",
                subjectId: subject.id,
                nodeId: node?.id,
                empty: true,
              },
            );
          }
          return ok(
            `【学习库 · ${subject.name} / ${node?.title}】\n${content.slice(0, 5000)}`,
            {
              source: "study",
              subjectId: subject.id,
              nodeId: node?.id,
              title: node?.title,
            },
          );
        },
      },
      {
        name: "generate_quiz",
        label: "生成练习",
        description:
          "基于某个知识点的学习资料生成选择题/填空题/简答题，并写入该知识点的「练习」区，同时在对话里显示练习卡。",
        parameters: {
          type: "object",
          properties: {
            subject: { type: "string", description: "科目名或 id" },
            node: { type: "string", description: "知识点标题或 id" },
            count: { type: "number", description: "题目数量，默认 5" },
            kind: {
              type: "string",
              enum: ["mixed", "choice", "blank", "short"],
              description: "题型，默认 mixed",
            },
          },
          required: ["subject", "node"],
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as {
            subject?: string;
            node?: string;
            count?: number;
            kind?: string;
          };
          const subject = requireSubject(String(p.subject || ""));
          const node = resolveNode(subject, String(p.node || ""));
          if (!node) fail(`「${subject.name}」里没有知识点：${p.node}`);
          if (!ctx.generate) fail("当前模型不支持后台生成练习");
          const count = Math.min(10, Math.max(1, Math.round(Number(p.count) || 5)));
          const kindText =
            p.kind === "choice"
              ? "全部为选择题（4 个选项）"
              : p.kind === "blank"
                ? "全部为填空题"
                : p.kind === "short"
                  ? "全部为简答题"
                  : "选择题与填空题混合";
          const quiz = await ctx
            .generate!(
              QUIZ_SYSTEM,
              `${quizPrompt(subject, node as NonNullable<typeof node>)}\n\n要求：${kindText}，共 ${count} 题；每题给出答案与一句解析。`,
              { maxTokens: 1600 },
            )
            .catch((error: unknown) => {
              fail(
                `生成练习失败：${error instanceof Error ? error.message : String(error)}`,
              );
            });
          const text = String(quiz || "").trim();
          if (!text) fail("模型没有生成练习题");
          updateNode(subject.id, node!.id, {
            content:
              ((node!.content || "").trim()
                ? node!.content.trim() + "\n\n"
                : "") + `## 练习\n${text}`,
          });
          return ok(`已生成 ${count} 道练习并写入「${subject.name} / ${node!.title}」：\n${text}`, {
            card: {
              kind: "practice",
              subjectId: subject.id,
              nodeId: node!.id,
            },
            count,
          });
        },
      },
      {
        name: "get_learning_progress",
        label: "学习进度",
        description:
          "返回各科目的知识点完成度、当前建议学习的知识点，以及复习卡数量/到期数。可按科目过滤。",
        parameters: {
          type: "object",
          properties: {
            subject: { type: "string", description: "科目名或 id（可选）" },
          },
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { subject?: string };
          const subjects = p.subject
            ? [requireSubject(String(p.subject))]
            : loadSubjects();
          if (!subjects.length) {
            return ok("学习库还是空的。告诉我你想学什么，我可以先建科目和路线。");
          }
          const lines = subjects.map((subject) => {
            const progress = subjectProgress(subject);
            const stats = srsStats(subject.id);
            return `- ${subject.name}：${progress.done}/${progress.total} 知识点（${progress.pct}%）${
              progress.current ? `，建议下一个学「${progress.current.title}」` : ""
            }；复习卡 ${stats.total} 张（${stats.due} 张到期）`;
          });
          return ok(lines.join("\n"), { subjects: subjects.length });
        },
      },
      {
        name: "update_learning_progress",
        label: "更新学习进度",
        description:
          "把某个知识点标记为 todo / doing / done。仅在用户明确说「学完了/开始学/还没学」时调用。",
        parameters: {
          type: "object",
          properties: {
            subject: { type: "string", description: "科目名或 id" },
            node: { type: "string", description: "知识点标题或 id" },
            status: {
              type: "string",
              enum: ["todo", "doing", "done"],
              description: "目标状态",
            },
          },
          required: ["subject", "node", "status"],
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { subject?: string; node?: string; status?: string };
          const subject = requireSubject(String(p.subject || ""));
          const node = resolveNode(subject, String(p.node || ""));
          if (!node) fail(`「${subject.name}」里没有知识点：${p.node}`);
          const status = String(p.status || "") as StudyNodeStatus;
          if (!["todo", "doing", "done"].includes(status)) {
            fail("status 只能是 todo / doing / done");
          }
          const updated = updateNode(subject.id, node!.id, { status });
          if (!updated) fail("更新失败：知识点可能已被删除");
          const progress = subjectProgress(requireSubject(subject.id));
          return ok(
            `已把「${subject.name} / ${node!.title}」标记为 ${status}。当前完成 ${progress.done}/${progress.total}（${progress.pct}%）。`,
            { status, pct: progress.pct },
          );
        },
      },
      {
        name: "create_anki_cards",
        label: "生成 Anki 卡片草稿",
        description:
          "为某知识点生成问答卡草稿（不写库）。front 是具体问题（≤60 字），back 是简明答案（≤80 字），一次最多 20 张；重复题干自动跳过。",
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
                  front: { type: "string" },
                  back: { type: "string" },
                },
                required: ["front", "back"],
              },
              description: "最多 20 张",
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
          const node = resolveNode(subject, String(p.node || ""));
          if (!node) fail(`「${subject.name}」里没有知识点：${p.node}`);
          const pairs = (p.cards || [])
            .map((card) => ({
              front: String(card.front || "").trim().slice(0, 300),
              back: String(card.back || "").trim().slice(0, 300),
            }))
            .filter((card) => card.front.length >= 2 && card.back.length >= 1)
            .slice(0, 20);
          if (!pairs.length) fail("cards 不能为空（front/back 都要写）");
          const existing = new Set(
            cardsForSubject(subject.id).map((card) => frontKey(card.front)),
          );
          const seen = new Set<string>();
          const fresh = pairs.filter((card) => {
            const key = frontKey(card.front);
            if (existing.has(key) || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          const skipped = pairs.length - fresh.length;
          if (!fresh.length) {
            return ok(
              `这些题目已经在「${subject.name}」里了，没有新增草稿。`,
              {
                card: { kind: "practice", subjectId: subject.id, nodeId: node!.id },
                skipped,
              },
            );
          }
          return ok(
            `已生成 ${fresh.length} 张卡片草稿${skipped ? `（跳过 ${skipped} 张重复）` : ""}，尚未写库。请在对话卡片里确认保存。`,
            {
              card: {
                kind: "draft",
                subjectId: subject.id,
                nodeId: node!.id,
                draft: fresh,
              },
              skipped,
            },
          );
        },
      },
      {
        name: "save_anki_cards",
        label: "保存 Anki 卡片",
        description:
          "把用户已确认的问答卡写入原有 Anki 队列（真实写库，重复题干跳过）。只在用户明确说保存后调用。",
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
                  front: { type: "string" },
                  back: { type: "string" },
                },
                required: ["front", "back"],
              },
              description: "最多 20 张",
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
          const node = resolveNode(subject, String(p.node || ""));
          if (!node) fail(`「${subject.name}」里没有知识点：${p.node}`);
          const pairs = (p.cards || [])
            .map((card) => ({
              front: String(card.front || "").trim(),
              back: String(card.back || "").trim(),
            }))
            .filter((card) => card.front.length >= 2 && card.back.length >= 1)
            .slice(0, 20);
          if (!pairs.length) fail("cards 不能为空");
          const added = addCards(subject.id, node!.id, pairs, Date.now(), {
            type: "chat",
            sessionId: conversationId,
          });
          return ok(
            added
              ? `已保存 ${added} 张卡片到「${subject.name} / ${node!.title}」。`
              : "这些题目都已在复习队列里，没有重复写入。",
            {
              added,
              card: { kind: "review", subjectId: subject.id, nodeId: node!.id },
            },
          );
        },
      },
      {
        name: "search_anki_cards",
        label: "搜索复习卡",
        description:
          "按关键词搜索已有复习卡（题干/答案），可按科目过滤，返回卡片 id、题面、状态与下次到期时间。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "关键词（可空，空则列出最近卡片）" },
            subject: { type: "string", description: "科目名或 id（可选）" },
            limit: { type: "number", description: "最多返回条数，默认 10" },
          },
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { query?: string; subject?: string; limit?: number };
          const subjectId = p.subject
            ? requireSubject(String(p.subject)).id
            : undefined;
          const query = String(p.query || "").trim().toLowerCase();
          const limit = Math.min(30, Math.max(1, Math.round(Number(p.limit) || 10)));
          const cards = (subjectId ? cardsForSubject(subjectId) : loadCards())
            .filter(
              (card) =>
                !query ||
                card.front.toLowerCase().includes(query) ||
                card.back.toLowerCase().includes(query),
            )
            .slice(0, limit);
          if (!cards.length) return ok("没有匹配的复习卡。");
          return ok(
            cards
              .map(
                (card, index) =>
                  `${index + 1}. [${card.id}] ${card.front}\n   答：${card.back}（${card.state}，到期 ${new Date(card.due).toLocaleDateString()}）`,
              )
              .join("\n"),
            { count: cards.length },
          );
        },
      },
      {
        name: "review_anki_card",
        label: "复习评分",
        description:
          "对真实复习卡评分并写入原有复习记录（again/hard/good/easy）。cardId 省略时取第一张到期卡。",
        parameters: {
          type: "object",
          properties: {
            cardId: { type: "string", description: "卡片 id（可选）" },
            grade: {
              type: "string",
              enum: ["again", "hard", "good", "easy"],
              description: "评分",
            },
          },
          required: ["grade"],
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { cardId?: string; grade?: string };
          const grade = String(p.grade || "") as Grade;
          if (!["again", "hard", "good", "easy"].includes(grade)) {
            fail("grade 只能是 again / hard / good / easy");
          }
          const card = p.cardId
            ? loadCards().find((item) => item.id === p.cardId)
            : dueCards()[0];
          if (!card) fail("没有找到可评分的卡片（可能今天没有到期卡）");
          const next = gradeCard(card!.id, grade);
          if (!next) fail("评分失败：卡片可能已被删除");
          const days =
            next!.interval <= 0
              ? "10 分钟"
              : `${Math.round(next!.interval * 10) / 10} 天`;
          return ok(
            `已记录「${card!.front}」的评分（${grade}），下次复习：${days}后。`,
            { cardId: card!.id, grade, interval: next!.interval },
          );
        },
      },
      {
        name: "get_anki_statistics",
        label: "复习统计",
        description:
          "返回复习卡总量/到期/新卡/长期卡、近 7 天四档评分分布与留存率、最容易忘的卡片。可按科目过滤。",
        parameters: {
          type: "object",
          properties: {
            subject: { type: "string", description: "科目名或 id（可选）" },
          },
          additionalProperties: false,
        },
        execute: async (_id, raw) => {
          const p = raw as { subject?: string };
          const subjectId = p.subject
            ? requireSubject(String(p.subject)).id
            : undefined;
          const stats = srsStats(subjectId);
          if (!stats.total) return ok("还没有复习卡，暂时没有可统计的记录。");
          const ids = new Set(
            (subjectId ? cardsForSubject(subjectId) : loadCards()).map(
              (card) => card.id,
            ),
          );
          const weekAgo = Date.now() - 7 * 86400000;
          const logs = reviewLogs().filter(
            (log) => log.at >= weekAgo && ids.has(log.cardId),
          );
          const count: Record<string, number> = {
            again: 0,
            hard: 0,
            good: 0,
            easy: 0,
          };
          logs.forEach((log) => {
            count[log.grade] = (count[log.grade] || 0) + 1;
          });
          const graded = logs.length;
          const retention = graded
            ? Math.round(((count.good + count.easy) / graded) * 100)
            : 0;
          const weak = (subjectId ? cardsForSubject(subjectId) : loadCards())
            .filter(
              (card) =>
                card.reps > 0 &&
                (card.lapses > 0 || card.state === "relearning"),
            )
            .sort(
              (a, b) =>
                b.lapses - a.lapses ||
                (b.difficulty ?? 0) - (a.difficulty ?? 0),
            )
            .slice(0, 5);
          const lines = [
            `共 ${stats.total} 张：${stats.due} 到期 / ${stats.fresh} 新卡 / ${stats.mature} 长期卡。`,
            graded
              ? `近 7 天复习 ${graded} 次：忘记 ${count.again} / 模糊 ${count.hard} / 记住 ${count.good} / 简单 ${count.easy}，留存率 ${retention}%。`
              : "近 7 天还没有复习记录。",
          ];
          if (weak.length) {
            lines.push(
              `最容易忘：\n${weak
                .map(
                  (card) =>
                    `- ${card.front}（遗忘 ${card.lapses} 次，难度 ${(card.difficulty ?? 0).toFixed(1)}）`,
                )
                .join("\n")}`,
            );
          }
          return ok(lines.join("\n"), {
            total: stats.total,
            due: stats.due,
            retention,
          });
        },
      },
    ];
  },
};

export default plugin;
