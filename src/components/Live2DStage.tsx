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
import { loadLore } from "../lib/live2dLore";
import { CharacterGallery } from "./CharacterGallery";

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

/** Live2D 角色设定详情：分项展示世界观/性格/人物资料/朋友关系（深度思考 + 网络搜索生成） */
function LoreDetail() {
  const { settings } = useSite();
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  useEffect(() => {
    // 用新对象引用触发重渲染：即使 live2dCore state 对象没变（如档案生成完成后的
    // emitLive2dState 通知），也强制 LoreDetail 重渲染重新读 loadLore 显示新档案
    const unsub = subscribe(() => setCore({ ...getState() }));
    return unsub;
  }, []);
  const model = core.modelName || resolveLive2dModel(settings.live2d_model);
  const lore = loadLore(model);
  const name = characterNameOf(model);
  if (!lore) {
    return (
      <div className="px-3 py-3">
        <div className="flex items-center gap-1.5 pb-1.5">
          <span className="text-xs font-semibold text-gray-400">
            角色设定
          </span>
        </div>
        <div className="rounded-xl border border-dashed border-gray-200 p-4 text-center dark:border-gray-700">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-300">
            暂无「{name}」的角色设定档案
          </p>
          <p className="mt-1 text-xs text-gray-400">
            首次会结合网络搜索与深度思考，自动生成完整的世界观与人物资料
          </p>
        </div>
      </div>
    );
  }
  const rows = (
    [
      ["世界观", lore.world],
      ["性格", lore.personality],
      ["语气", lore.tone],
      ["背景故事", lore.background],
      ["喜好与擅长", lore.likes],
      ["朋友与关系", lore.relations],
      ["资料要点", lore.notes],
    ] as [string, string][]
  ).filter(([, v]) => v && v.trim());
  return (
    <div className="px-3 py-3">
      <div className="flex items-center gap-1.5 pb-1.5">
        <svg
          className="h-3.5 w-3.5 text-gray-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
          />
        </svg>
        <span className="text-xs font-semibold text-gray-400">
          角色设定
        </span>
        <span className="ml-auto truncate text-xs text-gray-400">
          {name}
        </span>
      </div>
      <div className="space-y-1.5">
        {rows.map(([label, text]) => (
          <div
            key={label}
            className="rounded-lg bg-gray-50/60 px-2.5 py-2 dark:bg-gray-800/40"
          >
            <p className="text-xs font-semibold text-gray-400">{label}</p>
            <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-gray-700 dark:text-gray-300">
              {text}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Live2DStage({ enabled = true }: { enabled?: boolean }) {
  const { settings } = useSite();
  const containerRef = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  /** 是否已经有可显示的模型帧：区分「首次加载」与「切换角色」，切换时不再用整块加载态盖住角色 */
  const [hasFrame, setHasFrame] = useState(() => hasRenderedModel());
  /** 角色/资料下拉面板开关 */
  const [panelOpen, setPanelOpen] = useState(false);
  /** 面板内容：gallery=角色探索页 / lore=角色资料 */
  const [panelView, setPanelView] = useState<"gallery" | "lore">("gallery");
  /** 本次切换的目标模型（用于卡片上的真实切换态） */
  const [pendingModel, setPendingModel] = useState<string | null>(null);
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

  // 切换完成/失败后清除卡片切换态；只认目标模型，避免旧模型 ready 时误清。
  useEffect(() => {
    if (!pendingModel) return;
    if (core.status === "error") {
      setPendingModel(null);
      return;
    }
    if (core.status === "ready" && core.modelName === pendingModel) {
      setPendingModel(null);
    }
  }, [core.status, core.modelName, pendingModel]);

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

  const pickChar = (model: string): Promise<boolean> => {
    if (model === LIVE2D_MODEL_AUTO) {
      saveLive2dModel(LIVE2D_MODEL_AUTO);
      setIsAuto(true);
      setPendingModel(null);
      loadModel(randomLive2dModel()).catch(() => {}); // 先随机兜底，随后 AIChat 让 AI 按记忆/知识库重新选角
      requestAutoPick();
      return Promise.resolve(true);
    }
    saveLive2dModel(model);
    setIsAuto(false);
    setPendingModel(model);
    return loadModel(model).then(
      () => true,
      () => false,
    );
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
    const ok = await pickChar(m);
    return ok ? null : "加载失败：网址无效或不是 Cubism2 model.json";
  };

  const removeCustom = (model: string) => {
    setCustoms(removeCustomModel(model));
    // 删除的正好是当前保存的选择时，先清掉选择再回到默认角色，避免下次启动加载已删除模型。
    if (loadLive2dModel() === model) saveLive2dModel("");
    if (core.modelName === model) {
      loadModel(resolveLive2dModel(settings.live2d_model)).catch(() => {});
    }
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
        {/* 换角色：舞台内只保留一个入口胶囊；打开后是**全屏 Explorer 页**，
            不再用 320×267 浮层压住角色下半身（移动端原遮挡 33.9%）。 */}
        <div
          className={
            panelOpen
              ? "fixed inset-0 z-[var(--z-modal)] flex flex-col bg-surface"
              : "absolute inset-x-0 bottom-6 z-[var(--z-sticky)] flex flex-col items-center px-3"
          }
        >
          {panelOpen && (
            <div className="relative flex h-full min-h-0 w-full animate-[kfade_0.18s_ease-out] flex-col overflow-hidden bg-surface">
              {panelView === "gallery" ? (
                <CharacterGallery
                  activeModel={
                    core.modelName ||
                    (isAuto ? "" : resolveLive2dModel(settings.live2d_model))
                  }
                  isAuto={isAuto}
                  loading={core.status === "loading"}
                  switchingModel={
                    core.status === "loading" ? pendingModel : null
                  }
                  error={core.status === "error" ? core.error : undefined}
                  customs={customs}
                  onSelect={(model) => {
                    void pickChar(model);
                  }}
                  onAuto={() => {
                    void pickChar(LIVE2D_MODEL_AUTO);
                  }}
                  onClose={() => {
                    setPanelOpen(false);
                    setPanelView("gallery");
                  }}
                  onOpenLore={() => setPanelView("lore")}
                  onImport={importCustom}
                  onRemoveCustom={removeCustom}
                />
              ) : (
                <div className="flex h-full min-h-0 w-full flex-col bg-surface">
                  <div className="flex shrink-0 items-center gap-2 border-b border-line/70 px-4 py-3 sm:px-6">
                    <div className="mx-auto flex w-full max-w-[1080px] items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPanelView("gallery")}
                        title="返回角色列表"
                        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-meta text-fg-muted transition hover:bg-sunken hover:text-fg"
                      >
                        <svg
                          className="h-3.5 w-3.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M15.75 19.5L8.25 12l7.5-7.5"
                          />
                        </svg>
                        返回
                      </button>
                      <h2 className="min-w-0 flex-1 truncate text-title-sm font-semibold tracking-[-0.01em] text-fg">
                        角色资料
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setPanelOpen(false);
                          setPanelView("gallery");
                        }}
                        title="关闭角色资料"
                        aria-label="关闭角色资料"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
                      >
                        <svg
                          className="h-4 w-4"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    <div className="mx-auto w-full max-w-[760px]">
                      <LoreDetail />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          {!panelOpen && (
          <button
            onClick={() => setPanelOpen((v) => !v)}
            className="group flex max-w-full animate-[kfade_0.3s_ease-out] items-center gap-1.5 rounded-full border border-gray-200/80 bg-white/95 px-3 py-2 text-sm text-gray-600 shadow-sm backdrop-blur transition hover:border-gray-300 hover:bg-white hover:shadow active:scale-[0.98] dark:border-gray-700 dark:bg-gray-800/95 dark:text-gray-300"
            title="切换角色 / 角色资料"
          >
            <svg
              className="h-4 w-4 shrink-0 text-gray-400 transition group-hover:text-gray-600 dark:text-gray-500"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"
              />
            </svg>
            {isAuto && (
              <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-xs leading-none text-gray-500 dark:bg-gray-700 dark:text-gray-300">
                自动
              </span>
            )}
            <svg
              className={
                "h-4 w-4 shrink-0 text-gray-400 transition-transform group-hover:text-gray-600 dark:text-gray-500 " +
                (panelOpen ? "rotate-180" : "")
              }
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 8.25l-7.5 7.5-7.5-7.5"
              />
            </svg>
          </button>
          )}
        </div>
      </div>
    </div>
  );
}
