// Live2D 舞台（Agent 面板 Live2D tab 内容）
// 角色即 AI 化身：动作/表情由 AIChat 通过 live2dCore.setEmotion 驱动（AI 根据对话情境控制）。
// 状态角标只放在对话页；本 tab 仅显示角色 + 一个自然的换角色卡片。
import { useEffect, useRef, useState } from "react";
import { useSite } from "../lib/site";
import {
  Live2DFallback,
  Live2DLoading,
  Live2DSwitching,
} from "./Live2DLoading";
import {
  attach,
  detach,
  getState,
  hasRenderedModel,
  loadModel,
  subscribe,
  type Live2dCoreState,
} from "../lib/live2dCore";
import {
  LIVE2D_MODEL_AUTO,
  addCustomModel,
  characterNameOf,
  loadCustomModels,
  loadLive2dModel,
  randomLive2dModel,
  removeCustomModel,
  requestAutoPick,
  resolveLive2dModel,
  saveLive2dModel,
} from "../lib/live2d";
import { Live2DCharacterPanelLegacy } from "./Live2DCharacterPanelLegacy";

/**
 * 只接受渲染帧 poster（data:image/...）。
 * 历史版本把 textures[0] 当 poster，bestdori 贴图是拆散部件图集，必须拒绝。
 */
function safePoster(url?: string): string | undefined {
  return url && url.startsWith("data:image/") ? url : undefined;
}

/** 请求整个应用切到“仅文字对话”（AIChat 监听后关闭 Live2D） */
function requestTextOnly(): void {
  try {
    window.dispatchEvent(new CustomEvent("kimo:live2d-text-only"));
  } catch {
    /* 忽略 */
  }
}

