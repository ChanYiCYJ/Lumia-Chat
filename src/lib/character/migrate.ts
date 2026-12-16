/**
 * 旧 Live2D 数据 → 统一 Character 模型的纯函数迁移。
 * ------------------------------------------------------------------
 * 输入是「已经从 localStorage 读出来的旧数据快照」，输出是新的角色集合与选择状态；
 * 本模块不读写存储、不依赖 DOM，便于单测与在任意宿主复用。
 *
 * 旧数据到新模型的取舍：
 * - 旧版把「角色」直接等同于「模型名」（kimo_live2d_model / 001_casual），新模型把二者拆开：
 *   character 是身份，appearance.models 是一角色多模型；
 * - 旧版角色设定档案按模型名隔离（kimo_live2d_lore_<model>），迁移时按角色编号归并到同一角色；
 * - 旧版没有角色 id，因此按来源生成稳定 id（官方 official-NNN / 自定义 custom-NNN / 导入 imported-<slug>-<hash>），
 *   同一份旧数据重复迁移必须得到完全相同的 id（幂等）；
 * - 旧版自由文本的「重要关系」无法可靠拆成结构化目标，迁移到 relationships.note，不伪造 targetCharacterId；
 * - 旧版的 personaMode / loreToKb 是全局偏好，迁移到 CharacterStateRecord，不重复写进每个角色。
 */

import {
  CHARACTER_SCHEMA_VERSION,
  type CharacterCollectionRecord,
  type CharacterKnowledgeEntry,
  type CharacterModelFormat,
  type CharacterModelRef,
  type CharacterModelSource,
  type CharacterOriginProvider,
  type CharacterRecord,
  type CharacterSource,
  type CharacterStateRecord,
} from "./types";

/** 旧版角色设定档案（kimo_live2d_lore_<model>）。 */
export interface LegacyLive2dLore {
  readonly model: string;
  readonly name: string;
  readonly world?: string;
  readonly personality?: string;
  readonly tone?: string;
  readonly background?: string;
  readonly likes?: string;
  readonly relations?: string;
  readonly notes?: string;
  readonly searched?: boolean;
  readonly updatedAt?: number;
}

/** 带存储键的旧档案，便于记录迁移来源。 */
export interface LegacyLoreRecord extends LegacyLive2dLore {
  readonly storageKey: string;
}

/** 旧版自定义模型条目（kimo_live2d_custom_models）。 */
export interface LegacyCustomModel {
  readonly model: string;
  readonly name: string;
}

/** 内置角色名册的最小结构（对应 LIVE2D_CHARACTERS）。 */
export interface OfficialRosterEntry {
  readonly model: string;
  readonly name: string;
  readonly band?: string;
}

/** 旧数据快照。全部由宿主读取后传入，迁移过程不再访问存储。 */
export interface LegacyCharacterSnapshot {
  readonly lore: readonly LegacyLoreRecord[];
  readonly customModels: readonly LegacyCustomModel[];
  /** kimo_live2d_model 的原始值（"" / "auto" / 模型名）。 */
  readonly selectedModel: string;
  readonly personaMode: "prompt" | "role";
  readonly loreToKb: boolean;
  /** 本次读取到的旧 key，写入迁移记录（不删除、不改写）。 */
  readonly legacyKeys: readonly string[];
}

/** 迁移输出。 */
export interface CharacterMigrationOutput {
  readonly collection: CharacterCollectionRecord;
  readonly state: CharacterStateRecord;
  readonly legacyKeys: readonly string[];
}

interface Draft {
  readonly characterId: string;
  readonly source: CharacterSource;
  name: string;
  series?: string;
  readonly models: CharacterModelRef[];
  readonly modelSourceKeys: Set<string>;
  readonly legacyModelNames: string[];
  lore?: LegacyLoreRecord;
  createdAt: number;
  updatedAt: number;
}

const BESTDORI_MODEL_PATTERN = /^\d{3}_[a-z0-9_-]+$/;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 稳定短哈希（FNV-1a 32 位），用于 URL 派生的角色/模型 id。 */
function hash7(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, "0").slice(0, 7);
}

