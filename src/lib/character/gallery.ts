/**
 * Character Gallery 数据层（UI 只读辅助 + 收藏/最近使用 + 官方名册 seed + 模型导入）。
 * ------------------------------------------------------------------
 * 设计约束：
 * - 角色身份、模型、资料全部来自 Character Engine store（`kimo_characters_v1`），
 *   这里不维护第二套角色数据；收藏/最近使用只是 UI 偏好，单独 key。
 * - 头像/立绘只使用真实资源：bestdori 角色卡图/立绘，或角色记录里显式配置的 avatarUrl。
 *   没有真实资源时返回 null，由 UI 显示中性占位，不拼接、不伪造。
 * - 官方名册 seed 复用 Phase 1 的迁移纯函数，保证 characterId / 模型来源与迁移完全一致。
 */

import { normalizeAvatar } from "../avatar";
import { LIVE2D_CHARACTERS } from "../live2d";
import { migrateLegacyCharacters, type LegacyCharacterSnapshot } from "./migrate";
import {
  loadCharacterCollection,
  saveCharacterCollection,
} from "./store";
import type {
  CharacterCollectionRecord,
  CharacterModelRef,
  CharacterRecord,
  CharacterSource,
} from "./types";

/** 收藏 / 最近使用偏好（只属于 Gallery，不承载角色身份）。 */
export const CHARACTER_GALLERY_PREFS_KEY = "kimo_character_gallery_v1";
export const CHARACTER_RECENT_LIMIT = 12;

export interface CharacterRecentEntry {
  readonly id: string;
  readonly ts: number;
}

export interface CharacterGalleryPrefs {
  readonly schemaVersion: 1;
  readonly favorites: readonly string[];
  readonly recent: readonly CharacterRecentEntry[];
}

export type CharacterFilter =
  | { readonly kind: "all" }
  | { readonly kind: "recent" }
  | { readonly kind: "favorites" }
  | { readonly kind: "official" }
  | { readonly kind: "custom" }
  | { readonly kind: "series"; readonly series: string };

export interface CharacterCategory {
  /** 稳定的 UI key（用 filter 序列化）。 */
  readonly key: string;
  readonly label: string;
  readonly filter: CharacterFilter;
  readonly count: number;
  /** primary=全部/最近/收藏/来源；series=作品。 */
  readonly group: "primary" | "series";
}

export interface ImportCharacterModelInput {
  readonly model: string;
  readonly name?: string;
  readonly now?: number;
}

export interface ImportCharacterModelOutcome {
  readonly collection: CharacterCollectionRecord;
  readonly character: CharacterRecord;
  /** 是否新增了模型（角色已存在但模型首次挂载时也为 true）。 */
  readonly changed: boolean;
}

const BESTDORI_MODEL_RE = /^\d{3}_[a-z0-9_-]+$/i;
const BESTDORI_DIGITS_RE = /^(\d{3})_/;
const OFFICIAL_ID_RE = /^official-(\d{3})$/;

const EMPTY_LEGACY_SNAPSHOT: LegacyCharacterSnapshot = {
  lore: [],
  customModels: [],
  selectedModel: "",
  personaMode: "role",
  loreToKb: false,
  legacyKeys: [],
};

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clean(value: string | undefined | null): string {
  return (value || "").trim();
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((item) => clean(item) !== ""))];
}

// ---- 收藏 / 最近使用 ----

function normalizePrefs(raw: unknown): CharacterGalleryPrefs {
  if (!isRecord(raw)) return { schemaVersion: 1, favorites: [], recent: [] };
  const favorites = Array.isArray(raw["favorites"])
    ? uniqueStrings(raw["favorites"].filter((item): item is string => typeof item === "string"))
    : [];
  const recent: CharacterRecentEntry[] = [];
  if (Array.isArray(raw["recent"])) {
    for (const item of raw["recent"]) {
      if (!isRecord(item)) continue;
      const id = typeof item["id"] === "string" ? item["id"].trim() : "";
      const ts = typeof item["ts"] === "number" && Number.isFinite(item["ts"]) ? item["ts"] : 0;
      if (!id || recent.some((entry) => entry.id === id)) continue;
      recent.push({ id, ts });
    }
  }
  recent.sort((a, b) => b.ts - a.ts);
  return {
    schemaVersion: 1,
    favorites,
    recent: recent.slice(0, CHARACTER_RECENT_LIMIT),
  };
}

