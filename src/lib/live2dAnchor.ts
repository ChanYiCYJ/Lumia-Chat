/**
 * Live2D 头部锚点（思考胶囊用）
 * ------------------------------------------------------------------
 * 坐标全部来自模型当前包围盒（模型位置 / 缩放 / 画布尺寸变化后重新计算），
 * 不使用固定屏幕坐标。拿不到模型（未就绪 / 尺寸异常）时退回可配置默认值。
 *
 * 纯函数，便于单测：resolveHeadAnchor(viewport, options)。
 */

import type { Live2dModelViewport } from "./live2dCore";

export type HeadAnchorPlacement = "top" | "right" | "left";

export interface HeadAnchorOptions {
  /** 头部中心在模型包围盒宽度上的比例 */
  readonly headX: number;
  /** 头部中心在模型包围盒高度上的比例（顶部为 0） */
  readonly headY: number;
  /** 头部宽度 / 模型包围盒宽度 */
  readonly headWidth: number;
  /** 头部高度 / 模型包围盒高度 */
  readonly headHeight: number;
  /** 胶囊与头部之间的间距（px） */
  readonly sideGapPx: number;
  /** 顶部放置时与头部上沿的间距（px） */
  readonly topGapPx: number;
  /** 顶部安全区（顶栏 + 刘海，px） */
  readonly safeTopPx: number;
  /** 左右安全边距（px） */
  readonly safeSidePx: number;
  /** 胶囊最大宽度占容器比例 */
  readonly maxWidthRatio: number;
  /** 侧边放置所需的最小可用宽度（px）；不足则改用顶部 */
  readonly minSideSpacePx: number;
}

export const DEFAULT_HEAD_ANCHOR_OPTIONS: HeadAnchorOptions = {
  // bestdori 全身/半身模型：包围盒顶部 10% 附近是头部中心
  headX: 0.5,
  headY: 0.1,
  headWidth: 0.34,
  headHeight: 0.18,
  sideGapPx: 8,
  topGapPx: 10,
  safeTopPx: 64,
  safeSidePx: 12,
  maxWidthRatio: 0.42,
  minSideSpacePx: 96,
};

export interface HeadAnchorInput {
  readonly viewport: Live2dModelViewport | null;
  readonly containerWidth: number;
  readonly containerHeight: number;
}

export interface HeadAnchor {
  /** 胶囊锚点（容器内 CSS 像素） */
  readonly xPx: number;
  readonly yPx: number;
  /** 归一化坐标（0~1），便于 CSS 百分比定位 */
  readonly xRatio: number;
  readonly yRatio: number;
  readonly placement: HeadAnchorPlacement;
  /** 由可用空间推导的最大宽度（px） */
  readonly maxWidthPx: number;
  /** 是否使用的默认锚点（模型不可用） */
  readonly fallback: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** 无模型时的默认包围盒：屏幕中上部，留出头部空间 */
const FALLBACK_VIEWPORT = {
  x: 0.34,
  y: 0.12,
  width: 0.32,
  height: 0.5,
};

export function resolveHeadAnchor(
  input: HeadAnchorInput,
  options: Partial<HeadAnchorOptions> = {},
): HeadAnchor {
  const opts = { ...DEFAULT_HEAD_ANCHOR_OPTIONS, ...options };
  const cw = Math.max(1, input.containerWidth);
  const ch = Math.max(1, input.containerHeight);
  const vp = input.viewport ?? FALLBACK_VIEWPORT;
  const fallback = !input.viewport;

  const headW = clamp(vp.width * opts.headWidth, 0.04, 0.6);
  const headH = clamp(vp.height * opts.headHeight, 0.04, 0.6);
  const headCenterX = vp.x + vp.width * opts.headX;
  const headCenterY = vp.y + vp.height * opts.headY;
  const headLeftPx = (headCenterX - headW / 2) * cw;
  const headRightPx = (headCenterX + headW / 2) * cw;
  const headTopPx = (headCenterY - headH / 2) * ch;

  const spaceAbove = headTopPx - opts.safeTopPx;
  const rightSpace = cw - headRightPx - opts.safeSidePx;
  const leftSpace = headLeftPx - opts.safeSidePx;
  const maxWidthPx = Math.max(72, cw * opts.maxWidthRatio);

  let placement: HeadAnchorPlacement = "top";
  if (spaceAbove < 44) {
    if (rightSpace >= opts.minSideSpacePx) placement = "right";
    else if (leftSpace >= opts.minSideSpacePx) placement = "left";
  }

  if (placement === "right") {
    const xPx = headRightPx + opts.sideGapPx;
    const available = cw - xPx - opts.safeSidePx;
    if (available < 72) {
      placement = "top";
    } else {
      return {
        xPx,
        yPx: clamp(headCenterY * ch, opts.safeTopPx, ch - opts.safeTopPx),
        xRatio: xPx / cw,
        yRatio: headCenterY,
        placement,
        maxWidthPx: Math.min(maxWidthPx, available),
        fallback,
      };
    }
  }

  if (placement === "left") {
    const xPx = headLeftPx - opts.sideGapPx;
    const available = xPx - opts.safeSidePx;
    if (available < 72) {
      placement = "top";
    } else {
      return {
        xPx,
        yPx: clamp(headCenterY * ch, opts.safeTopPx, ch - opts.safeTopPx),
        xRatio: xPx / cw,
        yRatio: headCenterY,
        placement,
        maxWidthPx: Math.min(maxWidthPx, available),
        fallback,
      };
    }
  }

  // 顶部放置：锚点在头部上沿，CSS 用 translate(-50%, -100%)
  const xPx = clamp(headCenterX * cw, opts.safeSidePx + maxWidthPx / 2, cw - opts.safeSidePx - maxWidthPx / 2);
  const yPx = Math.max(opts.safeTopPx, headTopPx - opts.topGapPx);
  return {
    xPx,
    yPx,
    xRatio: xPx / cw,
    yRatio: yPx / ch,
    placement: "top",
    maxWidthPx,
    fallback,
  };
}
