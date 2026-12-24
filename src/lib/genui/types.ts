/** 生成式 UI 的通用类型（不依赖 React / OpenUI 运行时，便于主包与测试引用） */

import type { StudyChatCardRef } from "../studyChat";

export interface GenUIActionEvent {
  /** 自定义动作名（SaveAnkiCards 等）或内建动作（continue_conversation / open_url） */
  type: string;
  params?: Record<string, unknown>;
  /** 按钮文案或表单提交语，作为回传给助手的用户消息 */
  humanFriendlyMessage?: string;
  /** 表单字段快照（{formName: {field: value}}） */
  formState?: Record<string, unknown>;
  formName?: string;
}

export type GenUIActionKind =
  | "message"
  | "nav"
  | "saved"
  | "graded"
  | "error"
  | "ignored";

export interface GenUIActionResult {
  ok: boolean;
  kind: GenUIActionKind;
  /** 给用户看的一句话结果（toast / 气泡） */
  message: string;
  /** 需要回传给助手的消息（表单提交 / 按钮点击） */
  relay?: string;
  /** 需要在对话里补一张统一风格的学习/复习卡（如保存成功后） */
  card?: StudyChatCardRef;
}
