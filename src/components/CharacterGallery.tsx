/**
 * Character Gallery：统一角色库的浏览 / 搜索 / 筛选 / 收藏 / 详情 / 切换入口。
 *
 * 信息架构：
 * - PC（≥1024）：左侧分类 · 中央网格 · 右侧资料；
 * - 平板（768–1023）：分类横条 · 中央网格 · 右侧资料；
 * - 移动（<768）：Gallery → Profile 两级页，底部主操作返回对话（第三级）。
 *
 * 切换角色只走 Agent `switch_character` 真实工具；工具成功后才加载模型并更新 UI。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CharacterAvatar } from "./CharacterArt";
import { CharacterProfile, type CharacterModelView } from "./CharacterProfile";
import { useToast } from "../lib/toast";
import { invokeCharacterTool } from "../lib/character/agent/tools";
import {
  buildCharacterCategories,
  characterModelName,
  characterSeries,
  ensureOfficialRoster,
  importCharacterModel,
  isCharacterFavorite,
  loadGalleryPrefs,
  recordCharacterRecent,
  resolveCharacterModel,
  selectCharacters,
  toggleCharacterFavorite,
  type CharacterCategory,
  type CharacterFilter,
  type CharacterGalleryPrefs,
} from "../lib/character/gallery";
import {
  applyCharacterRuntime,
  onCharacterChanged,
  resolveActiveCharacterId,
} from "../lib/character/runtime";
import { loadCharacterCollection } from "../lib/character/store";
import type { CharacterRecord } from "../lib/character/types";
import {
  resolveLive2dModel,
  THIRD_PARTY_DEMO_MODEL,
} from "../lib/live2d";
import { getState, loadModel, subscribe } from "../lib/live2dCore";

const BESTDORI_MODEL_RE = /^\d{3}_[a-z0-9_-]+$/i;

function filterKey(filter: CharacterFilter): string {
  return filter.kind === "series" ? `series:${filter.series}` : filter.kind;
}

function importedNameOf(model: string): string {
  if (BESTDORI_MODEL_RE.test(model)) return model;
  const file = model.split(/[?#]/)[0]?.split("/").pop() || "导入角色";
  return file.replace(/\.model3?\.json$/i, "").replace(/\.json$/i, "") || "导入角色";
}

function isImportableModel(value: string): boolean {
  return BESTDORI_MODEL_RE.test(value) || /^https?:\/\//i.test(value);
}

function CategoryButton({
  category,
  active,
  onClick,
}: {
  category: CharacterCategory;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "flex min-h-11 w-full shrink-0 items-center justify-between gap-2 rounded-control px-3 text-left text-sub transition " +
        (active
          ? "bg-accent-soft font-medium text-accent"
          : "text-fg-muted hover:bg-sunken hover:text-fg")
      }
    >
      <span className="min-w-0 truncate">{category.label}</span>
      <span className={"shrink-0 text-meta " + (active ? "text-accent/80" : "text-fg-faint")}>
        {category.count}
      </span>
    </button>
  );
}

function CategoryNav({
  categories,
  activeKey,
  onChange,
}: {
  categories: readonly CharacterCategory[];
  activeKey: string;
  onChange: (filter: CharacterFilter) => void;
}) {
  const primary = categories.filter((item) => item.group === "primary");
  const series = categories.filter((item) => item.group === "series");
  return (
    <div className="flex flex-col gap-0.5">
      {primary.map((category) => (
        <CategoryButton
          key={category.key}
          category={category}
          active={category.key === activeKey}
          onClick={() => onChange(category.filter)}
        />
      ))}
      {series.length > 0 && (
        <p className="px-3 pb-1 pt-4 text-meta font-medium uppercase tracking-wide text-fg-faint">
          作品
        </p>
      )}
      {series.map((category) => (
        <CategoryButton
          key={category.key}
          category={category}
          active={category.key === activeKey}
          onClick={() => onChange(category.filter)}
        />
      ))}
    </div>
  );
}

function CategoryChips({
  categories,
  activeKey,
  onChange,
}: {
  categories: readonly CharacterCategory[];
  activeKey: string;
  onChange: (filter: CharacterFilter) => void;
}) {
  return (
    <div className="no-scrollbar flex gap-2 overflow-x-auto px-3 pb-3 sm:px-4 lg:hidden">
      {categories.map((category) => {
        const active = category.key === activeKey;
        return (
          <button
            key={category.key}
            type="button"
            onClick={() => onChange(category.filter)}
            className={
              "flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sub transition " +
              (active
                ? "bg-accent-soft font-medium text-accent"
                : "bg-sunken text-fg-muted hover:text-fg")
            }
          >
            <span>{category.label}</span>
            <span className={active ? "text-accent/80" : "text-fg-faint"}>{category.count}</span>
          </button>
        );
      })}
    </div>
  );
}

function CharacterCard({
  character,
  active,
  favorite,
  eager,
  onSelect,
  onToggleFavorite,
}: {
  character: CharacterRecord;
  active: boolean;
  favorite: boolean;
  eager?: boolean;
  onSelect: () => void;
  onToggleFavorite: () => void;
}) {
  return (
    <div className="group relative min-w-0">
      <button
        type="button"
        onClick={onSelect}
        className="block w-full min-w-0 text-left"
        aria-label={`查看 ${character.identity.name} 的资料`}
      >
        <div className="relative aspect-[3/4] overflow-hidden rounded-card bg-sunken">
          <CharacterAvatar
            character={character}
            eager={eager}
            className="h-full w-full transition duration-[var(--dur-base)] group-hover:scale-[1.02]"
          />
          {active && (
            <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-surface/95 px-2.5 py-1 text-meta font-medium text-fg shadow-soft">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              使用中
            </span>
          )}
        </div>
        <div className="px-0.5 pt-2.5">
          <p className="truncate text-sub font-medium text-fg">{character.identity.name}</p>
          <p className="mt-0.5 truncate text-meta text-fg-faint">{characterSeries(character)}</p>
        </div>
      </button>
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? "取消收藏" : "收藏角色"}
        aria-pressed={favorite}
        className={
          "absolute right-1.5 top-1.5 grid h-11 w-11 place-items-center rounded-full bg-surface/95 shadow-soft transition active:scale-95 " +
          (favorite ? "text-warning-strong" : "text-fg-muted hover:text-fg")
        }
      >
        <svg
          className="h-4 w-4"
          viewBox="0 0 24 24"
          fill={favorite ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4.5l2.35 4.76 5.25.77-3.8 3.7.9 5.23L12 16.48 7.3 18.96l.9-5.23-3.8-3.7 5.25-.77L12 4.5z" />
        </svg>
      </button>
    </div>
  );
}

function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-[220px] flex-col items-center justify-center rounded-card bg-surface px-6 py-10 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-sunken text-fg-faint">
        <svg
          className="h-6 w-6"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="6.5" />
          <path d="M20 20l-4.2-4.2" />
        </svg>
      </span>
      <p className="mt-3 text-sub font-medium text-fg">{title}</p>
      <p className="mt-1 max-w-[36ch] text-meta leading-relaxed text-fg-faint">{hint}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function CharacterGallery({
  open,
  onClose,
  onStartChat,
  sessionId,
  pageId,
  defaultModel,
}: {
  open: boolean;
  onClose: () => void;
  /** 关闭面板回到对话（移动端第三级「Chat」）。 */
  onStartChat: () => void;
  sessionId: string;
  pageId: number;
  /** 站点/本地兜底模型（用于没有角色状态时反推当前角色）。 */
  defaultModel: string;
}) {
  const { toast } = useToast();
  const [collection, setCollection] = useState<readonly CharacterRecord[]>([]);
  const [prefs, setPrefs] = useState<CharacterGalleryPrefs>(() => loadGalleryPrefs());
  const [filter, setFilter] = useState<CharacterFilter>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [activeId, setActiveId] = useState("");
  const [core, setCore] = useState(() => getState());
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | undefined>();
  const [mobileView, setMobileView] = useState<"gallery" | "profile">("gallery");
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 768,
  );
  const [importOpen, setImportOpen] = useState(false);
  const [importValue, setImportValue] = useState("");
  const [importError, setImportError] = useState("");

  // 断点：卡片点击是否进入移动端第二级页
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 打开时读取统一角色库（新用户在此 seed 官方名册），并定位当前角色
  useEffect(() => {
    if (!open) return;
    const seeded = ensureOfficialRoster();
    const list = seeded?.characters ?? loadCharacterCollection()?.characters ?? [];
    setCollection(list);
    const nextPrefs = loadGalleryPrefs();
    setPrefs(nextPrefs);
    setFilter({ kind: "all" });
    setQuery("");
    setSwitchError(undefined);
    setSwitching(false);
    setMobileView("gallery");
    setImportOpen(false);
    setImportError("");
    setImportValue("");
    setCore(getState());
    const runtimeModel = getState().modelName || resolveLive2dModel(defaultModel);
    const current = resolveActiveCharacterId(list, sessionId, runtimeModel);
    setActiveId(current);
    setSelectedId(current || list[0]?.identity.characterId || "");
  }, [open, sessionId, defaultModel]);

  // 真实运行时状态（加载 / 失败 / 降级）
  useEffect(() => {
    if (!open) return;
    const unsub = subscribe(() => setCore(getState()));
    return unsub;
  }, [open]);

  // 其他入口（AI 工具、另一个 Gallery 实例）切换角色后刷新
  useEffect(() => {
    return onCharacterChanged((event) => {
      setActiveId(event.characterId);
      const latest = loadCharacterCollection();
      if (latest) setCollection(latest.characters);
      setPrefs(loadGalleryPrefs());
      setSwitchError(undefined);
    });
  }, []);

  const categories = useMemo(
    () => buildCharacterCategories(collection, prefs),
    [collection, prefs],
  );
  const activeKey = filterKey(filter);
  const visible = useMemo(
    () => selectCharacters(collection, prefs, filter, query, activeId),
    [collection, prefs, filter, query, activeId],
  );
  const selected = collection.find((item) => item.identity.characterId === selectedId) || null;
  const activeCharacter =
    collection.find((item) => item.identity.characterId === activeId) || null;
  const recentCharacters = useMemo(
    () =>
      prefs.recent
        .map((entry) => collection.find((item) => item.identity.characterId === entry.id))
        .filter((item): item is CharacterRecord => !!item)
        .slice(0, 7),
    [prefs.recent, collection],
  );
  const filterLabel =
    categories.find((item) => item.key === activeKey)?.label || "全部角色";
  const showMobileProfile = isMobile && mobileView === "profile" && !!selected;
  const emptyTitle = query.trim()
    ? "没有匹配的角色"
    : filter.kind === "recent"
      ? "还没有最近使用"
      : filter.kind === "favorites"
        ? "还没有收藏"
        : "这个分类还没有角色";
  const emptyHint = query.trim()
    ? "换一个关键词，或清空搜索查看全部角色。"
    : filter.kind === "recent"
      ? "选择一次角色后，它会出现在这里，方便快速回到最近的角色。"
      : filter.kind === "favorites"
        ? "点角色卡片右上角的星标即可收藏。"
        : "可以从右上角导入 bestdori 模型或第三方 model.json。";

  const modelView: CharacterModelView = useMemo(() => {
    if (!selected) return { state: "none", label: "未选择", modelName: "" };
    const name = characterModelName(selected);
    const modelRef = resolveCharacterModel(selected);
    if (!modelRef || !name) {
      return { state: "none", label: "未配置", modelName: "" };
    }
    const isActive = selected.identity.characterId === activeId;
    if (!isActive) return { state: "idle", label: "待选择", modelName: name };
    if (core.modelName === name) {
      if (core.status === "loading") return { state: "loading", label: "加载中", modelName: name };
      if (core.status === "error") {
        return {
          state: "error",
          label: "加载失败",
          modelName: name,
          detail: core.error,
        };
      }
      if (core.status === "ready") {
        return {
          state: "ready",
          label: core.degraded ? "降级就绪" : "已加载",
          modelName: name,
          ...(core.degraded ? { degraded: true } : {}),
        };
      }
    }
    return {
      state: "idle",
      label: core.status === "loading" ? "切换中" : "准备加载",
      modelName: name,
    };
  }, [selected, activeId, core.modelName, core.status, core.error, core.degraded]);

  const selectCharacter = useCallback(
    (character: CharacterRecord) => {
      setSelectedId(character.identity.characterId);
      setSwitchError(undefined);
      if (window.innerWidth < 768) setMobileView("profile");
    },
    [],
  );

  const changeFilter = useCallback((next: CharacterFilter) => {
    setFilter(next);
  }, []);

  const toggleFavorite = useCallback((characterId: string) => {
    setPrefs(toggleCharacterFavorite(characterId));
  }, []);

  /** 重试当前选中角色的模型加载（不重复调用 switch_character）。 */
  const retryModel = useCallback(async () => {
    if (!selected) return;
    const name = characterModelName(selected);
    if (!name) return;
    setSwitchError(undefined);
    setSwitching(true);
    try {
      await loadModel(name);
    } catch {
      /* 错误统一从 live2dCore 状态读取 */
    } finally {
      setSwitching(false);
    }
    const state = getState();
    if (state.status === "error" && state.modelName === name) {
      setSwitchError(`模型加载失败：${state.error || "未知错误"}`);
    }
  }, [selected]);

  /** 开始交流：真实 switch_character → 运行时加载 → 成功回到对话。 */
  const startCharacter = useCallback(async () => {
    if (!selected || switching) return;
    const characterId = selected.identity.characterId;
    const modelName = characterModelName(selected);
    setSwitchError(undefined);

    // 已是当前角色：只处理模型加载 / 直接回到对话
    if (characterId === activeId) {
      if (modelName && !(core.modelName === modelName && core.status === "ready")) {
        setSwitching(true);
        try {
          await loadModel(modelName);
        } catch {
          /* 错误统一从 live2dCore 状态读取 */
        } finally {
          setSwitching(false);
        }
        const state = getState();
        if (state.status === "error" && state.modelName === modelName) {
          setSwitchError(`模型加载失败：${state.error || "未知错误"}`);
          return;
        }
      }
      setPrefs(recordCharacterRecent(characterId));
      onStartChat();
      onClose();
      return;
    }

    setSwitching(true);
    try {
      const result = await invokeCharacterTool(
        "switch_character",
        { characterId },
        { pageId, sessionId, permission: "write" },
      );
      if (!result.ok) {
        setSwitchError(result.text || "角色切换失败");
        return;
      }
      setActiveId(characterId);
      setPrefs(recordCharacterRecent(characterId));
      setCollection(loadCharacterCollection()?.characters ?? collection);

      const outcome = await applyCharacterRuntime(characterId, { characters: collection });
      if (!outcome) {
        setSwitchError("角色已切换，但读取角色模型失败。");
        return;
      }
      if (outcome.loadError) {
        setSwitchError(`角色已切换，但模型加载失败：${outcome.loadError}`);
        return;
      }
      if (!outcome.modelName) {
        toast("该角色未配置 Live2D 模型，已切换为文字角色");
      }
      onStartChat();
      onClose();
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : String(error));
    } finally {
      setSwitching(false);
    }
  }, [
    selected,
    switching,
    activeId,
    core.modelName,
    core.status,
    pageId,
    sessionId,
    onStartChat,
    onClose,
    collection,
    toast,
  ]);

  const skipModel = useCallback(() => {
    if (selected) setPrefs(recordCharacterRecent(selected.identity.characterId));
    onStartChat();
    onClose();
  }, [selected, onStartChat, onClose]);

  const submitImport = useCallback(
    (value: string) => {
      const model = value.trim();
      if (!isImportableModel(model)) {
        setImportError("输入 bestdori 模型名（如 026_casual）或 https 开头的 model.json 网址");
        return;
      }
      const outcome = importCharacterModel({ model, name: importedNameOf(model) });
      if (!outcome) {
        setImportError("导入失败：存储不可用或模型格式不支持");
        return;
      }
      setCollection(outcome.collection.characters);
      setSelectedId(outcome.character.identity.characterId);
      setFilter({ kind: "all" });
      setQuery("");
      setImportOpen(false);
      setImportValue("");
      setImportError("");
      if (window.innerWidth < 768) setMobileView("profile");
      toast(`已导入「${outcome.character.identity.name}」`);
    },
    [toast],
  );

  if (!open || typeof document === "undefined") return null;

  const profilePane = selected ? (
    <CharacterProfile
      character={selected}
      active={selected.identity.characterId === activeId}
      favorite={isCharacterFavorite(prefs, selected.identity.characterId)}
      switching={switching}
      {...(switchError ? { switchError } : {})}
      model={modelView}
      onToggleFavorite={() => toggleFavorite(selected.identity.characterId)}
      onStart={() => void startCharacter()}
      onRetryModel={() => void retryModel()}
      onSkipModel={skipModel}
    />
  ) : null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)] flex h-[100dvh] w-full flex-col overflow-hidden bg-bg pt-[env(safe-area-inset-top)] text-fg">
      {/* 顶部：标题 / 搜索 / 导入 / 关闭 */}
      <header className="shrink-0 border-b border-line/70 bg-bg">
        <div className="flex min-h-14 items-center gap-2 px-3 sm:px-4 lg:px-6">
          {showMobileProfile && (
            <button
              type="button"
              onClick={() => setMobileView("gallery")}
              aria-label="返回角色列表"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
          <div className="min-w-0 shrink-0">
            <h1 className="truncate text-body font-semibold tracking-[-0.01em] text-fg">
              {showMobileProfile && selected ? selected.identity.name : "角色"}
            </h1>
            <p className="hidden truncate text-meta text-fg-faint sm:block">
              {activeCharacter
                ? `当前使用：${activeCharacter.identity.name}`
                : `${collection.length} 个角色 · 统一角色库`}
            </p>
          </div>
          <label className="ml-2 hidden min-w-0 max-w-sm flex-1 items-center gap-2 rounded-control bg-sunken px-3 md:flex">
            <svg
              className="h-4 w-4 shrink-0 text-fg-faint"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="M20 20l-4.2-4.2" />
            </svg>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索名字、作品、标签…"
              className="h-11 min-w-0 flex-1 bg-transparent text-sub text-fg outline-none placeholder:text-fg-faint"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg-faint hover:text-fg"
              >
                ×
              </button>
            )}
          </label>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              aria-label="导入模型"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-control border border-border-control px-3 text-sub font-medium text-fg transition hover:bg-sunken"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span className="hidden sm:inline">导入模型</span>
              <span className="sm:hidden">导入</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭角色库"
              className="grid h-11 w-11 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
        {/* 移动端搜索行 */}
        {!showMobileProfile && (
          <div className="flex items-center gap-2 px-3 pb-2.5 sm:px-4 md:hidden">
            <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-control bg-sunken px-3">
              <svg
                className="h-4 w-4 shrink-0 text-fg-faint"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="6.5" />
                <path d="M20 20l-4.2-4.2" />
              </svg>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索角色"
                className="min-w-0 flex-1 bg-transparent text-sub text-fg outline-none placeholder:text-fg-faint"
              />
            </label>
          </div>
        )}
        {/* 平板/移动：分类横条 */}
        {!showMobileProfile && (
          <CategoryChips categories={categories} activeKey={activeKey} onChange={changeFilter} />
        )}
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* 三栏主体（移动端在 Profile 页隐藏） */}
        <div className={"min-h-0 flex-1 " + (showMobileProfile ? "hidden md:flex" : "flex")}>
          {/* 左侧分类（PC） */}
          <aside className="hidden w-[188px] shrink-0 overflow-y-auto overscroll-contain border-r border-line/70 px-2.5 py-4 lg:block">
            <CategoryNav categories={categories} activeKey={activeKey} onChange={changeFilter} />
          </aside>

          {/* 中央网格 */}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(32px,env(safe-area-inset-bottom))] pt-4 sm:px-4 lg:px-5">
            {recentCharacters.length > 0 && filter.kind === "all" && !query.trim() && (
              <div className="mb-6">
                <div className="flex items-baseline justify-between">
                  <h2 className="text-sub font-semibold text-fg">最近使用</h2>
                  <span className="text-meta text-fg-faint">{recentCharacters.length}</span>
                </div>
                <div className="no-scrollbar mt-2 flex gap-2 overflow-x-auto pb-1">
                  {recentCharacters.map((character) => (
                    <button
                      key={character.identity.characterId}
                      type="button"
                      onClick={() => selectCharacter(character)}
                      className="flex w-[92px] shrink-0 flex-col items-center gap-1.5 rounded-control p-2 text-center transition hover:bg-sunken"
                    >
                      <CharacterAvatar
                        character={character}
                        eager
                        className="h-14 w-14 rounded-full"
                      />
                      <span className="w-full truncate text-meta text-fg-muted">
                        {character.identity.name}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="min-w-0 truncate text-sub font-semibold text-fg">
                {query.trim() ? `搜索「${query.trim()}」` : filterLabel}
              </h2>
              <span className="shrink-0 text-meta text-fg-faint">{visible.length} 个</span>
            </div>

            {visible.length > 0 ? (
              <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-2 xl:grid-cols-4">
                {visible.map((character, index) => (
                  <CharacterCard
                    key={character.identity.characterId}
                    character={character}
                    active={character.identity.characterId === activeId}
                    favorite={isCharacterFavorite(prefs, character.identity.characterId)}
                    eager={index < 8}
                    onSelect={() => selectCharacter(character)}
                    onToggleFavorite={() => toggleFavorite(character.identity.characterId)}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                title={emptyTitle}
                hint={emptyHint}
                action={
                  query.trim() ? (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="min-h-11 rounded-control border border-border-control px-4 text-sub text-fg transition hover:bg-sunken"
                    >
                      清空搜索
                    </button>
                  ) : filter.kind === "recent" || filter.kind === "favorites" ? (
                    <button
                      type="button"
                      onClick={() => setFilter({ kind: "all" })}
                      className="min-h-11 rounded-control border border-border-control px-4 text-sub text-fg transition hover:bg-sunken"
                    >
                      查看全部角色
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setImportOpen(true)}
                      className="min-h-11 rounded-control bg-brand px-4 text-sub font-medium text-on-brand"
                    >
                      导入模型
                    </button>
                  )
                }
              />
            )}
          </div>

          {/* 右侧资料（PC / 平板） */}
          <aside className="hidden min-h-0 w-[300px] shrink-0 border-l border-line/70 md:flex xl:w-[340px]">
            {profilePane || (
              <div className="grid h-full w-full place-items-center px-8 text-center">
                <div>
                  <p className="text-sub font-medium text-fg">选择一个角色</p>
                  <p className="mt-1 text-meta leading-relaxed text-fg-faint">
                    查看介绍、性格、语言风格、背景与人物关系
                  </p>
                </div>
              </div>
            )}
          </aside>
        </div>

        {/* 移动端第二级：Profile */}
        {showMobileProfile && (
          <div className="absolute inset-0 z-[var(--z-content)] min-h-0 bg-surface md:hidden">
            {profilePane}
          </div>
        )}
      </div>

      {/* 导入模型弹窗：轻量居中，不铺满、不嵌套卡片 */}
      {importOpen && (
        <div className="fixed inset-0 z-[var(--z-popover)] grid place-items-center bg-black/25 px-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="character-import-title"
            className="w-full max-w-[420px] rounded-card bg-surface p-5 shadow-float"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="character-import-title" className="text-body font-semibold text-fg">
                  导入模型
                </h2>
                <p className="mt-1 text-meta leading-relaxed text-fg-faint">
                  支持 bestdori 模型名或第三方 Cubism model.json 网址。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                aria-label="关闭导入"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg-muted hover:bg-sunken hover:text-fg"
              >
                ×
              </button>
            </div>
            <label className="mt-4 block">
              <span className="text-meta font-medium text-fg-muted">模型名 / 网址</span>
              <input
                autoFocus
                value={importValue}
                onChange={(event) => setImportValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitImport(importValue);
                }}
                placeholder="026_casual 或 https://…/model.json"
                className="mt-1.5 h-11 w-full rounded-control border border-border-control bg-surface px-3 text-sub text-fg outline-none focus:border-accent"
              />
            </label>
            {importError && (
              <p className="mt-2 text-meta leading-relaxed text-danger-strong" role="alert">
                {importError}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => submitImport(importValue)}
                className="min-h-11 rounded-control bg-brand px-4 text-sub font-medium text-on-brand"
              >
                导入
              </button>
              <button
                type="button"
                onClick={() => submitImport(THIRD_PARTY_DEMO_MODEL)}
                className="min-h-11 rounded-control border border-border-control px-4 text-sub text-fg transition hover:bg-sunken"
              >
                第三方示例
              </button>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="min-h-11 rounded-control px-3 text-sub text-fg-muted transition hover:bg-sunken hover:text-fg"
              >
                取消
              </button>
            </div>
            <p className="mt-3 text-meta leading-relaxed text-fg-faint">
              导入后只加入角色库，不会自动切换；在资料页点击「开始交流」才会调用
              switch_character。
            </p>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
