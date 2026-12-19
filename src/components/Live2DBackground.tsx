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
import { persistResolvedLive2dModel, resolveLive2dModel } from "../lib/live2d";
import { Live2DFallback, Live2DLoading, Live2DSwitching } from "./Live2DLoading";

/** 只接受渲染帧 poster（data:image/...）；贴图集一律拒绝 */
function safePoster(url?: string): string | undefined {
  return url && url.startsWith("data:image/") ? url : undefined;
}

function requestTextOnly(): void {
  try {
    window.dispatchEvent(new CustomEvent("kimo:live2d-text-only"));
  } catch {
    /* 忽略 */
  }
}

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
    // 恢复已保存角色并落盘（首次进入才选默认），刷新不会重新选角；
    // 先落盘再判断加载态，避免别的加载路径已把状态推到 loading 时漏写。
    const name = persistResolvedLive2dModel(settings.live2d_model);
    const s = getState();
    if (s.status === "idle" || s.status === "error") {
      loadModel(name).catch(() => {});
    }
    return () => {
      setLive2dVerticalCenter(false);
      detach(el);
    };
  }, [settings.live2d_model]);

  const retry = () => {
    loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
  };

  return (
    <div className="absolute inset-0 z-[var(--z-base)] animate-[kfade_0.4s_ease-out] bg-bg">
      {/* 角色填满独立展示区（高度由父级 flex 动态分配，不写死）
          touch-none：保留角色点按/拖拽交互，同时避免手势被浏览器滚动抢走 */}
      <div ref={ref} className="absolute inset-0 touch-none">
        {/* 静态兜底：只展示成功渲染后的角色帧；绝不展示贴图集 */}
        {safePoster(core.poster) && core.degraded && core.status !== "error" && (
          <img
            data-live2d-poster="1"
            src={safePoster(core.poster)}
            alt={core.modelName || "角色预览"}
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
          />
        )}
        {core.status === "error" ? (
          safePoster(core.poster) ? (
            /* 失败但已有渲染帧：预览保持可见，错误提示收到底部，不遮挡画面 */
            <div className="pointer-events-none absolute inset-x-0 bottom-3 z-[var(--z-content)] flex justify-center px-3">
              <span className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-fg-muted shadow-soft backdrop-blur">
                <span className="truncate" title={core.error}>
                  {core.error || "角色加载失败"}
                </span>
                <button
                  onClick={retry}
                  className="shrink-0 rounded-full border border-border-control px-2 py-0.5 text-xs text-fg transition hover:bg-sunken"
                >
                  重试
                </button>
              </span>
            </div>
          ) : (
            /* 无渲染帧：中性占位（剪影 + 文案），提供重试与仅文字对话 */
            <div className="pointer-events-auto absolute inset-0 z-[var(--z-content)]">
              <Live2DFallback
                name={core.modelName}
                detail={core.error}
                onRetry={retry}
                onTextOnly={requestTextOnly}
              />
            </div>
          )
        ) : core.status !== "ready" && !core.degraded ? (
          hasFrame ? (
            <Live2DSwitching />
          ) : (
            <Live2DLoading text="正在召唤角色…" />
          )
        ) : null}
      </div>
    </div>
  );
}
