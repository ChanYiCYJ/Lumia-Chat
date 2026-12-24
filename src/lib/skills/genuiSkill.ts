/**
 * 生成式 UI skill 段
 * 只注入「何时输出界面 + 输出协议 + 可用组件」说明；
 * 具体组件签名由 OpenUI 库保证，提示词保持精简。
 */
import { GENUI_PROMPT } from "../genui/prompt";
import type { SkillContext, SkillSection } from "./util";

export function genuiSection(ctx: SkillContext): SkillSection {
  return {
    id: "genui",
    text: ctx.genui === false ? "" : GENUI_PROMPT,
  };
}
