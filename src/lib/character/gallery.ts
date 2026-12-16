/**
 * Character Gallery 宿主数据层。
 * ------------------------------------------------------------------
 * 职责边界：
 * - 只把真实角色来源（精选名册 / 自定义模型 / Character Engine 集合）合并成画廊条目；
 * - 收藏与最近使用是本轮新增的独立本地偏好，使用带版本的新 key，不修改旧 Live2D key；
 * - 读路径全部容错，损坏 / 版本不符 / 隐私模式一律降级为空，不抛异常；
 * - 不渲染 UI、不加载模型、不改变现有切换语义。
 */

import type { CustomLive2dModel, Live2dCharacter } from "../live2d";
import type { CharacterRecord } from "./types";

/** 收藏 / 最近使用的数据结构版本；key 与 payload 同时带版本。 */
export const CHARACTER_GALLERY_SCHEMA_VERSION = 1;
/** 收藏角色（按模型名去重）。 */
export const CHARACTER_FAVORITES_KEY = "kimo_character_favorites_v1";
/** 最近使用角色（按模型名去重 + 时间戳）。 */
export const CHARACTER_RECENT_KEY = "kimo_character_recent_v1";

export const FAVORITE_CHARACTER_LIMIT = 200;
export const RECENT_CHARACTER_LIMIT = 8;

/** 画廊条目：一个条目对应一个可切换的 Live2D 模型。 */
export interface CharacterGalleryEntry {
  readonly model: string;
  readonly name: string;
  /** 作品 / 乐队分组；自定义模型无分组时为「自定义」。 */
  readonly band: string;
  readonly source: "official" | "custom";
  /** Character Engine 中的角色 id；用于详情与 switch_character 事务。 */
  readonly characterId?: string;
  /** 真实头像资源；来自 Character Engine 的 profile.avatarUrl，没有则留空。 */
  readonly avatarUrl?: string;
}

export interface RecentCharacterEntry {
  readonly model: string;
  readonly usedAt: number;
}

export interface BuildCharacterGalleryOptions {
  /** 内置真实角色名册（LIVE2D_CHARACTERS）。 */
  readonly roster: readonly Live2dCharacter[];
  /** 用户导入的自定义模型。 */
  readonly customModels?: readonly CustomLive2dModel[];
  /** Character Engine 集合，用于补充头像 / 作品 / 用户改过的名字。 */
  readonly characters?: readonly CharacterRecord[];
}

function modelKeys(character: CharacterRecord): string[] {
  const keys: string[] = [];
  for (const model of character.appearance.models) {
    const source = model.source;
    if (source.type === "bestdori") keys.push(source.modelName);
    else if (source.type === "url") keys.push(source.url);
    else keys.push(source.path);
  }
  return keys;
}

/**
 * 合并真实角色来源。顺序：精选名册原顺序 → 自定义模型原有顺序。
 * 同一模型只保留一条，避免自定义里重复导入的官方模型出现两张卡片。
 */
