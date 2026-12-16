/**
 * 角色头部锚点（纯类型 + 纯函数，不依赖 PIXI / React）
 * ------------------------------------------------------------------
 * 坐标都是「挂载容器 CSS 像素」：x = 头顶水平中心，y = 头顶（发型上沿），
 * width/height = 头部估算区域。滚屏/安全区由调用方用容器 rect 自行换算。
 *
 * 拿不到模型变换矩阵时（实现未加载、模型加载中、渲染失败）退化为可配置比例锚点；
 * 默认值按 390×844 的手机沉浸视口标定，桌面/横屏按同一比例缩放。
 */

export interface CharacterHeadAnchorRatios {
  /** 水平中心比例 */
  readonly x: number;
  /** 头顶距容器顶部比例 */
  readonly y: number;
  /** 头部宽度占容器宽度比例 */
  readonly width: number;
  /** 头部高度占容器高度比例 */
  readonly height: number;
}

/**
 * 兜底锚点默认值（相对挂载容器）：
 * - x 0.5：水平居中；
 * - y 0.16：头顶距顶部 16%（390×844 下约 135px，落在顶栏与五官之间）；
 * - width 0.55：头部宽约容器 55%；
 * - height 0.24：头部高约容器 24%（下巴约在 38% 高度）。
 */
export const DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS: CharacterHeadAnchorRatios = {
  x: 0.5,
  y: 0.16,
  width: 0.55,
  height: 0.24,
};

export interface CharacterHeadAnchor {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly containerWidth: number;
  readonly containerHeight: number;
  /** model=来自模型变换矩阵；fallback=比例兜底 */
  readonly source: "model" | "fallback";
  /** 锚点依据：hit=头部命中区域 / visible=可见几何 / bounds=模型包围盒 / fallback=比例 */
  readonly basis: "hit" | "visible" | "bounds" | "fallback";
}

/** 比例兜底锚点：容器尺寸变化/模型未就绪时保持同一套可解释坐标 */
export function fallbackCharacterHeadAnchor(
  containerWidth: number,
  containerHeight: number,
  ratios: CharacterHeadAnchorRatios = DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
): CharacterHeadAnchor {
  const cw = Math.max(1, containerWidth);
  const ch = Math.max(1, containerHeight);
  const width = Math.min(Math.max(cw * ratios.width, 72), cw);
  const height = Math.min(Math.max(ch * ratios.height, 72), ch);
  const x = Math.min(Math.max(cw * ratios.x, width / 2), cw - width / 2);
  const y = Math.min(Math.max(ch * ratios.y, 0), ch - height);
  return {
    x,
    y,
    width,
    height,
    containerWidth: cw,
    containerHeight: ch,
    source: "fallback",
    basis: "fallback",
  };
}
