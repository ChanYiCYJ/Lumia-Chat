/**
 * 复习评分 → Live2D 表现映射（纯数据，便于单测）
 * ------------------------------------------------------------------
 * 只使用 live2dCore 真实支持的情绪；具体动作由 EMOTION_MOTIONS 按模型实际
 * 动作名筛选播放（不存在则自动回退到参数表情），因此不会伪造动作名。
 */
import type { Emotion } from "../live2d";
import type { Grade } from "../srs";

export interface EmotionFeedback {
  emotion: Emotion;
  text: string;
}

/** 四档评价的角色情绪与台词：温柔、鼓励，不出现责备 */
export const RATING_FEEDBACK: Record<Grade, EmotionFeedback> = {
  again: { emotion: "shy", text: "没关系，我们再记一次。" },
  hard: { emotion: "thinking", text: "已经有印象了，再巩固一下。" },
  good: { emotion: "happy", text: "不错，这次记住了！" },
  easy: { emotion: "wink", text: "太棒了，这个单词已经很熟悉了！" },
};

/** 显示答案：切到讲解状态 */
export const REVEAL_FEEDBACK: EmotionFeedback = {
  emotion: "thinking",
  text: "看看答案，先理解再记忆。",
};

/** 一轮完成 */
export const COMPLETE_FEEDBACK: EmotionFeedback = {
  emotion: "happy",
  text: "这一轮完成了，辛苦了。",
};

/** 开始学习：回到平静待机，避免残留上一轮情绪 */
export const START_FEEDBACK: EmotionFeedback = {
  emotion: "neutral",
  text: "我们开始吧。",
};
