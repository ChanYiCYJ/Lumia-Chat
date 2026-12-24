/**
 * LumiaChat 生成式 UI 组件库
 * ------------------------------------------------------------------
 * 直接复用 OpenUI 官方 Intelligent UI 组件库（52 个白名单组件 + @functions），
 * 只通过 `extend` 追加 LumiaChat 自己的动作：
 *   - SaveAnkiCards：把生成的卡片真正写入原有 Anki/SRS 队列
 *   - ReviewAnkiCard：按原有调度算法评分并记录复习日志
 *   - OpenLearningMaterial：跳转到学习库对应科目 / 知识点
 *
 * 模型只能组合已注册组件与动作，无法注入 HTML / JavaScript。
 */
import { defineAction } from "@openuidev/react-lang";
import { library as baseLibrary } from "@openuidev/intelligent-ui-library";
import { z } from "zod/v4";

export const SaveAnkiCardsAction = defineAction({
  name: "SaveAnkiCards",
  description:
    "把问答卡片保存到原有 Anki 复习队列（写入 LumiaChat SRS 数据）。subject 为科目名或 id，node 为知识点标题（不存在时自动创建），cards 最多 20 张。",
  params: z.object({
    subject: z.string(),
    node: z.string().optional(),
    cards: z
      .array(
        z.object({
          front: z.string(),
          back: z.string(),
        }),
      )
      .min(1)
      .max(20),
  }),
});

export const ReviewAnkiCardAction = defineAction({
  name: "ReviewAnkiCard",
  description:
    "对一张真实复习卡评分（写入原有复习记录）。cardId 省略时取第一张到期卡；grade 为 again/hard/good/easy。",
  params: z.object({
    cardId: z.string().optional(),
    grade: z.enum(["again", "hard", "good", "easy"]),
  }),
});

export const OpenLearningMaterialAction = defineAction({
  name: "OpenLearningMaterial",
  description:
    "打开学习库里对应的科目或知识点资料。subject / node 传名称或 id，均可省略。",
  params: z.object({
    subject: z.string().optional(),
    node: z.string().optional(),
  }),
});

/** 白名单库：基础组件 + LumiaChat 动作 */
export const genuiLibrary = baseLibrary.extend({
  components: {
    // HtmlView 会在 iframe 里执行模型生成的 HTML/JS，违反「不执行模型生成脚本」的安全要求
    remove: ["HtmlView"],
  },
  actions: {
    add: [
      SaveAnkiCardsAction,
      ReviewAnkiCardAction,
      OpenLearningMaterialAction,
    ],
  },
});

/** 供测试 / 调试使用：确认白名单没有意外扩张 */
export const GENUI_COMPONENT_NAMES = Object.keys(genuiLibrary.components);