export function Live2DStage({ enabled = true }: { enabled?: boolean }) {
  const { settings } = useSite();
  const containerRef = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  /** 是否已经有可显示的模型帧：区分「首次加载」与「切换角色」，切换时不再用整块加载态盖住角色 */
  const [hasFrame, setHasFrame] = useState(() => hasRenderedModel());
  /** 自定义导入模型（localStorage 持久化） */
  const [customs, setCustoms] = useState(() => loadCustomModels());
  /** auto 模式：每次加载/切换都随机一个角色 */
  const [isAuto, setIsAuto] = useState(
    () => loadLive2dModel() === LIVE2D_MODEL_AUTO,
  );

  // 订阅核心状态（加载/错误，与 AIChat 共享）
  useEffect(() => {
    const unsub = subscribe(() => setCore(getState()));
    return unsub;
  }, []);

  // 首次渲染出角色后记住：后续切换角色只用轻量提示，不再整块遮罩
  useEffect(() => {
    if (core.status === "ready") setHasFrame(true);
  }, [core.status]);

  // 挂载 canvas + 首次加载模型；卸载 detach（单例 app 保留避免重载）
  // 依赖含 enabled：关闭再打开（enabled 切换）时重新 attach，否则 canvas 不会挂回容器导致空白
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!enabled) {
      detach(el);
      return;
    }
    if (el.offsetParent === null) return; // 隐藏实例（移动 sheet）不初始化
    attach(el);
    const name = resolveLive2dModel(settings.live2d_model);
    const s = getState();
    if (
      s.status === "idle" ||
      s.status === "error" ||
      (s.status === "ready" && s.modelName !== name)
    ) {
      loadModel(name).catch(() => {});
    }
    return () => detach(el);
  }, [settings.live2d_model, enabled]);

  const retry = () => {
    loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
  };

  const pickAuto = () => {
    saveLive2dModel(LIVE2D_MODEL_AUTO);
    setIsAuto(true);
    loadModel(randomLive2dModel()).catch(() => {}); // 先随机兜底，随后 AIChat 让 AI 按记忆/知识库重新选角
    requestAutoPick();
  };

  const importCustom = async (value: string): Promise<string | null> => {
    const m = value.trim();
    if (!m) return "请输入模型名或 model.json 网址";
    const isUrl = /^https?:\/\//i.test(m);
    if (!isUrl && !/^[A-Za-z0-9_]+$/.test(m)) {
      return "输入 bestdori 模型名（如 026_casual），或粘贴第三方 model.json 网址";
    }
    // 第三方 URL 用文件名做显示名；bestdori 模型名用原名
    const list = isUrl
      ? addCustomModel(m, (m.split("/").pop() || m).slice(0, 24))
      : addCustomModel(m);
    setCustoms(list);
    return null;
  };

  const removeCustom = (model: string) => {
    setCustoms(removeCustomModel(model));
    // 删除的正好是当前保存的选择时，先清掉选择再回到默认角色，避免下次启动加载已删除模型。
    if (loadLive2dModel() === model) saveLive2dModel("");
    if (core.modelName === model) {
      loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
    }
  };

  /** 手机最早版换角色：保存选择并加载（auto 走随机 + 请求 AI 选角） */
  const pickCharacter = (model: string) => {
    if (model === LIVE2D_MODEL_AUTO) {
      pickAuto();
      return;
    }
    saveLive2dModel(model);
    loadModel(model).catch(() => {});
    setIsAuto(false);
  };

  /** 手机最早版导入：成功后立即保存并加载该模型 */
  const importLegacy = async (value: string): Promise<string | null> => {
    const err = await importCustom(value);
    if (err) return err;
    const m = value.trim();
    saveLive2dModel(m);
    loadModel(m).catch(() => {});
    setIsAuto(false);
    return null;
  };

  // 未开启 Live2D：空态提示（tab 常显，避免空白突兀）
  if (!enabled) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <svg
          className="h-10 w-10 text-gray-200 dark:text-gray-600"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 21a9 9 0 100-18 9 9 0 000 18z"
          />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9 10h.01M15 10h.01M9 14.5c.9.8 2.2 1.3 3 1.3s2.1-.5 3-1.3"
          />
        </svg>
        <p className="text-sm text-gray-400 dark:text-gray-500">
          Live2D 未开启
        </p>
        <p className="text-xs leading-relaxed text-gray-300 dark:text-gray-600">
          在对话页按{" "}
          <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            /
          </span>{" "}
          弹窗开启 Live2D 后，AI 会以虚拟形象与你互动
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 角色卡片框：圆角 + 渐变底 + 边框，容纳半身 Live2D（下半无腿也不突兀） */}
      <div
        ref={containerRef}
        className="relative m-2 min-h-0 min-w-0 flex-1 overflow-hidden rounded-card border border-line/60 bg-gradient-to-b from-surface via-sunken to-sunken"
      >
        {core.status === "loading" && !core.degraded && !hasFrame && (
          <Live2DLoading
            text={isAuto ? "正在随机挑选角色…" : "正在加载角色…"}
          />
        )}
        {/* 切换角色：保留上一帧角色，仅给一个不遮挡画面的状态提示 */}
        {core.status === "loading" && !core.degraded && hasFrame && (
          <Live2DSwitching
            text={isAuto ? "正在随机挑选角色…" : "正在切换角色…"}
          />
        )}
        {/* 静态兜底：只展示“成功渲染后的角色帧”（data:image/...）；贴图集一律拒绝 */}
        {safePoster(core.poster) && core.degraded && core.status !== "error" && (
          <img
            data-live2d-poster="1"
            src={safePoster(core.poster)}
            alt={core.modelName || "角色预览"}
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
          />
        )}
        {core.status === "error" && (
          <div className="absolute inset-0 z-[var(--z-content)] flex flex-col bg-gradient-to-b from-surface via-sunken to-sunken">
            {safePoster(core.poster) ? (
              <>
                <img
                  data-live2d-poster="1"
                  src={safePoster(core.poster)}
                  alt={core.modelName || "角色预览"}
                  draggable={false}
                  className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain opacity-70"
                />
                <div className="absolute inset-x-0 bottom-3 flex justify-center px-3">
                  <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-fg-muted shadow-soft backdrop-blur">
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
              </>
            ) : (
              <Live2DFallback
                name={characterNameOf(core.modelName || "")}
                detail={core.error}
                onRetry={retry}
                onTextOnly={requestTextOnly}
              />
            )}
          </div>
        )}
        {core.degraded && core.status !== "error" && !safePoster(core.poster) && (
          <Live2DFallback
            name={characterNameOf(core.modelName || "")}
            detail="正在恢复角色画面…"
          />
        )}
        {/* 换角色：最早版入口 —— 底部「换角色」胶囊 + 下拉面板（选择角色 / 角色资料） */}
        <Live2DCharacterPanelLegacy
          activeModel={
            core.modelName || resolveLive2dModel(settings.live2d_model)
          }
          isAuto={isAuto}
          customs={customs}
          onPick={pickCharacter}
          onImport={importLegacy}
          onRemoveCustom={removeCustom}
        />
      </div>
    </div>
  );
}
