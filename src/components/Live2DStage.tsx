// Live2D 舞台（Agent 面板 Live2D tab 内容）
// 角色即 AI 化身：动作/表情由 AIChat 通过 live2dCore.setEmotion 驱动（AI 根据对话情境控制）。
// 本文件只负责渲染状态与「角色库」入口；角色选择 / 资料统一由 CharacterGallery 承载。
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
  characterNameOf,
  resolveLive2dModel,
} from "../lib/live2d";
import { CharacterAvatar } from "./CharacterArt";
import { CharacterGallery } from "./CharacterGallery";
import {
  ensureOfficialRoster,
  findCharacterByModel,
} from "../lib/character/gallery";
import { onCharacterChanged, resolveActiveCharacterId } from "../lib/character/runtime";
import type { CharacterRecord } from "../lib/character/types";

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

export function Live2DStage({
  enabled = true,
  sessionId = "",
  pageId = 0,
  onStartChat,
}: {
  enabled?: boolean;
  sessionId?: string;
  pageId?: number;
  /** 从角色资料点击「开始交流」后回到对话（关闭 Agent 面板） */
  onStartChat?: () => void;
}) {
  const { settings } = useSite();
  const containerRef = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Live2dCoreState>(() => getState());
  /** 是否已经有可显示的模型帧：区分「首次加载」与「切换角色」，切换时不再用整块加载态盖住角色 */
  const [hasFrame, setHasFrame] = useState(() => hasRenderedModel());
  const [galleryOpen, setGalleryOpen] = useState(false);
  /** 统一角色库 + 当前会话角色（角色身份来自 Character Engine，不再用模型名列表） */
  const [library, setLibrary] = useState<{
    characters: readonly CharacterRecord[];
    activeId: string;
  }>({ characters: [], activeId: "" });

  // 读取统一角色库（新用户在此 seed 官方名册），并定位当前角色
  useEffect(() => {
    const characters = ensureOfficialRoster()?.characters ?? [];
    const model = getState().modelName || resolveLive2dModel(settings.live2d_model);
    setLibrary({
      characters,
      activeId: resolveActiveCharacterId(characters, sessionId, model),
    });
  }, [sessionId, settings.live2d_model]);

  // 订阅核心状态（加载/错误，与 AIChat 共享）
  useEffect(() => {
    const unsub = subscribe(() => setCore(getState()));
    return unsub;
  }, []);

  // 首次渲染出角色后记住：后续切换角色只用轻量提示，不再整块遮罩
  useEffect(() => {
    if (core.status === "ready") setHasFrame(true);
  }, [core.status]);

  // 当前角色：会话选择 → 全局选择 → 实际加载的模型反推（全部经统一角色库校验）
  useEffect(() => {
    setLibrary((current) => ({
      characters: current.characters,
      activeId: resolveActiveCharacterId(current.characters, sessionId, core.modelName),
    }));
  }, [core.modelName, sessionId]);

  // AI 工具 / Gallery 切换角色后刷新当前角色
  useEffect(
    () =>
      onCharacterChanged((event) => {
        const characters = ensureOfficialRoster()?.characters ?? [];
        setLibrary({ characters, activeId: event.characterId });
      }),
    [],
  );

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

  const currentModel = core.modelName || resolveLive2dModel(settings.live2d_model);
  const currentCharacter =
    library.characters.find((item) => item.identity.characterId === library.activeId) ||
    findCharacterByModel(library.characters, currentModel);
  const currentName = currentCharacter?.identity.name || characterNameOf(currentModel);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 角色卡片框：圆角 + 渐变底 + 边框，容纳半身 Live2D（下半无腿也不突兀） */}
      <div
        ref={containerRef}
        className="relative m-2 min-h-0 min-w-0 flex-1 overflow-hidden rounded-card border border-line/60 bg-gradient-to-b from-surface via-sunken to-sunken"
      >
        {core.status === "loading" && !core.degraded && !hasFrame && (
          <Live2DLoading text="正在加载角色…" />
        )}
        {/* 切换角色：保留上一帧角色，仅给一个不遮挡画面的状态提示 */}
        {core.status === "loading" && !core.degraded && hasFrame && (
          <Live2DSwitching text="正在切换角色…" />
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
                  <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-fg-muted shadow-soft">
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
                name={currentName}
                detail={core.error}
                onRetry={retry}
                onTextOnly={requestTextOnly}
              />
            )}
          </div>
        )}
        {core.degraded && core.status !== "error" && !safePoster(core.poster) && (
          <Live2DFallback
            name={currentName}
            detail="正在恢复角色画面…"
          />
        )}
        {/* 角色库入口：只保留一个清晰胶囊，点开后是全屏 Gallery/Profile，不再用浮层压住角色。 */}
        <div className="absolute inset-x-0 bottom-4 z-[var(--z-sticky)] flex justify-center px-3">
          <button
            type="button"
            onClick={() => setGalleryOpen(true)}
            className="group flex min-h-12 max-w-full items-center gap-2 rounded-full border border-line bg-surface px-3 text-left shadow-soft transition hover:border-line-strong active:scale-[0.99]"
            title="打开角色库"
          >
            {currentCharacter ? (
              <CharacterAvatar character={currentCharacter} eager className="h-8 w-8 rounded-full" />
            ) : (
              <span className="grid h-8 w-8 place-items-center rounded-full bg-sunken text-fg-faint">
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="8" r="3.2" />
                  <path d="M5.5 19c.9-3 3.4-4.6 6.5-4.6s5.6 1.6 6.5 4.6" />
                </svg>
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-sub font-medium text-fg">{currentName}</span>
              <span className="block text-meta text-fg-faint">角色库 · 资料与切换</span>
            </span>
            <svg
              className="h-4 w-4 shrink-0 text-fg-faint transition group-hover:text-fg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
      </div>

      <CharacterGallery
        open={galleryOpen}
        onClose={() => setGalleryOpen(false)}
        onStartChat={() => {
          setGalleryOpen(false);
          // 移动端第三级 = 对话页，需要收起 Agent sheet；桌面端保留右侧 Live2D 舞台。
          if (typeof window !== "undefined" && window.innerWidth < 1024) onStartChat?.();
        }}
        sessionId={sessionId}
        pageId={pageId}
        defaultModel={settings.live2d_model}
      />
    </div>
  );
}
