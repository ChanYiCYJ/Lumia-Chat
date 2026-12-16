// Character Gallery：Agent 面板 Live2D tab 的角色探索页。
// 数据来自真实角色库（精选名册 / 自定义模型 / Character Engine 集合），
// 只负责展示与选择；切换仍由 Live2DStage 走原有的 save + loadModel 路径。
import { useEffect, useMemo, useState } from "react";
import {
  LIVE2D_CHARACTERS,
  THIRD_PARTY_DEMO_MODEL,
  type CustomLive2dModel,
} from "../lib/live2d";
import { normalizeAvatar } from "../lib/avatar";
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
import { CharacterProfile } from "./CharacterProfile";
import { CharacterStudio } from "./CharacterStudio";
import { chipCls, chipOff, chipOn, inputCls } from "./ui";

export interface CharacterGalleryProps {
  /** 当前正在显示/准备显示的模型名（来自 live2dCore 或已保存选择）。 */
  activeModel: string;
  /** 自动选角模式。 */
  isAuto: boolean;
  /** live2dCore 是否处于真实加载中。 */
  loading: boolean;
  /** 真实加载错误（来自 live2dCore）。 */
  error?: string;
  live2dStatus: Live2dStatus;
  /** 当前会话 id：switch_character 事务的必需参数。 */
  sessionId: string;
  /** 自定义模型（由 Live2DStage 持久化并传入）。 */
  customs: readonly CustomLive2dModel[];
  onAuto: () => void;
  onClose: () => void;
  onOpenLore: () => void;
  /** 事务成功后关闭角色页、回到聊天。 */
  onStartChat: () => void;
  /** 返回错误文案，null 表示成功。 */
  onImport: (value: string) => Promise<string | null>;
  onRemoveCustom: (model: string) => void;
}

/** 中性头像占位：只显示真实名字的首字，不伪造角色立绘。 */
function CharacterAvatar({
  entry,
  textClass = "text-xl",
}: {
  entry: CharacterGalleryEntry;
  textClass?: string;
}) {
  const src = normalizeAvatar(entry.avatarUrl);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setBroken(true)}
        className="h-full w-full object-cover"
      />
    );
  }

  const initial = entry.name.replace(/\s+/g, "").slice(0, 1) || "?";
  return (
    <div
      aria-hidden
      className="flex h-full w-full items-center justify-center bg-sunken"
    >
      <span className={`font-medium text-fg-faint ${textClass}`}>{initial}</span>
    </div>
  );
}

function SectionHeading({
  title,
  count,
}: {
  title: string;
  count?: number;
}) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
        {title}
      </h3>
      {count !== undefined && (
        <span className="text-meta text-fg-faint">{count}</span>
      )}
    </div>
  );
}

