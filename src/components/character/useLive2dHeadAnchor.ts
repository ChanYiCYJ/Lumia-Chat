/**
 * 订阅 Live2D 模型包围盒 → 头部锚点。
 * 只在模型状态变化 / 容器尺寸变化 / 窗口与可视视口变化时重算，不逐帧更新。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { getModelViewport, subscribe } from "../../lib/live2dCore";
import { resolveHeadAnchor, type HeadAnchor } from "../../lib/live2dAnchor";

const SAME_ANCHOR_EPSILON = 1;

function sameAnchor(a: HeadAnchor | null, b: HeadAnchor): boolean {
  if (!a) return false;
  return (
    Math.abs(a.xPx - b.xPx) < SAME_ANCHOR_EPSILON &&
    Math.abs(a.yPx - b.yPx) < SAME_ANCHOR_EPSILON &&
    Math.abs(a.maxWidthPx - b.maxWidthPx) < SAME_ANCHOR_EPSILON &&
    a.placement === b.placement &&
    a.fallback === b.fallback
  );
}

export function useLive2dHeadAnchor(
  containerRef: RefObject<HTMLElement | null>,
  enabled = true,
): HeadAnchor | null {
  const [anchor, setAnchor] = useState<HeadAnchor | null>(null);
  const frameRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const measure = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const next = resolveHeadAnchor({
      viewport: getModelViewport(),
      containerWidth: rect.width,
      containerHeight: rect.height,
    });
    setAnchor((prev) => (sameAnchor(prev, next) ? prev : next));
  }, [containerRef]);

  const schedule = useCallback(() => {
    if (frameRef.current) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = 0;
      measure();
    });
    // resize 后 live2dCore 的 fit 有 150ms 去抖：等它落位再补一次
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      measure();
    }, 260);
  }, [measure]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) return;
    measure();
    const unsubscribe = subscribe(schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    window.addEventListener("orientationchange", schedule);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    return () => {
      unsubscribe();
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
      vv?.removeEventListener("resize", schedule);
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      frameRef.current = 0;
      timerRef.current = null;
    };
  }, [containerRef, enabled, measure, schedule]);

  return anchor;
}
