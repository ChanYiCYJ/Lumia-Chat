// Character Gallery：紧凑的 Live2D 角色选择面板（聊天页角色卡片 / Agent 面板共用）。
// ------------------------------------------------------------------
// 设计目标：
// - 卡片网格 + 搜索 + 分类 + 收藏/最近，代替原先「全屏角色目录」；
// - 选中与切换分离：点卡片只选中，底部「切换角色」才真正提交事务；
// - 当前使用中 / 已收藏 / 加载状态分别有明确标识；
// - 桌面居中对话框，窄屏底部 Sheet；Escape / 背景 / 关闭按钮均可退出。
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  LIVE2D_CHARACTERS,
  THIRD_PARTY_DEMO_MODEL,
  type CustomLive2dModel,
} from "../lib/live2d";
import {
  buildCharacterGallery,
  filterCharacterGallery,
  loadFavoriteCharacters,
  loadRecentCharacters,
  recordRecentCharacter,
  toggleFavoriteCharacter,
  type CharacterGalleryEntry,
  type RecentCharacterEntry,
} from "../lib/character/gallery";
import { characterModelName } from "../lib/character/modelRef";
import {
  ensureCharacterGalleryStore,
  loadCharacterCollection,
} from "../lib/character/store";
import type { CharacterRecord } from "../lib/character/types";
import type { Live2dStatus } from "../lib/live2dCore";
import { switchCharacterForUi } from "../lib/live2dCharacterSwitch";
import { CharacterAvatar } from "./CharacterAvatar";
import { CharacterStudio } from "./CharacterStudio";
import { SegmentedControl, chipCls, chipOff, chipOn, inputCls } from "./ui";

export interface CharacterGalleryProps {
  /** 当前正在使用 / 准备使用的模型名。 */
  activeModel: string;
  /** AI 自动选角模式。 */
  isAuto: boolean;
  /** live2dCore 是否处于真实加载中。 */
  loading: boolean;
  /** 真实加载错误。 */
  error?: string;
  live2dStatus: Live2dStatus;
  /** 当前会话 id：switch_character 事务的必需参数。 */
  sessionId: string;
  /** 自定义模型（由 Live2DStage 持久化并传入）。 */
  customs: readonly CustomLive2dModel[];
  /** 关闭面板。 */
  onClose: () => void;
  /** 切换成功后关闭面板、回到聊天。 */
  onStartChat: () => void;
  /** 切换成功后的模型回调（聊天页卡片即时更新）。 */
  onSwitched?: (model: string) => void;
  /** 让 AI 按记忆与知识库自动选角。 */
  onAuto?: () => void;
  /** 打开角色资料（仅 Agent 面板提供）。 */
  onOpenLore?: () => void;
  /** 显示「管理」（Character Studio）入口。 */
  showManage?: boolean;
  /** 导入自定义模型（仅 Agent 面板提供）。 */
  onImport?: (value: string) => Promise<string | null>;
  onRemoveCustom?: (model: string) => void;
}

type Tab = "all" | "favorites" | "recent";

function SectionEmpty({
  onClear,
}: {
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
      <svg
        viewBox="0 0 64 64"
        className="h-12 w-12 text-fg-faint"
        fill="none"
        aria-hidden="true"
      >
        <rect
          x="7"
          y="13"
          width="38"
          height="30"
          rx="8"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeDasharray="3 3"
          opacity="0.55"
        />
        <circle
          cx="42"
          cy="40"
          r="10"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path
          d="M49.5 47.5L57 55"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M18 23h16M18 30h10"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.5"
        />
      </svg>
      <p className="text-sub font-medium text-fg-muted">没有匹配的角色</p>
      <p className="text-meta text-fg-faint">换个关键词，或清除当前筛选</p>
      <button type="button" onClick={onClear} className={chipCls + " mt-1 " + chipOff}>
        清除筛选
      </button>
    </div>
  );
}

