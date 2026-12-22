/**
 * 工作区 AI 指令：把用户的自然语言 + 意图拼成一条可直接交给现有 AI Core 的用户消息。
 * 不新增模型调用通道——消息进入正常聊天流程（工具、知识库、学习、产物能力全部复用），
 * 结果在对话里可见，导图随后按当前会话自动更新。
 */

import type { WorkspaceItem } from "./types";

export type WorkspaceIntentId =
  | "find"
  | "summarize"
  | "plan"
  | "organize"
  | "create";

export interface WorkspaceIntent {
  id: WorkspaceIntentId;
  label: string;
  /** 输入框占位提示（随意图变化） */
  hint: string;
}

export const WORKSPACE_INTENTS: WorkspaceIntent[] = [
  { id: "find", label: "查找资料", hint: "要找什么？例如：上周整理的 RAG 笔记" },
  { id: "summarize", label: "总结文档", hint: "要总结哪份内容？例如：选中的那篇资料" },
  { id: "plan", label: "制定学习计划", hint: "想学什么？例如：三周内掌握 FSRS 复习" },
  { id: "organize", label: "整理笔记", hint: "整理哪些内容？例如：把今天的讨论归档" },
  { id: "create", label: "生成产物", hint: "要产出什么？例如：一份复习清单" },
];

const INTENT_INSTRUCTION: Record<WorkspaceIntentId, (text: string) => string> = {
  find: (text) =>
    `帮我在知识库和已有资料里查找「${text}」：先列出命中的条目（标题 + 来源），再给出结论。找不到就直接说明。`,
  summarize: (text) =>
    `帮我总结「${text}」：给出 3-5 条关键结论，每条标明依据的资料或来源。`,
  plan: (text) =>
    `帮我制定「${text}」的学习计划：拆成可执行的知识点与顺序，必要时在学习库里建科目。`,
  organize: (text) =>
    `帮我整理「${text}」：合并重复内容，形成结构清晰的笔记，并说明可以保存到知识库的标题。`,
  create: (text) =>
    `帮我生成「${text}」这份产物：内容要有依据，标注来源；生成后保存到产物列表。`,
};

export function workspaceIntentHint(id: WorkspaceIntentId): string {
  return WORKSPACE_INTENTS.find((i) => i.id === id)?.hint || "告诉 AI 你要做什么";
}

/**
 * 拼装最终发送的消息。
 * - 输入为空直接返回空串（调用方禁用发送）。
 * - 选中条目时附一行上下文，让 AI 知道当前聚焦的资料/学习内容/产物。
 */
export function buildWorkspacePrompt(
  text: string,
  intent: WorkspaceIntentId,
  selected?: WorkspaceItem,
): string {
  const content = text.trim();
  if (!content) return "";
  const base = INTENT_INSTRUCTION[intent](content);
  if (!selected) return base;
  const kindLabel =
    selected.kind === "material" ? "资料" : selected.kind === "study" ? "学习内容" : "产物";
  return `${base}\n\n（工作区上下文：我当前选中了${kindLabel}《${selected.title}》，请优先基于它回答。）`;
}

export type MindMapNodeAction = "expand" | "summarize" | "restructure";

/** 导图节点上的 AI 操作：拼成一条用户消息交给现有对话通道，回复完成后导图随之更新 */
export function buildMindMapNodePrompt(
  action: MindMapNodeAction,
  title: string,
  summary?: string,
): string {
  const node = summary
    ? `「${title}」（当前内容：${summary}）`
    : `「${title}」`;
  if (action === "expand") {
    return `围绕会话导图节点${node}展开：补充 2-3 个关键子主题或结论，每条说明依据来自哪段对话或资料。不要编造。`;
  }
  if (action === "summarize") {
    return `把会话导图节点${node}归纳成一句话结论，并指出它依赖的依据；不确定的部分标为待确认。`;
  }
  return `按当前会话重组思维导图：合并重复主题，把结论挂到正确主题下，保留已有依据与来源；只输出重组后的结构摘要（主题 → 子项 → 依据）。`;
}