/** 转成 id 片段：小写、非字母数字折叠为 `-`、限长 40。 */
function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "character";
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** 由模型字符串推断新模型的来源；无法识别（如裸名字）时返回 null，即「无 Live2D 角色」。 */
function toModelSource(model: string): CharacterModelSource | null {
  const value = model.trim();
  if (value === "") return null;
  if (isHttpUrl(value) && /\.json$/i.test(value.split(/[?#]/)[0] ?? "")) {
    return { type: "url", url: value };
  }
  if (BESTDORI_MODEL_PATTERN.test(value)) {
    return { type: "bestdori", modelName: value };
  }
  return null;
}

function inferFormat(source: CharacterModelSource): CharacterModelFormat {
  if (source.type === "bestdori") return "cubism2";
  const entry = source.type === "url" ? source.url : source.path;
  return /\.model3\.json$/i.test(entry) ? "cubism3" : "cubism2";
}

function modelSourceKey(source: CharacterModelSource): string {
  if (source.type === "bestdori") return `bestdori:${source.modelName}`;
  if (source.type === "url") return `url:${source.url}`;
  return `local:${source.path}`;
}

function modelMatches(model: CharacterModelRef, selected: string): boolean {
  if (selected === "") return false;
  if (model.source.type === "bestdori") return model.source.modelName === selected;
  if (model.source.type === "url") return model.source.url === selected;
  return model.source.path === selected;
}

function digitsOf(model: string): string | null {
  const match = /^(\d{3})_/.exec(model.trim());
  return match?.[1] ?? null;
}

function urlSlug(url: string): string {
  const path = (url.split(/[?#]/)[0] ?? "").replace(/\\/g, "/");
  const file = path.slice(path.lastIndexOf("/") + 1);
  return slugify(file.replace(/\.model3?\.json$/i, "").replace(/\.json$/i, ""));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 运行时守卫：旧档案至少要有合法的 model 与 name。 */
export function isLegacyLive2dLore(value: unknown): value is LegacyLive2dLore {
  if (!isRecord(value)) return false;
  return (
    typeof value["model"] === "string" &&
    value["model"].trim() !== "" &&
    typeof value["name"] === "string"
  );
}

/** 运行时守卫：自定义模型条目。 */
export function isLegacyCustomModel(value: unknown): value is LegacyCustomModel {
  if (!isRecord(value)) return false;
  return typeof value["model"] === "string" && typeof value["name"] === "string";
}

function originProviderOf(draft: Draft): CharacterOriginProvider {
  if (draft.source === "official") return "lumia";
  if (draft.source === "imported") return "third-party";
  const bestdori = draft.models.some((model) => model.source.type === "bestdori");
  return bestdori ? "bestdori" : "user";
}

function toIso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * 把旧数据迁移为统一角色模型。
 *
 * @param snapshot 旧数据快照（由宿主读取）
 * @param roster   内置角色名册（LIVE2D_CHARACTERS），用于把模型编号映射成角色身份与乐队
 * @param now      迁移时间（毫秒），注入以便测试复现
 */
export function migrateLegacyCharacters(
  snapshot: LegacyCharacterSnapshot,
  roster: readonly OfficialRosterEntry[],
  now: number = Date.now(),
): CharacterMigrationOutput {
  const drafts: Draft[] = [];
  const byKey = new Map<string, Draft>();
  const usedCharacterIds = new Set<string>();
  const rosterByDigits = new Map<string, OfficialRosterEntry>();

  for (const entry of roster) {
    const digits = digitsOf(entry.model);
    if (digits && !rosterByDigits.has(digits)) rosterByDigits.set(digits, entry);
  }

  const uniqueCharacterId = (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (usedCharacterIds.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedCharacterIds.add(candidate);
    return candidate;
  };

  const ensureDraft = (
    key: string,
    source: CharacterSource,
    name: string,
    series: string | undefined,
  ): Draft => {
    const existing = byKey.get(key);
    if (existing) {
      if (existing.name === "" && name) existing.name = name;
      if (existing.series === undefined && series) existing.series = series;
      return existing;
    }
    const draft: Draft = {
      characterId: uniqueCharacterId(key),
      source,
      name,
      ...(series === undefined ? {} : { series }),
      models: [],
      modelSourceKeys: new Set<string>(),
      legacyModelNames: [],
      createdAt: now,
      updatedAt: now,
    };
    drafts.push(draft);
    byKey.set(key, draft);
    return draft;
  };

  const addModel = (draft: Draft, model: string, label?: string): void => {
    const source = toModelSource(model);
    const legacyName = model.trim();
    if (!legacyName) return;
    if (!draft.legacyModelNames.includes(legacyName)) draft.legacyModelNames.push(legacyName);
    if (!source) return;
    const sourceKey = modelSourceKey(source);
    if (draft.modelSourceKeys.has(sourceKey)) return;

    let modelId: string;
    if (source.type === "bestdori") modelId = source.modelName;
    else if (source.type === "url") modelId = `model-${hash7(source.url)}`;
    else modelId = `model-${slugify(source.path)}`;
    if (!MODEL_ID_PATTERN.test(modelId)) modelId = `model-${hash7(sourceKey)}`;
    let uniqueId = modelId;
    let suffix = 2;
    while (draft.models.some((item) => item.modelId === uniqueId)) {
      uniqueId = `${modelId}-${suffix}`;
      suffix += 1;
    }

    const costume =
      source.type === "bestdori" ? source.modelName.replace(/^\d{3}_/, "") : undefined;
    draft.modelSourceKeys.add(sourceKey);
    draft.models.push({
      modelId: uniqueId,
      ...(label === undefined ? {} : { label }),
      ...(costume === undefined ? {} : { costume }),
      format: inferFormat(source),
      source,
    });
  };

  const draftForKey = (
    key: string,
    source: CharacterSource,
    name: string,
    series: string | undefined,
  ): Draft => ensureDraft(key, source, name, series);

  // 1) 内置名册：即使没有档案也要有官方角色（官方角色可以没有 Live2D 档案但有模型）。
  for (const entry of roster) {
    const digits = digitsOf(entry.model);
    if (!digits) continue;
    const draft = draftForKey(`official-${digits}`, "official", entry.name, entry.band);
    addModel(draft, entry.model);
  }

  // 2) 用户自定义模型：bestdori 编号命中官方角色则并入，否则独立成角色。
  for (const custom of snapshot.customModels) {
    const model = custom.model.trim();
    if (!model) continue;
    const digits = digitsOf(model);
    if (digits && rosterByDigits.has(digits)) {
      const draft = draftForKey(
        `official-${digits}`,
        "official",
        rosterByDigits.get(digits)?.name ?? custom.name,
        rosterByDigits.get(digits)?.band,
      );
      addModel(draft, model, custom.name || undefined);
      continue;
    }
    if (digits) {
      const draft = draftForKey(`custom-${digits}`, "custom", custom.name || model, undefined);
      addModel(draft, model, custom.name || undefined);
      continue;
    }
    if (isHttpUrl(model)) {
      const draft = draftForKey(
        `imported-${urlSlug(model)}-${hash7(model)}`,
        "imported",
        custom.name || urlSlug(model),
        undefined,
      );
      addModel(draft, model, custom.name || undefined);
      continue;
    }
    // 裸名字（旧版允许用户直接输入名字）：没有可校验的模型来源 → 无 Live2D 角色。
    const draft = draftForKey(`custom-${slugify(model)}`, "custom", custom.name || model, undefined);
    addModel(draft, model, custom.name || undefined);
  }

  // 3) 角色设定档案：按模型归并到角色身份，填充人格/资料/关系。
  for (const lore of snapshot.lore) {
    const model = lore.model.trim();
    if (!model) continue;
    const digits = digitsOf(model);
    let key: string;
    let source: CharacterSource;
    let name = lore.name.trim() || model;
    let series: string | undefined;
    if (digits && rosterByDigits.has(digits)) {
      key = `official-${digits}`;
      source = "official";
      name = rosterByDigits.get(digits)?.name ?? name;
      series = rosterByDigits.get(digits)?.band;
    } else if (digits) {
      key = `custom-${digits}`;
      source = "custom";
    } else if (isHttpUrl(model)) {
      key = `imported-${urlSlug(model)}-${hash7(model)}`;
      source = "imported";
    } else {
      key = `custom-${slugify(model)}`;
      source = "custom";
    }
    const draft = draftForKey(key, source, name, series);
    if (draft.name === "") draft.name = name;
    if (draft.lore === undefined) draft.lore = lore;
    addModel(draft, model);
    if (typeof lore.updatedAt === "number" && Number.isFinite(lore.updatedAt) && lore.updatedAt > 0) {
      draft.updatedAt = Math.max(draft.updatedAt, lore.updatedAt);
      draft.createdAt = Math.min(draft.createdAt, lore.updatedAt);
    }
  }

  // 4) 应用全局选择：标记默认模型并解析当前角色。
  const selected = snapshot.selectedModel.trim();
  const characters: CharacterRecord[] = [];
  let activeCharacterId = "";
  let activeModelId = "";

  for (const draft of drafts) {
    const selectedModel = draft.models.find((model) =>
      modelMatches(model, selected === "auto" ? "" : selected),
    );
    const defaultModel = selectedModel ?? draft.models[0];
    const models = draft.models.map((model) => ({
      ...model,
      ...(defaultModel && model.modelId === defaultModel.modelId ? { default: true } : {}),
    }));
    const lore = draft.lore;
    const entries: CharacterKnowledgeEntry[] = [];
    if (lore?.notes && lore.notes.trim()) {
      entries.push({ id: "legacy-notes", title: "资料笔记", content: lore.notes.trim() });
    }

    const originUrl =
      draft.models[0] && draft.models[0].source.type === "url"
        ? draft.models[0].source.url
        : undefined;

    const profile: { series?: string } = {};
    if (draft.series !== undefined) profile.series = draft.series;
    const relationships: { note?: string } = {};
    const relationNote = lore?.relations?.trim();
    if (relationNote) relationships.note = relationNote;

    const character: CharacterRecord = {
      schemaVersion: CHARACTER_SCHEMA_VERSION,
      identity: {
        characterId: draft.characterId,
        name: draft.name,
        source: draft.source,
        version: "1.0.0",
        createdAt: toIso(draft.createdAt),
        updatedAt: toIso(draft.updatedAt),
      },
      profile,
      persona: {
        ...(lore?.world?.trim() ? { world: lore.world.trim() } : {}),
        ...(lore?.personality?.trim() ? { personality: lore.personality.trim() } : {}),
        ...(lore?.tone?.trim() ? { tone: lore.tone.trim() } : {}),
        ...(lore?.background?.trim() ? { background: lore.background.trim() } : {}),
        ...(lore?.likes?.trim() ? { likes: lore.likes.trim() } : {}),
      },
      knowledge: {
        ...(entries.length === 0 ? {} : { entries }),
        ...(lore?.searched === true ? { verified: true } : {}),
      },
      appearance: {
        models,
        ...(defaultModel ? { defaultModelId: defaultModel.modelId } : {}),
      },
      voice: {},
      relationships,
      metadata: {
        revision: 1,
        origin: {
          provider: originProviderOf(draft),
          ...(originUrl === undefined ? {} : { url: originUrl }),
        },
        ...(lore ? { migratedFrom: [lore.storageKey] } : {}),
        ...(draft.legacyModelNames.length === 0
          ? {}
          : { legacyModelNames: draft.legacyModelNames }),
      },
    };
    characters.push(character);
  }

  characters.sort((a, b) => {
    const order = (source: CharacterSource): number => (source === "official" ? 0 : 1);
    const bySource = order(a.identity.source) - order(b.identity.source);
    if (bySource !== 0) return bySource;
    const byName = a.identity.name.localeCompare(b.identity.name, "zh");
    return byName !== 0 ? byName : a.identity.characterId.localeCompare(b.identity.characterId);
  });

  if (selected && selected !== "auto") {
    for (const character of characters) {
      const model = character.appearance.models.find((item) => modelMatches(item, selected));
      if (model) {
        activeCharacterId = character.identity.characterId;
        activeModelId = model.modelId;
        break;
      }
    }
  }

  const state: CharacterStateRecord = {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    activeCharacterId,
    activeModelId,
    mode: selected === "auto" ? "auto" : "manual",
    personaMode: snapshot.personaMode,
    loreToKb: snapshot.loreToKb,
    updatedAt: toIso(now),
  };

  const collection: CharacterCollectionRecord = {
    schemaVersion: CHARACTER_SCHEMA_VERSION,
    characters,
    updatedAt: toIso(now),
  };

  return { collection, state, legacyKeys: snapshot.legacyKeys };
}

/** 迁移是否值得执行：至少存在一份旧角色痕迹。 */
export function hasLegacyCharacterData(snapshot: LegacyCharacterSnapshot): boolean {
  return (
    snapshot.lore.length > 0 ||
    snapshot.customModels.length > 0 ||
    snapshot.selectedModel.trim() !== "" ||
    snapshot.personaMode === "prompt" ||
    snapshot.loreToKb
  );
}
