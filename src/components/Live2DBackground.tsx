// Live2DBackground — 手机沉浸 Live2D 的角色展示区
// 不再作为全屏 fixed 背景盖住聊天，而是填满 AIChat 分配的独立主视觉区域；
// 消息流与输入区位于它下方，角色不会被任何聊天/卡片容器遮挡。
import { useEffect, useRef, useState } from "react";
import { useSite } from "../lib/site";
import {
  attach,
  detach,
  getState,
  hasRenderedModel,
  loadModel,
  setLive2dVerticalCenter,
  subscribe,
  type Live2dCoreState,
} from "../lib/live2dCore";
import { resolveLive2dModel } from "../lib/live2d";
import { Live2DLoading, Live2DSwitching } from "./Live2DLoading";
import { Live2DFallback } from "./Live2DFallback";
import { resolveLive2DStagePhase } from "../lib/live2dFallback";

export function Live2DBackground() {
  // 注意：独立版 lumia-chat 没有挂 SiteProvider，useSite() 的 loaded 永远是 false，
  // 不能再用它做加载条件（否则模型已渲染、"正在召唤角色…"却一直盖在上面）。
  const { settings } = useSite();
  const ref = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  /** 是否已有可显示帧：首次加载才用整块占位，切换角色保留画面 */
  const [hasFrame, setHasFrame] = useState(() => hasRenderedModel());

  useEffect(() => {
    const unsub = subscribe(() => setCore(getState()));
    return unsub;
  }, []);

  useEffect(() => {
    if (core.status === "ready") setHasFrame(true);
  }, [core.status]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 手机沉浸全屏：角色垂直居中（避免顶到导航栏/不居中）
    setLive2dVerticalCenter(true);
    attach(el);
    const s = getState();
    if (s.status === "idle" || s.status === "error") {
      loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
    }
    return () => {
      setLive2dVerticalCenter(false);
      detach(el);
    };
  }, [settings.live2d_model]);

  const retry = () => {
    loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
  };

  /** 覆盖层决策（纯函数）：失败/降级只用中性占位，绝不显示贴图图集 */
  const phase = resolveLive2DStagePhase({
    status: core.status,
    degraded: core.degraded,
    hasFrame,
  });

  return (
    <div className="absolute inset-0 z-[var(--z-base)] animate-[kfade_0.4s_ease-out] bg-bg">
      {/* 角色填满独立展示区（高度由父级 flex 动态分配，不写死）
          touch-none：保留角色点按/拖拽交互，同时避免手势被浏览器滚动抢走 */}
      <div ref={ref} className="absolute inset-0 touch-none">
        {/* 失败/降级：中性剪影占位（绝不使用 textures 图集），错误原因直接展示 */}
        {phase === "placeholder" && (
          <Live2DFallback
            error={core.error}
            onRetry={retry}
            variant="page"
          />
        )}
        {phase === "switching" && <Live2DSwitching />}
        {phase === "loading" && <Live2DLoading text="正在召唤角色…" />}
      </div>
    </div>
  );
}