export function loadGalleryPrefs(): CharacterGalleryPrefs {
  const raw = safeGet(CHARACTER_GALLERY_PREFS_KEY);
  if (!raw) return { schemaVersion: 1, favorites: [], recent: [] };
  try {
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return { schemaVersion: 1, favorites: [], recent: [] };
  }
}

export function saveGalleryPrefs(prefs: CharacterGalleryPrefs): boolean {
  return safeSet(CHARACTER_GALLERY_PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
}

export function isCharacterFavorite(prefs: CharacterGalleryPrefs, characterId: string): boolean {
  return prefs.favorites.includes(characterId);
}

export function toggleCharacterFavorite(characterId: string): CharacterGalleryPrefs {
  const id = clean(characterId);
  const current = loadGalleryPrefs();
  if (!id) return current;
  const favorites = current.favorites.includes(id)
    ? current.favorites.filter((item) => item !== id)
    : [id, ...current.favorites];
  const next: CharacterGalleryPrefs = { ...current, favorites };
  saveGalleryPrefs(next);
  return normalizePrefs(next);
}

export function recordCharacterRecent(
  characterId: string,
  now: number = Date.now(),
): CharacterGalleryPrefs {
  const id = clean(characterId);
  const current = loadGalleryPrefs();
  if (!id) return current;
  const recent = [
    { id, ts: now },
    ...current.recent.filter((item) => item.id !== id),
  ].slice(0, CHARACTER_RECENT_LIMIT);
  const next: CharacterGalleryPrefs = { ...current, recent };
  saveGalleryPrefs(next);
  return normalizePrefs(next);
}

// ---- 官方名册 seed ----

/**
 * 保证统一角色库至少包含官方名册。
 *
 * 新用户没有旧 Live2D 数据时 `ensureCharacterStore()` 不会写入任何 key；
 * Gallery 首次打开时用同一套迁移纯函数生成官方角色（无档案），
 * 这样 UI 不依赖 `LIVE2D_CHARACTERS` 的第二套列表，也不会覆盖已有角色。
 */
export function ensureOfficialRoster(now: number = Date.now()): CharacterCollectionRecord | null {
  const existing = loadCharacterCollection();
  const seeded = migrateLegacyCharacters(EMPTY_LEGACY_SNAPSHOT, LIVE2D_CHARACTERS, now).collection;
  if (!existing) {
    return saveCharacterCollection(seeded) ? seeded : null;
  }
  const known = new Set(existing.characters.map((item) => item.identity.characterId));
  const missing = seeded.characters.filter((item) => !known.has(item.identity.characterId));
  if (missing.length === 0) return existing;
  const merged: CharacterCollectionRecord = {
    ...existing,
    characters: [...existing.characters, ...missing],
    updatedAt: new Date(now).toISOString(),
  };
  return saveCharacterCollection(merged) ? merged : existing;
}

// ---- 角色 → 模型 / 资源 ----

export function characterModelKey(model: CharacterModelRef): string {
  if (model.source.type === "bestdori") return `bestdori:${model.source.modelName}`;
  if (model.source.type === "url") return `url:${model.source.url}`;
  return `local:${model.source.path}`;
}

export function resolveCharacterModel(character: CharacterRecord): CharacterModelRef | null {
  const models = character.appearance.models;
  if (models.length === 0) return null;
  const defaultId = clean(character.appearance.defaultModelId);
  if (defaultId) {
    const byId = models.find((item) => item.modelId === defaultId);
    if (byId) return byId;
  }
  return models.find((item) => item.default === true) ?? models[0] ?? null;
}

/** 传给 Live2D Runtime 的模型名/URL；无模型返回 ""。 */
export function characterModelName(character: CharacterRecord): string {
  const model = resolveCharacterModel(character);
  if (!model) return "";
  if (model.source.type === "bestdori") return model.source.modelName;
  if (model.source.type === "url") return model.source.url;
  return model.source.path;
}

/** bestdori 资源编号（角色 001 → res001001）；自定义/第三方无此编号。 */
function bestdoriResourceId(character: CharacterRecord): string | null {
  for (const model of character.appearance.models) {
    if (model.source.type !== "bestdori") continue;
    const digits = BESTDORI_DIGITS_RE.exec(model.source.modelName)?.[1];
    if (digits) return `res${digits}001`;
  }
  for (const legacy of character.metadata.legacyModelNames || []) {
    const digits = BESTDORI_DIGITS_RE.exec(legacy)?.[1];
    if (digits) return `res${digits}001`;
  }
  const idMatch = OFFICIAL_ID_RE.exec(character.identity.characterId);
  return idMatch ? `res${idMatch[1]}001` : null;
}

/** 真实头像：优先角色记录里的 avatarUrl，否则 bestdori 角色卡图；没有就 null。 */
export function characterAvatarUrl(character: CharacterRecord): string | null {
  const configured = normalizeAvatar(character.profile.avatarUrl);
  if (configured) return configured;
  const resource = bestdoriResourceId(character);
  return resource
    ? `/api/live2d/asset/jp/characters/resourceset/${resource}_rip/card_normal.png`
    : null;
}

/** 真实立绘：优先 avatarUrl，否则 bestdori 透明立绘；没有就 null。 */
export function characterPortraitUrl(character: CharacterRecord): string | null {
  const configured = normalizeAvatar(character.profile.avatarUrl);
  if (configured) return configured;
  const resource = bestdoriResourceId(character);
  return resource
    ? `/api/live2d/asset/jp/characters/resourceset/${resource}_rip/trim_normal.png`
    : null;
}

export function characterSeries(character: CharacterRecord): string {
  return clean(character.profile.series) || "未归属作品";
}

export function characterTagline(character: CharacterRecord): string {
  return clean(character.profile.tagline) || clean(character.profile.description);
}

export function characterSourceLabel(source: CharacterSource): string {
  if (source === "official") return "官方";
  if (source === "custom") return "自定义";
  if (source === "imported") return "导入";
  return "AI 辅助";
}

/** 当前 Live2D 模型对应的角色（用于没有会话/全局选择时的真实回退）。 */
export function findCharacterByModel(
  characters: readonly CharacterRecord[],
  modelName: string,
): CharacterRecord | null {
  const target = clean(modelName);
  if (!target) return null;
  for (const character of characters) {
    for (const model of character.appearance.models) {
      const name =
        model.source.type === "bestdori"
          ? model.source.modelName
          : model.source.type === "url"
            ? model.source.url
            : model.source.path;
      if (name === target) return character;
    }
  }
  return null;
}

// ---- 分类 / 搜索 / 排序 ----

function matchesQuery(character: CharacterRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    character.identity.name,
    ...(character.identity.aliases || []),
    character.profile.series,
    character.profile.tagline,
    character.profile.description,
    ...(character.profile.tags || []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function filterByCategory(
  characters: readonly CharacterRecord[],
  filter: CharacterFilter,
  prefs: CharacterGalleryPrefs,
): CharacterRecord[] {
  if (filter.kind === "recent") {
    const order = new Map(prefs.recent.map((item, index) => [item.id, index]));
    return characters
      .filter((character) => order.has(character.identity.characterId))
      .sort(
        (a, b) =>
          (order.get(a.identity.characterId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.identity.characterId) ?? Number.MAX_SAFE_INTEGER),
      );
  }
  if (filter.kind === "favorites") {
    const favorites = new Set(prefs.favorites);
    return characters.filter((character) => favorites.has(character.identity.characterId));
  }
  if (filter.kind === "official") {
    return characters.filter((character) => character.identity.source === "official");
  }
  if (filter.kind === "custom") {
    return characters.filter((character) => character.identity.source !== "official");
  }
  if (filter.kind === "series") {
    return characters.filter((character) => characterSeries(character) === filter.series);
  }
  return [...characters];
}

function sortCharacters(
  characters: readonly CharacterRecord[],
  filter: CharacterFilter,
  prefs: CharacterGalleryPrefs,
  activeId: string,
): CharacterRecord[] {
  const favorites = new Set(prefs.favorites);
  const sourceOrder = (character: CharacterRecord): number =>
    character.identity.source === "official" ? 0 : 1;
  const list = [...characters];
  if (filter.kind === "recent") return list;
  list.sort((a, b) => {
    if (a.identity.characterId === activeId) return -1;
    if (b.identity.characterId === activeId) return 1;
    const favA = favorites.has(a.identity.characterId);
    const favB = favorites.has(b.identity.characterId);
    if (favA !== favB) return favA ? -1 : 1;
    const bySource = sourceOrder(a) - sourceOrder(b);
    if (bySource !== 0) return bySource;
    const bySeries = characterSeries(a).localeCompare(characterSeries(b), "zh");
    if (bySeries !== 0) return bySeries;
    return a.identity.name.localeCompare(b.identity.name, "zh");
  });
  return list;
}

/** Gallery 唯一的列表计算入口：分类 → 搜索 → 排序。 */
export function selectCharacters(
  characters: readonly CharacterRecord[],
  prefs: CharacterGalleryPrefs,
  filter: CharacterFilter,
  query: string,
  activeId: string,
): CharacterRecord[] {
  const filtered = filterByCategory(characters, filter, prefs).filter((character) =>
    matchesQuery(character, query),
  );
  return sortCharacters(filtered, filter, prefs, activeId);
}

export function buildCharacterCategories(
  characters: readonly CharacterRecord[],
  prefs: CharacterGalleryPrefs,
): CharacterCategory[] {
  const favorites = new Set(prefs.favorites);
  const seriesCount = new Map<string, number>();
  let official = 0;
  for (const character of characters) {
    if (character.identity.source === "official") official += 1;
    const series = characterSeries(character);
    seriesCount.set(series, (seriesCount.get(series) || 0) + 1);
  }
  const categories: CharacterCategory[] = [
    { key: "all", label: "全部角色", filter: { kind: "all" }, count: characters.length, group: "primary" },
    {
      key: "recent",
      label: "最近使用",
      filter: { kind: "recent" },
      count: prefs.recent.filter((item) =>
        characters.some((character) => character.identity.characterId === item.id),
      ).length,
      group: "primary",
    },
    {
      key: "favorites",
      label: "我的收藏",
      filter: { kind: "favorites" },
      count: characters.filter((character) => favorites.has(character.identity.characterId)).length,
      group: "primary",
    },
    {
      key: "official",
      label: "官方角色",
      filter: { kind: "official" },
      count: official,
      group: "primary",
    },
    {
      key: "custom",
      label: "自定义与导入",
      filter: { kind: "custom" },
      count: characters.length - official,
      group: "primary",
    },
  ];
  const series = [...seriesCount.entries()].sort((a, b) => {
    if (a[0] === "未归属作品") return 1;
    if (b[0] === "未归属作品") return -1;
    return a[0].localeCompare(b[0], "zh");
  });
  for (const [name, count] of series) {
    categories.push({
      key: `series:${name}`,
      label: name,
      filter: { kind: "series", series: name },
      count,
      group: "series",
    });
  }
  return categories;
}

// ---- 导入模型（写入统一角色库，并保留旧 key 兼容） ----

function inputModelKey(model: string): string {
  if (BESTDORI_MODEL_RE.test(model)) return `bestdori:${model}`;
  if (/^https?:\/\//i.test(model)) return `url:${model}`;
  return "";
}

function uniqueByIdentityModels(models: readonly CharacterModelRef[]): CharacterModelRef[] {
  const seen = new Set<string>();
  const out: CharacterModelRef[] = [];
  for (const model of models) {
    const key = characterModelKey(model);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(model);
  }
  return out;
}

/**
 * 导入一个 bestdori 模型名或第三方 model.json 网址到统一角色库。
 *
 * - 复用迁移纯函数生成与迁移一致的 characterId / 模型来源；
 * - 同来源模型去重；官方编号并入官方角色，其余独立为自定义/导入角色；
 * - 同时写旧 `kimo_live2d_custom_models`（失败不影响新库），保留回滚路径。
 */
export function importCharacterModel(
  input: ImportCharacterModelInput,
): ImportCharacterModelOutcome | null {
  const model = clean(input.model);
  if (!model) return null;
  const key = inputModelKey(model);
  if (!key) return null;
  const now = input.now ?? Date.now();
  const base = ensureOfficialRoster(now);
  if (!base) return null;

  const generated = migrateLegacyCharacters(
    {
      ...EMPTY_LEGACY_SNAPSHOT,
      customModels: [{ model, name: clean(input.name) || model }],
    },
    LIVE2D_CHARACTERS,
    now,
  ).collection;
  const target = generated.characters.find(
    (character) =>
      character.appearance.models.some((item) => characterModelKey(item) === key) ||
      (character.metadata.legacyModelNames || []).includes(model),
  );
  if (!target) return null;

  const index = base.characters.findIndex(
    (character) => character.identity.characterId === target.identity.characterId,
  );
  let character: CharacterRecord;
  let characters: CharacterRecord[];
  let changed = false;

  if (index < 0) {
    character = target;
    characters = [...base.characters, target];
    changed = target.appearance.models.length > 0;
  } else {
    const current = base.characters[index];
    const knownKeys = new Set(current.appearance.models.map(characterModelKey));
    const additions = target.appearance.models.filter((item) => !knownKeys.has(characterModelKey(item)));
    const models = uniqueByIdentityModels([...current.appearance.models, ...additions]);
    // 导入即设为该角色的默认外观：Gallery 不再提供模型列表，否则导入的模型无法被选中
    const importedModel = models.find((item) => characterModelKey(item) === key);
    const defaultModelId =
      importedModel?.modelId ||
      clean(current.appearance.defaultModelId) ||
      clean(target.appearance.defaultModelId) ||
      models[0]?.modelId;
    character = {
      ...current,
      identity: { ...current.identity, updatedAt: new Date(now).toISOString() },
      appearance: {
        ...current.appearance,
        models,
        ...(defaultModelId ? { defaultModelId } : {}),
      },
      metadata: {
        ...current.metadata,
        revision: current.metadata.revision + 1,
        legacyModelNames: uniqueStrings([
          ...(current.metadata.legacyModelNames || []),
          ...(target.metadata.legacyModelNames || []),
        ]),
      },
    };
    characters = base.characters.map((item, i) => (i === index ? character : item));
    changed = additions.length > 0;
  }

  const collection: CharacterCollectionRecord = {
    ...base,
    characters,
    updatedAt: new Date(now).toISOString(),
  };
  if (!saveCharacterCollection(collection)) return null;

  // 兼容旧数据：旧版导入入口仍可读到这次导入；旧 key 只作为回滚兜底，不作为 UI 数据源。
  try {
    const legacyKey = "kimo_live2d_custom_models";
    const raw = safeGet(legacyKey);
    const list: { model: string; name: string }[] = raw ? JSON.parse(raw) : [];
    const next = [
      { model, name: clean(input.name) || model },
      ...(Array.isArray(list) ? list.filter((item) => item?.model !== model) : []),
    ];
    safeSet(legacyKey, JSON.stringify(next));
  } catch {
    /* 旧 key 写入失败不影响统一角色库 */
  }

  return { collection, character, changed };
}