export function buildCharacterGallery(
  options: BuildCharacterGalleryOptions,
): CharacterGalleryEntry[] {
  const byModel = new Map<string, CharacterRecord>();
  for (const character of options.characters ?? []) {
    for (const key of modelKeys(character)) {
      if (!byModel.has(key)) byModel.set(key, character);
    }
  }

  const entries: CharacterGalleryEntry[] = [];
  const seen = new Set<string>();

  for (const item of options.roster) {
    const model = item.model.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    const record = byModel.get(model);
    const avatarUrl = record?.profile.avatarUrl?.trim();
    const digits = /^(\d{3})_/.exec(model)?.[1];
    const characterId =
      record?.identity.characterId ||
      (digits ? `official-${digits}` : undefined);
    entries.push({
      model,
      name: record?.identity.name?.trim() || item.name,
      band: item.band?.trim() || record?.profile.series?.trim() || "其他",
      source: "official",
      ...(characterId ? { characterId } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    });
  }

  for (const item of options.customModels ?? []) {
    const model = item.model.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    const record = byModel.get(model);
    const avatarUrl = record?.profile.avatarUrl?.trim();
    const characterId = record?.identity.characterId;
    entries.push({
      model,
      name: record?.identity.name?.trim() || item.name?.trim() || model,
      band: record?.profile.series?.trim() || "自定义",
      source: "custom",
      ...(characterId ? { characterId } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    });
  }

  // Studio 新建/导入的角色可能绑定了不在名册与自定义列表里的模型；
  // 补进画廊，避免「Studio 里建好了却无处进入详情/交流」。
  for (const character of options.characters ?? []) {
    const avatarUrl = character.profile.avatarUrl?.trim();
    const official = character.identity.source === "official";
    const band =
      character.profile.series?.trim() ||
      (official
        ? "其他"
        : character.identity.source === "imported"
          ? "导入"
          : "我的角色");
    for (const model of modelKeys(character)) {
      const key = model.trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      entries.push({
        model: key,
        name: character.identity.name.trim() || key,
        band,
        source: official ? "official" : "custom",
        characterId: character.identity.characterId,
        ...(avatarUrl ? { avatarUrl } : {}),
      });
    }
  }

  return entries;
}

export interface CharacterGalleryFilter {
  readonly query?: string;
  /** "all" 或具体作品名。 */
  readonly band?: string;
}

/** 搜索名称 / 作品 / 模型名；空查询返回当前作品下的全部条目。 */
export function filterCharacterGallery(
  entries: readonly CharacterGalleryEntry[],
  filter: CharacterGalleryFilter = {},
): CharacterGalleryEntry[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const band = filter.band ?? "all";
  return entries.filter((entry) => {
    if (band !== "all" && entry.band !== band) return false;
    if (!query) return true;
    return [entry.name, entry.band, entry.model].some((value) =>
      value.toLowerCase().includes(query),
    );
  });
}

/* ===== 本地偏好存储（带版本 + 容错） ===== */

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

function parseJson(raw: string | null): unknown {
  if (raw === null || raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const model = value.trim();
  if (!model || model.length > 2048) return null;
  return model;
}

interface FavoriteStore {
  schemaVersion: number;
  models: string[];
}

interface RecentStore {
  schemaVersion: number;
  entries: RecentCharacterEntry[];
}

/** 读取收藏；损坏 / 版本不符 / 空值返回空数组。 */
export function loadFavoriteCharacters(): string[] {
  const raw = parseJson(safeGet(CHARACTER_FAVORITES_KEY));
  if (!isRecord(raw)) return [];
  if (raw["schemaVersion"] !== CHARACTER_GALLERY_SCHEMA_VERSION) return [];
  const list = raw["models"];
  if (!Array.isArray(list)) return [];

  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of list) {
    const model = cleanModel(item);
    if (!model || seen.has(model)) continue;
    seen.add(model);
    models.push(model);
    if (models.length >= FAVORITE_CHARACTER_LIMIT) break;
  }
  return models;
}

export function saveFavoriteCharacters(models: readonly string[]): boolean {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of models) {
    const model = cleanModel(item);
    if (!model || seen.has(model)) continue;
    seen.add(model);
    cleaned.push(model);
    if (cleaned.length >= FAVORITE_CHARACTER_LIMIT) break;
  }
  const store: FavoriteStore = {
    schemaVersion: CHARACTER_GALLERY_SCHEMA_VERSION,
    models: cleaned,
  };
  return safeSet(CHARACTER_FAVORITES_KEY, JSON.stringify(store));
}

/** 切换收藏并返回最新列表；写失败时仍返回内存结果，UI 不阻塞。 */
export function toggleFavoriteCharacter(model: string): string[] {
  const value = cleanModel(model);
  const current = loadFavoriteCharacters();
  if (!value) return current;
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [value, ...current].slice(0, FAVORITE_CHARACTER_LIMIT);
  saveFavoriteCharacters(next);
  return next;
}

/** 读取最近使用；按时间倒序、按模型去重。 */
export function loadRecentCharacters(): RecentCharacterEntry[] {
  const raw = parseJson(safeGet(CHARACTER_RECENT_KEY));
  if (!isRecord(raw)) return [];
  if (raw["schemaVersion"] !== CHARACTER_GALLERY_SCHEMA_VERSION) return [];
  const list = raw["entries"];
  if (!Array.isArray(list)) return [];

  const seen = new Set<string>();
  const entries: RecentCharacterEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const model = cleanModel(item["model"]);
    const usedAt = item["usedAt"];
    if (!model || seen.has(model)) continue;
    if (typeof usedAt !== "number" || !Number.isFinite(usedAt)) continue;
    seen.add(model);
    entries.push({ model, usedAt });
    if (entries.length >= RECENT_CHARACTER_LIMIT) break;
  }
  return entries.sort((a, b) => b.usedAt - a.usedAt);
}

export function saveRecentCharacters(
  entries: readonly RecentCharacterEntry[],
): boolean {
  const seen = new Set<string>();
  const cleaned: RecentCharacterEntry[] = [];
  for (const item of entries) {
    const model = cleanModel(item.model);
    if (!model || seen.has(model)) continue;
    seen.add(model);
    cleaned.push({
      model,
      usedAt: Number.isFinite(item.usedAt) ? item.usedAt : Date.now(),
    });
    if (cleaned.length >= RECENT_CHARACTER_LIMIT) break;
  }
  const store: RecentStore = {
    schemaVersion: CHARACTER_GALLERY_SCHEMA_VERSION,
    entries: cleaned,
  };
  return safeSet(CHARACTER_RECENT_KEY, JSON.stringify(store));
}

/** 记录一次真实使用：去重后置顶，最多保留 RECENT_CHARACTER_LIMIT 条。 */
export function recordRecentCharacter(
  model: string,
  now: number = Date.now(),
): RecentCharacterEntry[] {
  const value = cleanModel(model);
  const current = loadRecentCharacters();
  if (!value) return current;
  const usedAt = Number.isFinite(now) ? now : Date.now();
  const next = [
    { model: value, usedAt },
    ...current.filter((item) => item.model !== value),
  ].slice(0, RECENT_CHARACTER_LIMIT);
  saveRecentCharacters(next);
  return next;
}