function CharacterStrip({
  title,
  entries,
  activeModel,
  emptyHint,
  onOpen,
}: {
  title: string;
  entries: readonly CharacterGalleryEntry[];
  activeModel: string;
  emptyHint: string;
  onOpen: (entry: CharacterGalleryEntry) => void;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
          {title}
        </h3>
        <span className="text-meta text-fg-faint">{entries.length}</span>
      </div>
      {entries.length === 0 ? (
        <p className="text-meta text-fg-faint">{emptyHint}</p>
      ) : (
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {entries.map((entry) => {
            const active = entry.model === activeModel;
            return (
              <button
                key={entry.model}
                type="button"
                onClick={() => onOpen(entry)}
                title={`查看 ${entry.name}`}
                className="group w-[72px] shrink-0 text-center"
              >
                <span
                  className={
                    "relative block aspect-square w-full overflow-hidden rounded-full border transition duration-[var(--dur-quick)] " +
                    (active
                      ? "border-accent/60 ring-2 ring-accent/20"
                      : "border-line group-hover:border-line-strong")
                  }
                >
                  <CharacterAvatar entry={entry} textClass="text-base" />
                </span>
                <span className="mt-1 block truncate text-meta text-fg-muted group-hover:text-fg">
                  {entry.name}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function CharacterCard({
  entry,
  active,
  favorite,
  onOpen,
  onToggleFavorite,
  onRemoveCustom,
}: {
  entry: CharacterGalleryEntry;
  active: boolean;
  favorite: boolean;
  onOpen: () => void;
  onToggleFavorite: () => void;
  onRemoveCustom?: () => void;
}) {
  return (
    <article
      className={
        "relative overflow-hidden rounded-card border bg-surface transition duration-[var(--dur-quick)] " +
        (active
          ? "border-accent/50 shadow-soft"
          : "border-line hover:border-line-strong")
      }
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`查看 ${entry.name} 详情`}
        title={`查看 ${entry.name}`}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        <div className="relative aspect-square w-full overflow-hidden bg-sunken">
          <CharacterAvatar entry={entry} />
          {active && (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-meta font-medium text-accent shadow-soft">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              使用中
            </span>
          )}
        </div>
        <div className="px-2.5 pb-2.5 pt-2">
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
          "absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full border bg-surface shadow-soft transition duration-[var(--dur-quick)] active:scale-95 " +
          (favorite
            ? "border-accent/30 text-accent"
            : "border-line text-fg-faint hover:text-fg")
        }
      >
        <svg
          className="h-4 w-4"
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
          className="absolute bottom-2 left-2 grid h-7 w-7 place-items-center rounded-full border border-line bg-surface text-fg-faint shadow-soft transition hover:text-danger-strong"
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
  onAuto,
  onClose,
  onOpenLore,
  onStartChat,
  onImport,
  onRemoveCustom,
}: CharacterGalleryProps) {
  const [characters, setCharacters] = useState<CharacterRecord[]>(
    () => [...(loadCharacterCollection()?.characters ?? [])],
  );
  const [query, setQuery] = useState("");
  const [band, setBand] = useState("all");
  const [favorites, setFavorites] = useState<string[]>(() =>
    loadFavoriteCharacters(),
  );
  const [recent, setRecent] = useState<RecentCharacterEntry[]>(() =>
    loadRecentCharacters(),
  );
  const [importOpen, setImportOpen] = useState(false);
  const [importVal, setImportVal] = useState("");
  const [importErr, setImportErr] = useState("");
  const [importing, setImporting] = useState(false);
  const [detail, setDetail] = useState<CharacterGalleryEntry | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [pendingDetailModel, setPendingDetailModel] = useState<string | null>(
    null,
  );
  /** Character Studio 管理面板 */
  const [studioOpen, setStudioOpen] = useState(false);

  // 打开角色页时把官方名册 / 自定义模型补进 CharacterStore；
  // 详情页与 switch_character 事务都只认这里的真实 CharacterRecord。
  useEffect(() => {
    const collection = ensureCharacterGalleryStore();
    if (collection) setCharacters([...collection.characters]);
  }, [customs]);

  const entries = useMemo(
    () =>
      buildCharacterGallery({
        roster: LIVE2D_CHARACTERS,
        customModels: customs,
        characters,
      }),
    [customs, characters],
  );

  const byModel = useMemo(
    () => new Map(entries.map((entry) => [entry.model, entry])),
    [entries],
  );

  const bands = useMemo(() => {
    const list: string[] = [];
    for (const entry of entries) {
      if (!list.includes(entry.band)) list.push(entry.band);
    }
    return list;
  }, [entries]);

  const filtered = useMemo(
    () => filterCharacterGallery(entries, { query, band }),
    [entries, query, band],
  );

  const favoriteEntries = useMemo(
    () =>
      favorites
        .map((model) => byModel.get(model))
        .filter((entry): entry is CharacterGalleryEntry => entry !== undefined),
    [favorites, byModel],
  );

  const recentEntries = useMemo(
    () =>
      recent
        .map((item) => byModel.get(item.model))
        .filter((entry): entry is CharacterGalleryEntry => entry !== undefined),
    [recent, byModel],
  );

  const activeEntry = byModel.get(activeModel);
  const activeName = activeEntry?.name || activeModel;
  const quickVisible = query.trim() === "" && band === "all";

  const findCharacterForEntry = (
    entry: CharacterGalleryEntry | null,
  ): CharacterRecord | null => {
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
  };
  const detailCharacter = findCharacterForEntry(detail);

  // 导入成功后，等真实自定义条目进入 entries，再打开详情（不直接切换模型）。
  useEffect(() => {
    if (!pendingDetailModel) return;
    const entry = entries.find((item) => item.model === pendingDetailModel);
    if (!entry) return;
    setPendingDetailModel(null);
    setStartError("");
    setStarting(false);
    setDetail(entry);
  }, [pendingDetailModel, entries]);

  const openDetail = (entry: CharacterGalleryEntry) => {
    setStartError("");
    setStarting(false);
    setDetail(entry);
  };

  const closeDetail = () => {
    setStartError("");
    setStarting(false);
    setDetail(null);
  };

  const startSelected = async () => {
    if (!detail || !detailCharacter || !sessionId.trim() || starting) return;
    setStarting(true);
    setStartError("");
    try {
      const result = await switchCharacterForUi({
        sessionId,
        characterId: detailCharacter.identity.characterId,
        modelId: detail.model,
      });
      if (result.ok) {
        recordRecentCharacter(detail.model);
        setStarting(false);
        onStartChat();
        return;
      }
      const rollbackNote =
        result.rollback.modelRolledBack === false
          ? " Live2D 回滚未完成，请重试。"
          : "";
      setStartError(
        (result.message || "角色切换失败，请稍后重试。") + rollbackNote,
      );
      setStarting(false);
    } catch (cause) {
      setStartError(
        cause instanceof Error && cause.message
          ? cause.message
          : "角色切换失败，请稍后重试。",
      );
      setStarting(false);
    }
  };

  // 记录真实使用：当前模型变化时写入最近使用（自动选角的实际结果同样算一次使用）。
  useEffect(() => {
    if (!activeModel) return;
    setRecent(recordRecentCharacter(activeModel));
  }, [activeModel]);

  const toggleFavorite = (model: string) => {
    setFavorites(toggleFavoriteCharacter(model));
  };

  const submitImport = async (value: string) => {
    if (importing) return;
    setImportErr("");
    setImporting(true);
    try {
      const message = await onImport(value);
      if (message) {
        setImportErr(message);
      } else {
        setImportVal("");
        setImportOpen(false);
        // 等父级 customs 与 CharacterStore 同步后自动打开新角色详情。
        setPendingDetailModel(value.trim());
      }
    } catch {
      setImportErr("导入失败，请稍后重试");
    } finally {
      setImporting(false);
    }
  };

  const statusText = isAuto
    ? loading
      ? "正在自动选角…"
      : activeName
        ? `自动选角 · 当前 ${activeName}`
        : "自动选角"
    : activeName
      ? `当前 ${activeName}`
      : "选择一个角色";

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-surface">
      <header className="flex shrink-0 items-start gap-2 border-b border-line/70 px-4 pb-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:px-6">
        <div className="mx-auto flex w-full max-w-[1080px] items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-title-sm font-semibold tracking-[-0.01em] text-fg">
              Characters
            </h2>
            <p
              className="mt-0.5 truncate text-meta text-fg-faint"
              title={statusText}
            >
              {entries.length} 位角色 · {statusText}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setStudioOpen(true)}
              title="管理角色：创建、编辑、导入导出与版本"
              className={chipCls + " shrink-0 " + chipOff}
            >
              管理
            </button>
            <button
              type="button"
              onClick={onOpenLore}
              title="角色资料"
              aria-label="角色资料"
              className="grid h-9 w-9 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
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
            <button
              type="button"
              onClick={onClose}
              title="关闭角色选择"
              aria-label="关闭角色选择"
              className="grid h-9 w-9 place-items-center rounded-full text-fg-muted transition hover:bg-sunken hover:text-fg"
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
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[1080px] space-y-5 px-4 pb-8 pt-3 sm:px-6">
          <div className="flex max-w-[560px] items-center gap-2">
            <label className="relative min-w-0 flex-1">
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
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索角色、作品或模型"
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
            <button
              type="button"
              onClick={onAuto}
              aria-pressed={isAuto}
              title="让 AI 按记忆与知识库选角"
              className={
                chipCls +
                " shrink-0 gap-1.5 " +
                (isAuto ? chipOn : chipOff)
              }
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
                  d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"
                />
              </svg>
              自动
            </button>
          </div>

          {error && (
            <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
              角色加载失败：{error}
            </p>
          )}

          {quickVisible && (
            <div className="grid gap-5 sm:grid-cols-2">
              <CharacterStrip
                title="最近使用"
                entries={recentEntries}
                activeModel={activeModel}
                emptyHint="切换过的角色会出现在这里"
                onOpen={openDetail}
              />
              <CharacterStrip
                title="收藏"
                entries={favoriteEntries}
                activeModel={activeModel}
                emptyHint="点击卡片右上角的星标即可收藏"
                onOpen={openDetail}
              />
            </div>
          )}

          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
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

          <section aria-label="角色列表">
            <SectionHeading
              title={quickVisible ? "全部角色" : "搜索结果"}
              count={filtered.length}
            />
            {filtered.length === 0 ? (
              <div className="rounded-card border border-dashed border-line px-4 py-10 text-center">
                <p className="text-sub font-medium text-fg-muted">
                  没有匹配的角色
                </p>
                <p className="mt-1 text-meta text-fg-faint">
                  试试其他关键词，或切回全部作品
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setBand("all");
                  }}
                  className={chipCls + " mt-3 " + chipOff}
                >
                  清除筛选
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2.5">
                {filtered.map((entry) => {
                  const active = entry.model === activeModel;
                  return (
                    <CharacterCard
                      key={entry.model}
                      entry={entry}
                      active={active}
                      favorite={favorites.includes(entry.model)}
                      onOpen={() => openDetail(entry)}
                      onToggleFavorite={() => toggleFavorite(entry.model)}
                      onRemoveCustom={
                        entry.source === "custom"
                          ? () => onRemoveCustom(entry.model)
                          : undefined
                      }
                    />
                  );
                })}
              </div>
            )}
          </section>

          <section
            aria-label="自定义角色"
            className="border-t border-line/70 pt-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sub font-semibold text-fg">自定义角色</h3>
                <p className="mt-0.5 text-meta leading-relaxed text-fg-faint">
                  支持 bestdori 模型名或第三方 model.json 网址
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setImportErr("");
                  setImportOpen((value) => !value);
                }}
                aria-expanded={importOpen}
                className={
                  chipCls + " shrink-0 " + (importOpen ? chipOn : chipOff)
                }
              >
                {importOpen ? "收起" : "+ 导入"}
              </button>
            </div>

            {importOpen && (
              <div className="mt-3 space-y-2">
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
                  一键导入第三方示例模型（shizuku 白无垢）
                </button>
              </div>
            )}

            <p className="mt-3 text-meta leading-relaxed text-fg-faint">
              模型来自{" "}
              <a
                href="https://bestdori.com/"
                target="_blank"
                rel="noreferrer"
                className="underline-offset-2 hover:text-fg hover:underline"
              >
                Bestdori
              </a>
              ；渲染使用{" "}
              <a
                href="https://github.com/guansss/pixi-live2d-display"
                target="_blank"
                rel="noreferrer"
                className="underline-offset-2 hover:text-fg hover:underline"
              >
                pixi-live2d-display
              </a>
              、{" "}
              <a
                href="https://www.live2d.com/"
                target="_blank"
                rel="noreferrer"
                className="underline-offset-2 hover:text-fg hover:underline"
              >
                Live2D Cubism
              </a>
              。
            </p>
          </section>
        </div>
      </div>

      {detail && (
        <>
          <button
            type="button"
            onClick={closeDetail}
            aria-label="返回角色列表"
            className="absolute inset-0 z-[var(--z-backdrop)] hidden bg-black/20 lg:block"
          />
          <CharacterProfile
            entry={detail}
            character={detailCharacter}
            characters={characters}
            sessionId={sessionId}
            activeModel={activeModel}
            live2dStatus={live2dStatus}
            live2dError={error}
            starting={starting}
            startError={startError}
            onBack={closeDetail}
            onStartChat={() => {
              void startSelected();
            }}
          />
        </>
      )}

      {studioOpen && (
        <>
          <button
            type="button"
            onClick={() => setStudioOpen(false)}
            aria-label="关闭角色管理"
            className="absolute inset-0 z-[var(--z-backdrop)] hidden bg-black/20 lg:block"
          />
          <CharacterStudio
            sessionId={sessionId}
            onClose={() => setStudioOpen(false)}
            onChanged={() => {
              const collection = loadCharacterCollection();
              if (collection) setCharacters([...collection.characters]);
            }}
          />
        </>
      )}
    </div>
  );
}
