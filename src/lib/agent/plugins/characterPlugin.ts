/**
 * 角色插件：在现有 Chat Agent 插件体系中注册八个角色工具。
 * ------------------------------------------------------------------
 * 不新建独立 Agent：工具声明/执行全部走 `character/agent/tools.ts`，
 * 本文件只负责插件元信息、工具卡 UI 与提示词路由。
 *
 * 关键约束（写进提示词与 systemSection）：
 * - 切换角色必须真实调用 switch_character；未拿到工具成功结果前不得声称已切换；
 * - 重名/模糊匹配以工具返回的 candidates 为准，请用户确认，不擅自选择；
 * - 关系记忆只写 update_character_memory，不写官方角色知识。
 */

import type { AgentPlugin } from "./types";
import { createCharacterTools } from "../../character/agent/tools";

const plugin: AgentPlugin = {
  id: "character",
  name: "角色引擎",
  priority: 55,

  ui: {
    search_characters: { type: "角色搜索" },
    get_character_profile: { type: "角色档案" },
    get_character_lore: { type: "角色设定" },
    get_character_relationships: { type: "角色关系" },
    switch_character: { type: "切换角色" },
    get_current_character: { type: "当前角色" },
    list_available_characters: { type: "角色列表" },
    update_character_memory: { type: "关系记忆" },
  },

  promptLines: (ctx) =>
    ctx.agentNative
      ? `- 角色切换：必须调用 switch_character（characterId 精确优先，其次 characterName）。未拿到工具成功结果前，绝对不要用自然语言说“已切换/现在是某某”。
- 当前角色/自我介绍：调用 get_current_character；需要细节再调用 get_character_profile。
- 背景/经历/设定/喜好：调用 get_character_lore；关系/朋友/搭档：调用 get_character_relationships。
- 找角色/角色资料：调用 search_characters；有哪些角色/角色列表：调用 list_available_characters。
- 用户要求记住与角色的约定/关系：调用 update_character_memory（只写关系记忆，不改官方设定）。
- 工具返回 AMBIGUOUS 或 candidates 时：把候选原样告诉用户并请其确认；不要擅自选择，也不要继续调用切换。
`
      : "",

  systemSection: (ctx) => ({
    id: "characterTools",
    text: ctx.agentNative
      ? "\n\n【角色工具（必须真实调用）】切换、自我介绍、背景查询、关系查询、设定查询、资料搜索与关系记忆都有对应工具。尤其切换角色：只能通过 switch_character 的真实返回确认成功；工具失败时如实说明并保留原角色，不得假装切换。重名或候选不确定时先请用户确认。"
      : "",
  }),

  tools: (ctx) => createCharacterTools(ctx),
};

export default plugin;
