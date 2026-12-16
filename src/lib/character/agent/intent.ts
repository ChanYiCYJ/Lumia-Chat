/**
 * Character Agent · 意图识别（纯函数，与工具执行分离）
 * ------------------------------------------------------------------
 * 这里只回答「用户这句话更像哪类角色操作、建议调用哪个工具」，
 * 不读取角色数据、不写会话、不执行切换。工具层仍以真实调用与返回为准，
 * 避免模型用自然语言假装切换成功。
 */

import type { CharacterToolName } from "./types";

export type CharacterIntent =
  | "switch"
  | "self-intro"
  | "background"
  | "relationships"
  | "settings"
  | "search"
  | "list"
  | "memory"
  | "unknown";

export interface CharacterIntentResult {
  readonly intent: CharacterIntent;
  readonly tool: CharacterToolName | null;
  readonly confidence: "high" | "medium" | "low";
  readonly reason: string;
}

function match(text: string, pattern: RegExp): string | null {
  const result = pattern.exec(text);
  return result ? result[0] : null;
}

/**
 * 规则顺序：先具体后泛化。
 * 例：「切换角色」不能被「角色」泛化规则抢走；「关系」优先于「设定」。
 */
export function classifyCharacterIntent(input: string): CharacterIntentResult {
  const text = (input || "").trim();
  if (!text) {
    return { intent: "unknown", tool: null, confidence: "low", reason: "空输入" };
  }

  const memory = match(text, /(记住|记一下|记下|帮我记住|关系记忆|我们的约定|别忘了)/);
  if (memory) {
    return {
      intent: "memory",
      tool: "update_character_memory",
      confidence: "high",
      reason: `命中关系记忆表达：${memory}`,
    };
  }

  const switchHit = match(
    text,
    /(切换(到|成|为)?|换成|换到|换.{0,6}角色|扮演|变成|改用|用.{0,12}角色|以.{0,12}身份)/,
  );
  if (switchHit) {
    return {
      intent: "switch",
      tool: "switch_character",
      confidence: "high",
      reason: `命中切换表达：${switchHit}`,
    };
  }

  const listHit = match(text, /(有哪些角色|角色列表|可用角色|所有角色|角色都有谁|列出角色)/);
  if (listHit) {
    return {
      intent: "list",
      tool: "list_available_characters",
      confidence: "high",
      reason: `命中角色列表表达：${listHit}`,
    };
  }

  const relationHit = match(
    text,
    /(关系|朋友|同伴|队友|和谁|青梅竹马|cp|搭档|家人)/i,
  );
  if (relationHit) {
    return {
      intent: "relationships",
      tool: "get_character_relationships",
      confidence: "medium",
      reason: `命中关系表达：${relationHit}`,
    };
  }

  const backgroundHit = match(text, /(背景|经历|过去|故事|身世|来历|以前|怎么长大)/);
  if (backgroundHit) {
    return {
      intent: "background",
      tool: "get_character_lore",
      confidence: "medium",
      reason: `命中背景表达：${backgroundHit}`,
    };
  }

  const settingHit = match(
    text,
    /(设定|性格|喜好|喜欢什么|讨厌什么|口癖|说话风格|语气|人设|资料)/,
  );
  if (settingHit) {
    return {
      intent: "settings",
      tool: "get_character_lore",
      confidence: "medium",
      reason: `命中设定表达：${settingHit}`,
    };
  }

  const selfIntroHit = match(text, /(你是谁|自我介绍|介绍一下你|你叫什么|你的名字|你现在是谁)/);
  if (selfIntroHit) {
    return {
      intent: "self-intro",
      tool: "get_current_character",
      confidence: "high",
      reason: `命中自我介绍表达：${selfIntroHit}`,
    };
  }

  const searchHit = match(text, /(找.{0,8}角色|搜索.{0,8}角色|查.{0,8}角色|有没有.{0,8}角色|角色资料)/);
  if (searchHit) {
    return {
      intent: "search",
      tool: "search_characters",
      confidence: "medium",
      reason: `命中角色搜索表达：${searchHit}`,
    };
  }

  return { intent: "unknown", tool: null, confidence: "low", reason: "未命中角色操作规则" };
}
