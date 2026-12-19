import { clamp, type SkillContext, type SkillSection } from "./util";

/** 跨会话记忆（用户偏好、说过的事实与聊过的主题，可压缩段 2000）；角色扮演 pureRole 时跳过 */
export function memorySection(ctx: SkillContext): SkillSection {
  const cap = clamp(ctx.memory || "", 2000);
  return {
    id: "memory",
    text:
      !ctx.pureRole && cap
        ? `\n\n以下是关于「用户本人」的长期记忆（来自用户明确说过的话；属于用户资料，不是你的经历，也不是角色设定）。需要时自然地衔接，不要逐条复述或声称“我记得所有细节”：\n${cap}`
        : "",
  };
}

/** auto-knowledge 人格笔记（可压缩段 2000）；pureRole 时跳过 */
export function personaNotesSection(ctx: SkillContext): SkillSection {
  const cap = clamp(ctx.personaKnowledge || "", 2000);
  return {
    id: "personaNotes",
    text:
      !ctx.pureRole && cap
        ? `\n\n【auto-knowledge 用户笔记】以下是从过往对话中提炼的、关于用户本人的观察笔记（不是你的角色设定，也不要当成已确认事实）。请自然地调整相处方式，不要提及这些笔记本身：\n${cap}`
        : "",
  };
}

/** 对话上下文摘要（可压缩段 1500） */
export function summarySection(ctx: SkillContext): SkillSection {
  const cap = clamp(ctx.summary || "", 1500);
  return {
    id: "summary",
    text: cap ? `\n\n对话上下文摘要：\n${cap}` : "",
  };
}
