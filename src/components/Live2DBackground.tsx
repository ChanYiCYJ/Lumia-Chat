// Live2DBackground — 手机沉浸 Live2D 的角色展示区
// 不再作为全屏 fixed 背景盖住聊天，而是填满 AIChat 分配的独立主视觉区域；
// 消息流与输入区位于它下方，角色不会被任何聊天/卡片容器遮挡。
import { useEffect, useRef, useState } from "react";
import { useSite } from "../lib/site";
import {
  attach,
  detach,
  getState,
  loadModel,
  setLive2dVerticalCenter,
  subscribe,
  type Live2dCoreState,
} from "../lib/live2dCore";
import { resolveLive2dModel, loadCachedPoster } from "../lib/live2d";
import { Live2DLoading } from "./Live2DLoading";

export function Live2DBackground() {
  // 注意：独立版 lumia-chat 没有挂 SiteProvider，useSite() 的 loaded 永远是 false，
  // 不能再用它做加载条件（否则模型已渲染、"正在召唤角色…"却一直盖在上面）。
  const { settings } = useSite();
  const ref = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  /** 当前应展示的模型（auto 已在 resolve 内随机；用于取缓存的静态立绘） */
  const modelName = core.modelName || resolveLive2dModel(settings.live2d_model);
  /** 加载中的静态立绘：state.poster（buildData 到达后）或上次记住的贴图 URL（立即可用） */
  const loadingPoster =
    core.poster || (modelName ? loadCachedPoster(modelName) : "");

  useEffect(() => {
    const unsub = subscribe(() => setCore(getState()));
    return unsub;
  }, []);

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

  return (
    <div className="absolute inset-0 z-[var(--z-base)] animate-[kfade_0.4s_ease-out] bg-bg">
      {/* 角色填满独立展示区（高度由父级 flex 动态分配，不写死）
          touch-none：保留角色点按/拖拽交互，同时避免手势被浏览器滚动抢走 */}
      <div ref={ref} className="absolute inset-0 touch-none">
        {/* 静态立绘兜底：加载失败 / WebGL 上下文丢失时立刻出图（贴图已在 HTTP 缓存，无额外请求） */}
        {core.poster && (core.degraded || core.status === "error") && (
          <img
            data-live2d-poster="1"
            src={core.poster}
            alt={core.modelName || "角色立绘"}
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
          />
        )}
        {core.status === "error" ? (
          /* 加载失败：不再无限显示“正在召唤角色”，给出柔和提示 + 重试 */
          <div className="pointer-events-auto absolute inset-0 z-[var(--z-content)] flex flex-col items-center justify-center gap-3 animate-[kfade_0.2s_ease-out] bg-bg/95">
            <p className="text-sm text-fg-muted">
              {core.error || "角色加载失败"}
            </p>
            <button
              onClick={retry}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              点击重试
            </button>
          </div>
        ) : core.status !== "ready" && !core.degraded ? (
          <Live2DLoading text="正在召唤角色…" poster={loadingPoster} />
        ) : null}
      </div>
    </div>
  );
}