function CharacterCard({
  entry,
  active,
  selected,
  favorite,
  onSelect,
  onToggleFavorite,
  onRemoveCustom,
}: {
  entry: CharacterGalleryEntry;
  active: boolean;
  selected: boolean;
  favorite: boolean;
  onSelect: () => void;
  onToggleFavorite: () => void;
  onRemoveCustom?: () => void;
}) {
  return (
    <article
      className={
        "relative overflow-hidden rounded-card border bg-surface transition duration-[var(--dur-quick)] ease-out " +
        (selected
          ? "border-fg ring-1 ring-[var(--tone-ring-neutral)]"
          : "border-line hover:border-line-strong hover:shadow-[var(--tone-shadow-xs)]")
      }
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`选择 ${entry.name}${active ? "（当前使用中）" : ""}`}
        title={`${entry.name} · ${entry.band}`}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        <div className="relative aspect-square w-full overflow-hidden bg-sunken">
          <CharacterAvatar
            name={entry.name}
            model={entry.model}
            src={entry.avatarUrl}
          />
          {active && (
            <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-[6px] border border-line bg-surface px-1.5 py-0.5 text-meta font-medium leading-4 text-fg shadow-[var(--tone-shadow-xs)]">
              <span className="h-1.5 w-1.5 rounded-full bg-fg" />
              使用中
            </span>
          )}
        </div>
        <div className="px-2 pb-2 pt-1.5">
          <p className="truncate text-sub font-medium text-fg" title={entry.name}>
            {entry.name}
          </p>
          <p
            className="mt-0.5 truncate text-meta text-fg-faint"
            title={entry.band}
          >
            {entry.band}
          </p>
        </div>
      </button>

      <button
        type="button"
        onClick={onToggleFavorite}
        aria-pressed={favorite}
        aria-label={favorite ? `取消收藏 ${entry.name}` : `收藏 ${entry.name}`}
        title={favorite ? "取消收藏" : "收藏"}
        className={
          "absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-[8px] border bg-surface shadow-[var(--tone-shadow-xs)] transition duration-[var(--dur-quick)] active:scale-95 " +
          (favorite
            ? "border-line-strong text-fg"
            : "border-line text-fg-faint hover:text-fg")
        }
      >
        <svg
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill={favorite ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.562.562 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.562.562 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
          />
        </svg>
      </button>

      {onRemoveCustom && (
        <button
          type="button"
          onClick={onRemoveCustom}
          aria-label={`移除自定义模型 ${entry.name}`}
          title="移除自定义模型"
          className="absolute bottom-[42px] right-1.5 grid h-6 w-6 place-items-center rounded-[6px] border border-line bg-surface text-fg-faint shadow-[var(--tone-shadow-xs)] transition hover:text-danger-strong"
        >
          <svg
            className="h-3 w-3"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </article>
  );
}

export function CharacterGallery({
  activeModel,
  isAuto,
  loading,
  error,
  live2dStatus,
  sessionId,
  customs,
  onClose,
  onStartChat,
  onSwitched,
  onAuto,
  onOpenLore,
  showManage = false,
  onImport,
  onRemoveCustom,
}: CharacterGalleryProps) {
  const [characters, setCharacters] = useState<CharacterRecord[]>(
    () => [...(loadCharacterCollection()?.characters ?? [])],
  );
  const [query, setQuery] = useState("");
  const [band, setBand] = useState("all");
  const [tab, setTab] = useState<Tab>("all");
  const [favorites, setFavorites] = useState<string[]>(() =>
    loadFavoriteCharacters(),
  );
  const [recent, setRecent] = useState<RecentCharacterEntry[]>(() =>
    loadRecentCharacters(),
  );
  const [selectedModel, setSelectedModel] = useState(activeModel);
  const [starting, setStarting] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [studioOpen, setStudioOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importVal, setImportVal] = useState("");
  const [importErr, setImportErr] = useState("");
  const [importing, setImporting] = useState(false);
  const [pendingSelectModel, setPendingSelectModel] = useState<string | null>(
    null,
  );

  const searchRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<Element | null>(null);

  // 打开面板时补一次角色库（官方名册 / 自定义模型），详情与切换事务都只认这里的真实记录。
  useEffect(() => {
    const collection = ensureCharacterGalleryStore();
    if (collection) setCharacters([...collection.characters]);
  }, [customs]);

  // 焦点：打开时聚焦搜索，关闭后还给触发元素。
  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    const timer = window.setTimeout(() => {
      searchRef.current?.focus({ preventScroll: true });
    }, 20);
    return () => {
      window.clearTimeout(timer);
      const previous = restoreFocusRef.current;
      if (previous instanceof HTMLElement) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  // Escape 关闭；Studio 打开时让 Studio 自己处理。
  useEffect(() => {
    if (studioOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, studioOpen]);

  // 官方名册 + 自定义模型 + Character Engine 集合合并成一份可切换条目。
  const allEntries = useMemo(
    () =>
      buildCharacterGallery({
        roster: LIVE2D_CHARACTERS,
        customModels: customs,
        characters,
      }),
    [customs, characters],
  );

  const byModel = useMemo(
    () => new Map(allEntries.map((entry) => [entry.model, entry])),
    [allEntries],
  );

  const bands = useMemo(() => {
    const list: string[] = [];
    for (const entry of allEntries) {
      if (!list.includes(entry.band)) list.push(entry.band);
    }
    return list;
  }, [allEntries]);

  const scopedEntries = useMemo(() => {
    if (tab === "favorites") {
      return favorites
        .map((model) => byModel.get(model))
        .filter((entry): entry is CharacterGalleryEntry => entry !== undefined);
    }
    if (tab === "recent") {
      return recent
        .map((item) => byModel.get(item.model))
        .filter((entry): entry is CharacterGalleryEntry => entry !== undefined);
    }
    return allEntries;
  }, [tab, favorites, recent, byModel, allEntries]);

  const filtered = useMemo(
    () => filterCharacterGallery(scopedEntries, { query, band }),
    [scopedEntries, query, band],
  );

  // 官方名册中的角色可能还没有 CharacterRecord（首次打开时 ensure 已补入）。
  // 查找时同时按 characterId 与模型名匹配，保证切换事务能拿到真实角色。
  function findCharacterForEntry(
    entry: CharacterGalleryEntry | null,
  ): CharacterRecord | null {
    if (!entry) return null;
    if (entry.characterId) {
      const byId = characters.find(
        (item) => item.identity.characterId === entry.characterId,
      );
      if (byId) return byId;
    }
    return (
      characters.find((item) =>
        item.appearance.models.some(
          (model) => characterModelName(model) === entry.model,
        ),
      ) ?? null
    );
  }

  const activeEntry = byModel.get(activeModel);
  const activeName = activeEntry?.name || activeModel || "未选择";
  const selectedEntry = byModel.get(selectedModel) ?? null;
  const selectedCharacter = findCharacterForEntry(selectedEntry);
  const selectedIsActive = selectedEntry?.model === activeModel;
  const canSwitch =
    !!selectedEntry &&
    !!selectedCharacter &&
    sessionId.trim() !== "" &&
    !starting &&
    !selectedIsActive;

  // 导入成功后，等新条目进入列表再选中它（不自动切换模型）。
  useEffect(() => {
    if (!pendingSelectModel) return;
    const entry = byModel.get(pendingSelectModel);
    if (!entry) return;
    setPendingSelectModel(null);
    setSelectedModel(entry.model);
    setTab("all");
  }, [pendingSelectModel, byModel]);

  // 记录真实使用：当前模型变化时写入最近使用。
  useEffect(() => {
    if (!activeModel) return;
    setRecent(recordRecentCharacter(activeModel));
  }, [activeModel]);

  // 外部切换（例如舞台自动选角）后，如果当前没有选中项，跟随当前角色。
  useEffect(() => {
    if (!selectedModel) setSelectedModel(activeModel);
  }, [activeModel, selectedModel]);

  const refreshCharacters = () => {
    const collection = loadCharacterCollection();
    if (collection) setCharacters([...collection.characters]);
  };

  const toggleFavorite = (model: string) => {
    setFavorites(toggleFavoriteCharacter(model));
  };

  const startSelected = async () => {
    if (!selectedEntry || !selectedCharacter || !canSwitch) return;
    setStarting(true);
    setSwitchError("");
    try {
      const result = await switchCharacterForUi({
        sessionId,
        characterId: selectedCharacter.identity.characterId,
        modelId: selectedEntry.model,
      });
      if (result.ok) {
        setRecent(recordRecentCharacter(selectedEntry.model));
        setStarting(false);
        onSwitched?.(selectedEntry.model);
        onStartChat();
        return;
      }
      const rollbackNote =
        result.rollback.modelRolledBack === false
          ? " Live2D 回滚未完成，请重试。"
          : "";
      setSwitchError(
        (result.message || "角色切换失败，请稍后重试。") + rollbackNote,
      );
      setStarting(false);
    } catch (cause) {
      setSwitchError(
        cause instanceof Error && cause.message
          ? cause.message
          : "角色切换失败，请稍后重试。",
      );
      setStarting(false);
    }
  };

  const submitImport = async (value: string) => {
    if (importing || !onImport) return;
    const model = value.trim();
    if (!model) {
      setImportErr("请输入模型名或 model.json 网址");
      return;
    }
    setImportErr("");
    setImporting(true);
    try {
      const message = await onImport(model);
      if (message) {
        setImportErr(message);
      } else {
        setImportVal("");
        setImportOpen(false);
        setPendingSelectModel(model);
      }
    } catch {
      setImportErr("导入失败，请稍后重试");
    } finally {
      setImporting(false);
    }
  };

  const isCurrentLoading = loading || live2dStatus === "loading";
  const isCurrentError = live2dStatus === "error" || Boolean(error);
  const statusText = isAuto
    ? isCurrentLoading
      ? "AI 正在选角…"
      : `AI 自动选角 · ${activeName}`
    : isCurrentError
      ? "角色加载失败"
      : activeModel
        ? `当前 ${activeName}`
        : "尚未选择角色";

  const clearFilters = () => {
    setQuery("");
    setBand("all");
    setTab("all");
  };

  const tabOptions: { value: Tab; label: string }[] = [
    { value: "all", label: `全部 ${allEntries.length}` },
    { value: "favorites", label: `收藏 ${favorites.length}` },
    { value: "recent", label: `最近 ${recent.length}` },
  ];

  const modal = createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-end justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭角色选择"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-[var(--tone-scrim)] backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="选择 Live2D 角色"
        className="relative flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-sheet border border-line bg-surface shadow-float animate-[kslideUp_0.24s_var(--ease-soft)] sm:max-h-[min(86dvh,720px)] sm:max-w-[760px] sm:rounded-card sm:animate-[kpop_0.2s_var(--ease-soft)]"
      >
        <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong sm:hidden" />

        <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-2 sm:px-5">
          <div className="min-w-0 flex-1">
            <h2 className="text-title-sm font-semibold tracking-[-0.01em] text-fg">
              选择角色
            </h2>
            <p className="mt-0.5 truncate text-meta text-fg-faint" title={statusText}>
              {statusText}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onAuto && (
              <button
                type="button"
                onClick={onAuto}
                aria-pressed={isAuto}
                title="让 AI 按记忆与知识库选角"
                className={
                  chipCls + " h-8 px-2.5 " + (isAuto ? chipOn : chipOff)
                }
              >
                自动选角
              </button>
            )}
            {onImport && (
              <button
                type="button"
                onClick={() => {
                  setImportErr("");
                  setImportOpen((value) => !value);
                }}
                aria-expanded={importOpen}
                className={
                  chipCls + " h-8 px-2.5 " + (importOpen ? chipOn : chipOff)
                }
              >
                导入
              </button>
            )}
            {showManage && (
              <button
                type="button"
                onClick={() => setStudioOpen(true)}
                title="管理角色：创建、编辑、导入导出与版本"
                className={chipCls + " h-8 px-2.5 " + chipOff}
              >
                管理
              </button>
            )}
            {onOpenLore && (
              <button
                type="button"
                onClick={onOpenLore}
                title="角色资料"
                aria-label="角色资料"
                className="grid h-8 w-8 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
                  />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="关闭角色选择"
              aria-label="关闭角色选择"
              className="grid h-8 w-8 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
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
        </header>

        <div className="shrink-0 space-y-2 px-4 pb-2 pt-1 sm:px-5">
          {isCurrentError && (
            <div className="rounded-control border border-line bg-surface px-3 py-2">
              <p className="text-meta leading-relaxed text-fg">
                角色暂不可用，文字对话不受影响。
              </p>
              {error && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-meta text-fg-muted">
                    查看详情
                  </summary>
                  <p className="mt-1 break-words font-mono text-meta leading-snug text-fg-muted">
                    {error}
                  </p>
                </details>
              )}
            </div>
          )}

          <label className="relative block">
            <span className="sr-only">搜索角色</span>
            <svg
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-faint"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 21l-4.35-4.35m1.6-5.4a7 7 0 11-14 0 7 7 0 0114 0z"
              />
            </svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索角色、乐队或模型"
              aria-label="搜索角色"
              className={inputCls + " pl-9 pr-9"}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-fg-faint transition hover:bg-sunken hover:text-fg"
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </label>

          {importOpen && onImport && (
            <div className="space-y-1.5 rounded-control border border-line bg-surface p-2">
              <div className="flex gap-2">
                <input
                  value={importVal}
                  onChange={(event) => setImportVal(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void submitImport(importVal);
                  }}
                  placeholder="模型名 或 model.json 网址"
                  aria-label="自定义模型名或网址"
                  className={inputCls}
                />
                <button
                  type="button"
                  onClick={() => void submitImport(importVal)}
                  disabled={importing || importVal.trim() === ""}
                  className="shrink-0 rounded-control bg-brand px-3 py-2 text-xs font-medium text-on-brand transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {importing ? "导入中…" : "导入"}
                </button>
              </div>
              {importErr && (
                <p className="text-meta leading-relaxed text-danger-strong">
                  {importErr}
                </p>
              )}
              <button
                type="button"
                disabled={importing}
                onClick={() => void submitImport(THIRD_PARTY_DEMO_MODEL)}
                className="text-meta text-fg-muted underline-offset-2 transition hover:text-fg hover:underline disabled:opacity-40"
              >
                导入第三方示例模型（shizuku 白无垢）
              </button>
            </div>
          )}

          <SegmentedControl
            value={tab}
            options={tabOptions}
            onChange={setTab}
            label="角色分类"
          />

          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            <button
              type="button"
              onClick={() => setBand("all")}
              aria-pressed={band === "all"}
              className={
                chipCls + " shrink-0 " + (band === "all" ? chipOn : chipOff)
              }
            >
              全部
            </button>
            {bands.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setBand(item)}
                aria-pressed={band === item}
                className={
                  chipCls + " shrink-0 " + (band === item ? chipOn : chipOff)
                }
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-5">
          {filtered.length === 0 ? (
            <SectionEmpty onClear={clearFilters} />
          ) : (
            <div
              aria-label="角色列表"
              className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 sm:gap-2.5"
            >
              {filtered.map((entry) => (
                <CharacterCard
                  key={entry.model}
                  entry={entry}
                  active={entry.model === activeModel}
                  selected={entry.model === selectedModel}
                  favorite={favorites.includes(entry.model)}
                  onSelect={() => {
                    setSwitchError("");
                    setSelectedModel(entry.model);
                  }}
                  onToggleFavorite={() => toggleFavorite(entry.model)}
                  onRemoveCustom={
                    onRemoveCustom && entry.source === "custom"
                      ? () => {
                          onRemoveCustom(entry.model);
                          if (selectedModel === entry.model) {
                            setSelectedModel(activeModel);
                          }
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )}
        </div>

        <footer className="shrink-0 border-t border-line/70 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-5">
          {switchError && (
            <p className="mb-2 rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
              {switchError}
            </p>
          )}
          {selectedEntry ? (
            <div className="flex items-center gap-2.5">
              <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[10px] border border-line/70 bg-sunken">
                <CharacterAvatar
                  name={selectedEntry.name}
                  model={selectedEntry.model}
                  src={selectedEntry.avatarUrl}
                />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sub font-medium text-fg">
                  {selectedEntry.name}
                </p>
                <p className="truncate text-meta text-fg-faint">
                  {selectedIsActive
                    ? "当前使用中"
                    : sessionId.trim() === ""
                      ? "当前会话尚未建立，暂不能切换"
                      : selectedCharacter
                        ? `${selectedEntry.band} · 点击右侧切换`
                        : "该角色尚未建立档案，暂不能切换"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void startSelected()}
                disabled={!canSwitch}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control bg-brand px-3.5 py-2 text-sm font-medium text-on-brand transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {starting && (
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-on-brand/30 border-t-on-brand" />
                )}
                {starting
                  ? "切换中…"
                  : selectedIsActive
                    ? "当前使用中"
                    : "切换角色"}
              </button>
            </div>
          ) : (
            <p className="py-1 text-meta text-fg-faint">在上方选择一个角色</p>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );

  return (
    <>
      {modal}
      {studioOpen &&
        createPortal(
          <div className="fixed inset-0 z-[var(--z-modal)]">
            <CharacterStudio
              sessionId={sessionId}
              onClose={() => {
                setStudioOpen(false);
                refreshCharacters();
              }}
              onChanged={refreshCharacters}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
