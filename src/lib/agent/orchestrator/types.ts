/**
 * 无档位自适应编排：P1 Shadow 阶段的类型定义
 * ------------------------------------------------------------------
 * 本目录只做「判定 + 记录」，不接管预算、工具集、收尾与提示：
 * 现有 fast/auto/deep 行为保持不变，等 shadow 数据验证后再进 P2/P3/P4。
 * 设计依据：docs/agent-modes-redesign.md §4–§9。
 */

/** 内部深度（不暴露给用户；D0 直答 / D1 轻工具 / D2 取证 / D3 交付） */
export type Depth = "D0" | "D1" | "D2" | "D3";

/** 深度枚举（顺序即「由浅到深」，用于并列时取更低档） */
export const DEPTHS: readonly Depth[] = ["D0", "D1", "D2", "D3"];

/** 输出形态建议（P1 只记录，不据此切换渲染） */
export type OutputForm = "chat" | "answer" | "document" | "cards";

/** 输入侧信号（由 extractInputSignals 从用户输入与已有判定器派生） */
export interface InputSignals {
  /** 输入长度（去掉首尾空白后的字符数） */
  len: number;
  isQuestion: boolean;
  /** 复用现有 isInfoQuery 启发式的结果（AIChat 3427-3435） */
  infoQuery: boolean;
  hasUrl: boolean;
  siteDoc: boolean;
  /** detectKbSaveIntent 命中（kb.ts:137） */
  kbSave: boolean;
  /** 知识库附件 / 选中条目数量 */
  attachments: number;
  /** Notion / 个人知识意图（notion.ts:329、346） */
  notion: boolean;
  /** 知识融合意图（siteDoc.ts:94） */
  fusion: boolean;
  study: boolean;
  article: boolean;
  /** 同主题追问（「继续 / 还有吗 / 再查」） */
  followUp: boolean;
  /** 代码块或长粘贴（抑制加深） */
  codeOrPaste: boolean;
  /** 用户明确要求简短 / 不要搜索 */
  concise: boolean;
  /** 当前是否允许联网（P1 仅采样现状，P2 起改由工具开关决定） */
  webAllowed: boolean;
}

/** 分类结果（Shadow 记录用） */
export interface ClassifyResult {
  depth: Depth;
  /** 各深度得分（可回放，便于解释判定） */
  scores: Record<Depth, number>;
  /** 命中的信号名（负信号以 "-" 前缀标记） */
  signals: string[];
  /** 置信度 0–1 */
  confidence: number;
  outputForm: OutputForm;
  outputReason: string;
}

/** 收尾阶梯（P1 只写进 trace） */
export type FinalizeLadder = "L1" | "L2" | "L3" | "L4";

/** 收尾原因（P3 起由 runner 实际写入 RunAgentResult.finalize） */
export type FinalizeReason =
  | "completed"
  | "budgetTurns"
  | "budgetCalls"
  | "budgetTokensSoft"
  | "budgetTokensHard"
  | "hardLimit"
  | "noNewInfo"
  | "toolUnavailable"
  | "userAbort"
  | "error";

/** 复核原因（Shadow 里只作为建议记录） */
export type ReviewReason =
  | "none"
  | "emptyResult"
  | "toolError"
  | "toolUnavailable"
  | "uncertain"
  | "noNewInfo"
  | "budgetTokens"
  | "hardLimit"
  | "answered"
  | "maxUpgrades"
  | "cooldown"
  | "frozen"
  | "atMaxDepth";

/** 运行中复核的输入状态（纯数据，便于单测） */
export interface ReviewState {
  depth: Depth;
  /** 当前轮次（从 0 开始，finishTurn 之后为已完成的轮数） */
  turn: number;
  turnLimit: number;
  upgrades: number;
  /** 上一次升级发生的轮次（初始 -1） */
  lastUpgradeTurn: number;
  /** 成本速率冻结（超软预算 1.5 倍时由调用方置位） */
  frozen: boolean;
  tokens: number;
  /** 当前深度的软 token 预算 */
  softRunTokens: number;
  hardRunTokens: number;
  /** 同类工具连续失败次数 */
  toolErrorStreak: number;
  /** 失败原因是否为「未配置 / 无权限」 */
  toolErrorIsConfig: boolean;
  /** 检索类工具连续空结果次数 */
  emptyResultStreak: number;
  /** 模型自述不确定 */
  uncertain: boolean;
  /** 连续「无新信息」轮数 */
  noNewInfoStreak: number;
  /** 连续「没有调用工具」的轮数 */
  noToolStreak: number;
  hasAnswer: boolean;
}

/** 复核结论（P1 只记录，不执行） */
export interface ReviewDecision {
  kind: "continue" | "upgrade" | "converge" | "finalize";
  /** kind === "upgrade" 时的目标深度 */
  to?: Depth;
  /** kind === "finalize" 时的建议阶梯 */
  ladder?: FinalizeLadder;
  reason: ReviewReason;
}

/** 运行结束时的观测值（由 AIChat 的既有回调采集，不新增网络/存储） */
export interface ShadowObservation {
  turns: number;
  toolCalls: number;
  tokens: number;
  /** 连续工具失败次数（成功后归零） */
  toolErrors?: number;
  /** 失败是否为「未配置 / 无权限」 */
  toolErrorIsConfig?: boolean;
  /** 检索类工具空结果次数 */
  emptyResults?: number;
  /** 最终正文（用于判定「模型自述不确定」） */
  answerText?: string;
}

/** 一次运行写入 TurnRecord.contextTrace 的 Shadow 记录 */
export interface ShadowTrace extends ClassifyResult {
  /** 复核建议后的深度（未升级时等于 depth） */
  finalDepth: Depth;
  review: ReviewDecision;
  turns: number;
  toolCalls: number;
  tokens: number;
}

/** contextTrace 允许的标量类型（与 context/turns.ts 保持一致） */
export type TraceValue = number | string | boolean | string[] | null;
