/**
 * 学习事件 → Live2D 动作桥接
 * ------------------------------------------------------------------
 * - 只订阅一次；组件卸载不取消（Live2D 核心本就是单例，跨页面保留状态）
 * - 任何异常都吞掉：动画失败绝不能影响评分与学习流程
 * - 手势/情绪去抖由 live2dCore.setEmotion 自己处理
 */
import { setEmotion } from "../live2dCore";
import {
  COMPLETE_FEEDBACK,
  RATING_FEEDBACK,
  REVEAL_FEEDBACK,
  START_FEEDBACK,
} from "./feedback";
import { subscribeLearningEvent, getActiveLearningConversation } from "./session";

let inited = false;

function play(emotion: Parameters<typeof setEmotion>[0]): void {
  try {
    setEmotion(emotion);
  } catch {
    /* 角色未加载/播动作失败：静默降级 */
  }
}

export function initLearningLive2dBridge(): void {
  if (inited) return;
  inited = true;
  subscribeLearningEvent((e) => {
    // 只响应当前展示会话的学习事件：后台会话（如 A 在背诵时切到 B）
    // 的评分/开始不应让 B 的 Live2D 做动作。
    if (e.conversationId !== getActiveLearningConversation()) return;
    if (e.type === "started") play(START_FEEDBACK.emotion);
    else if (e.type === "revealed") play(REVEAL_FEEDBACK.emotion);
    else if (e.type === "rated") play(RATING_FEEDBACK[e.grade].emotion);
    else if (e.type === "completed") play(COMPLETE_FEEDBACK.emotion);
  });
}
