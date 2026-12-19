// Character Studio：角色管理入口（列表 / 编辑 / 角色包 / AI 草稿 / 版本历史）。
// 数据与写入全部走 Phase 6a `src/lib/character/studio` 服务层；
// 本组件只做浏览器宿主适配（本地身份、分组、预览与文案），不碰 Live2D 舞台渲染。
import { useCallback, useEffect, useMemo, useState } from "react";
import { normalizeAvatar } from "../lib/avatar";
import {
  confirmAiCharacterDraft,
  copyCharacter,
  createAiCharacterDraft,
  deleteCustomCharacter,
  importCharacterPackage,
  listCharacterVersions,
  rollbackCharacter,
  type CharacterAiCharacterDraft,
  type CharacterPackage,
  type CharacterResourceCheck,
  type CharacterVersionSummary,
} from "../lib/character/studio";
import { ensureCharacterGalleryStore } from "../lib/character/store";
import type { CharacterRecord } from "../lib/character/types";
import {
  adoptLocalCharacterOwnership,
  buildStudioExport,
  characterSourceLabel,
  downloadCharacterPackage,
  groupStudioCharacters,
  localStudioContext,
  previewStudioPackage,
  readStudioCharacters,
  studioErrorMessage,
  type StudioPackagePreview,
} from "../lib/characterStudioHost";
import { CharacterStudioEditor } from "./CharacterStudioEditor";
import {
  btnPrimary,
  btnSoft,
  chipCls,
  chipOff,
  chipOn,
  ghostBtn,
  inputCls,
} from "./ui";

export interface CharacterStudioProps {
  /** 当前会话 id，透传给 Studio 服务层（无会话也可管理角色）。 */
  sessionId: string;
  onClose: () => void;
  /** 角色数据变化后通知角色页刷新。 */
  onChanged?: () => void;
}

const textareaCls = inputCls + " min-h-[120px] resize-y font-mono text-meta leading-5";

const ACTION_LABELS: Record<CharacterVersionSummary["action"], string> = {
  create: "创建",
  update: "修改",
  copy: "复制",
  import: "导入",
  rollback: "回滚",
};

const FIELD_LABELS: Record<string, string> = {
  identity: "身份",
  profile: "资料",
  persona: "人格",
  knowledge: "知识",
  appearance: "外观/模型",
  voice: "语音",
  relationships: "关系",
};

const RESOURCE_KIND_LABELS: Record<string, string> = {
  avatar: "头像",
  portrait: "立绘",
  background: "背景",
  model: "模型",
  other: "其他",
};

function formatTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso || "—";
  return new Date(time).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function resourceStatus(check: CharacterResourceCheck): string {
  if (!check.valid) {
    return check.reason === "resource-missing" ? "缺失" : "不可用";
  }
  // 导入只校验路径可信性与清单完整性，不会下载资源；
  // 资源是否真的可访问要等舞台加载时才确认，这里不谎报「可用」。
  return "路径合法（未校验存在性）";
}

function mapImportWarning(warning: string, importedId: string): string {
  if (warning === "character-id-remapped") {
    return `角色 id 已存在，导入后改为 ${importedId}`;
  }
  if (warning === "official-source-downgraded-to-imported") {
    return "官方来源已降级为「导入」，不具备官方只读身份。";
  }
  if (warning.startsWith("optional-resource-missing:")) {
    return `可选资源缺失：${warning.slice("optional-resource-missing:".length)}`;
  }
  return warning;
}

function Avatar({ character }: { character: CharacterRecord }) {
  const src = normalizeAvatar(character.profile.avatarUrl);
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
  const initial = character.identity.name.replace(/\s+/g, "").slice(0, 1) || "?";
  return (
    <span aria-hidden className="text-sub font-medium text-fg-faint">
      {initial}
    </span>
  );
}

function SourceBadge({ character }: { character: CharacterRecord }) {
  return (
    <span className="inline-flex items-center rounded-full border border-line px-1.5 py-0.5 text-meta leading-4 text-fg-faint">
      {characterSourceLabel(character.identity.source)}
    </span>
  );
}

export function CharacterStudio({
  sessionId,
  onClose,
  onChanged,
}: CharacterStudioProps) {
  const ctx = useMemo(() => localStudioContext(sessionId), [sessionId]);
  const [characters, setCharacters] = useState<CharacterRecord[]>(() =>
    readStudioCharacters(),
  );
  const [view, setView] = useState<"list" | "edit" | "import" | "ai" | "history">(
    "list",
  );
  const [editing, setEditing] = useState<CharacterRecord | null>(null);
  const [historyTarget, setHistoryTarget] = useState<CharacterRecord | null>(
    null,
  );
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 导入/导出共用状态
  const [importValue, setImportValue] = useState("");
  const [preview, setPreview] = useState<StudioPackagePreview | null>(null);
  const [imported, setImported] = useState<{
    name: string;
    id: string;
    warnings: string[];
    checks: readonly CharacterResourceCheck[];
  } | null>(null);
  const [exportPkg, setExportPkg] = useState<CharacterPackage | null>(null);

  // AI 草稿
  const [aiName, setAiName] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiSeries, setAiSeries] = useState("");
  const [draft, setDraft] = useState<CharacterAiCharacterDraft | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftTagline, setDraftTagline] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftPersonality, setDraftPersonality] = useState("");
  const [draftTone, setDraftTone] = useState("");
  const [draftBackground, setDraftBackground] = useState("");
  const [confirmed, setConfirmed] = useState({
    identity: false,
    profile: false,
    persona: false,
  });

  const reload = useCallback(() => {
    const list = readStudioCharacters();
    setCharacters(list);
    return list;
  }, []);

  useEffect(() => {
    ensureCharacterGalleryStore();
    reload();
  }, [reload]);

  const groups = useMemo(() => groupStudioCharacters(characters), [characters]);

  const pushNote = (message: string) => {
    setNotes((current) => [message, ...current].slice(0, 3));
  };

  const refresh = (message?: string) => {
    reload();
    onChanged?.();
    if (message) pushNote(message);
  };

  const openEditor = (character: CharacterRecord | null) => {
    setError("");
    if (character) {
      if (character.identity.source === "official") {
        setEditing(character);
      } else {
        setEditing(adoptLocalCharacterOwnership(character.identity.characterId));
      }
    } else {
      setEditing(null);
    }
    setView("edit");
  };

  const openHistory = (character: CharacterRecord) => {
    setError("");
    setHistoryTarget(
      character.identity.source === "official"
        ? character
        : adoptLocalCharacterOwnership(character.identity.characterId),
    );
    setView("history");
  };

  const handleCopy = async (character: CharacterRecord) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (character.identity.source !== "official") {
        adoptLocalCharacterOwnership(character.identity.characterId);
      }
      const copy = await copyCharacter(character.identity.characterId, ctx);
      refresh(`已复制为「${copy.identity.name}」`);
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (character: CharacterRecord) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      adoptLocalCharacterOwnership(character.identity.characterId);
      deleteCustomCharacter(character.identity.characterId, ctx);
      setDeleteTarget(null);
      refresh(`已删除「${character.identity.name}」`);
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleExport = (character: CharacterRecord) => {
    setError("");
    try {
      setExportPkg(buildStudioExport(character.identity.characterId));
    } catch (cause) {
      setError(studioErrorMessage(cause));
    }
  };

  const runPreview = async () => {
    if (!importValue.trim()) {
      setPreview({ ok: false, error: "先粘贴角色包 JSON 或选择文件。", checks: [], warnings: [] });
      return;
    }
    setBusy(true);
    setError("");
    setImported(null);
    try {
      setPreview(await previewStudioPackage(importValue));
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    if (!preview?.ok || !preview.package || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await importCharacterPackage(preview.package, ctx);
      setImported({
        name: result.character.identity.name,
        id: result.character.identity.characterId,
        warnings: result.warnings.map((warning) =>
          mapImportWarning(warning, result.character.identity.characterId),
        ),
        checks: result.resources,
      });
      setPreview(null);
      setImportValue("");
      refresh();
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const runRollback = () => {
    if (!historyTarget || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = rollbackCharacter(historyTarget.identity.characterId, ctx);
      setHistoryTarget(result.character);
      refresh(`已回滚到版本 v${result.restoredFrom}`);
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 用户改动草稿字段后要重新确认对应分组，避免「确认后偷偷改内容」。 */
  const editDraft = (
    group: "identity" | "profile" | "persona",
    apply: () => void,
  ) => {
    apply();
    setConfirmed((current) => ({ ...current, [group]: false }));
  };

  const generateDraft = () => {    setError("");
    try {
      const next = createAiCharacterDraft(
        { name: aiName, prompt: aiPrompt, series: aiSeries },
        ctx,
      );
      setDraft(next);
      setDraftName(next.name);
      setDraftTagline(next.profile.tagline ?? "");
      setDraftDescription(next.profile.description ?? "");
      setDraftPersonality(next.persona.personality ?? "");
      setDraftTone(next.persona.tone ?? "");
      setDraftBackground(next.persona.background ?? "");
      setConfirmed({ identity: false, profile: false, persona: false });
    } catch (cause) {
      setError(studioErrorMessage(cause));
    }
  };

  const saveDraft = async () => {
    if (!draft || busy) return;
    if (!confirmed.identity || !confirmed.profile || !confirmed.persona) {
      setError("请逐项确认名称、资料与人格后再保存。");
      return;
    }
    if (!draftName.trim()) {
      setError("角色名称不能为空。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await confirmAiCharacterDraft(draft, ctx, {
        confirmed: true,
        name: draftName,
        profile: {
          ...draft.profile,
          tagline: draftTagline,
          description: draftDescription,
        },
        persona: {
          ...draft.persona,
          personality: draftPersonality,
          tone: draftTone,
          background: draftBackground,
        },
      });
      setDraft(null);
      setAiName("");
      setAiPrompt("");
      setAiSeries("");
      setView("list");
      refresh(`AI 草稿已确认并保存为「${created.identity.name}」（AI 辅助，非官方）`);
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const versions = useMemo(() => {
    if (!historyTarget) return [] as CharacterVersionSummary[];
    try {
      return [...listCharacterVersions(historyTarget.identity.characterId, ctx)].reverse();
    } catch {
      return [] as CharacterVersionSummary[];
    }
  }, [historyTarget, ctx]);

  const importResultView = (
    <div className="mx-auto w-full max-w-[760px] space-y-4 px-4 pb-16 pt-4 sm:px-6">
      <div className="rounded-card border border-line bg-surface p-4">
        <p className="text-sub font-medium text-fg">
          已导入「{imported?.name}」
        </p>
        <p className="mt-1 text-meta text-fg-faint">
          角色 id：{imported?.id} · 来源标记为「导入」，可在列表继续编辑。
        </p>
        {imported && imported.warnings.length > 0 && (
          <ul className="mt-3 space-y-1 text-meta leading-relaxed text-fg-muted">
            {imported.warnings.map((warning) => (
              <li key={warning}>· {warning}</li>
            ))}
          </ul>
        )}
      </div>
      {imported && imported.checks.length > 0 && (
        <div className="rounded-card border border-line bg-surface p-4">
          <p className="text-sub font-medium text-fg">资源清单</p>
          <ul className="mt-2 space-y-1.5">
            {imported.checks.map((check) => (
              <li
                key={`${check.resource.kind}:${check.resource.path}`}
                className="flex flex-wrap items-baseline gap-x-2 text-meta"
              >
                <span className="text-fg-muted">
                  {RESOURCE_KIND_LABELS[check.resource.kind] ?? check.resource.kind}
                </span>
                <span className="break-all font-mono text-meta text-fg-faint">
                  {check.resource.path}
                </span>
                <span className="ml-auto text-fg-faint">
                  {resourceStatus(check)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setView("list")}
          className={btnPrimary}
        >
          回到列表
        </button>
        <button
          type="button"
          onClick={() => {
            setImported(null);
            setPreview(null);
          }}
          className={btnSoft}
        >
          再导入一个
        </button>
      </div>
    </div>
  );

  return (
    <div className="absolute inset-0 z-[var(--z-modal)] flex flex-col bg-surface lg:left-auto lg:w-[760px] lg:border-l lg:border-line lg:shadow-float">
      <header className="flex shrink-0 items-center gap-2 border-b border-line/70 px-4 pb-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:px-6">
        <div className="mx-auto flex w-full max-w-[760px] flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            title="返回角色页"
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-meta text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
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
            角色
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-title-sm font-semibold tracking-[-0.01em] text-fg">
              Character Studio
            </h2>
            <p className="truncate text-meta text-fg-faint">
              {characters.length} 个角色 · 资料、模型与版本都在本机管理
            </p>
          </div>
          {view === "list" && (
            <div className="flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setPreview(null);
                  setImported(null);
                  setView("import");
                }}
                className={chipCls + " " + chipOff}
              >
                导入
              </button>
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setDraft(null);
                  setView("ai");
                }}
                className={chipCls + " " + chipOff}
              >
                AI 辅助
              </button>
              <button
                type="button"
                onClick={() => openEditor(null)}
                className={chipCls + " " + chipOn}
              >
                + 新建
              </button>
            </div>
          )}
        </div>
      </header>

      {view === "edit" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <CharacterStudioEditor
            character={editing}
            sessionId={sessionId}
            onCancel={() => setView("list")}
            onSaved={(character, mode) => {
              setEditing(null);
              setView("list");
              refresh(
                mode === "create"
                  ? `已创建「${character.identity.name}」`
                  : `已保存「${character.identity.name}」`,
              );
            }}
          />
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">

        {view === "history" && historyTarget && (
          <div className="mx-auto w-full max-w-[760px] space-y-4 px-4 pb-16 pt-4 sm:px-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sub font-semibold text-fg">
                  {historyTarget.identity.name} · 版本历史
                </h3>
                <p className="mt-0.5 text-meta text-fg-faint">
                  当前 revision {historyTarget.metadata.revision} · 角色版本{" "}
                  {historyTarget.identity.version} · 共 {versions.length} 条记录
                </p>
              </div>
              <button
                type="button"
                onClick={runRollback}
                disabled={
                  busy ||
                  versions.length < 2 ||
                  historyTarget.identity.source === "official"
                }
                className={ghostBtn + " shrink-0 !px-3 !py-1.5 !text-meta"}
              >
                回滚上一版
              </button>
            </div>

            {error && (
              <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                {error}
              </p>
            )}

            {notes.length > 0 && (
              <div className="space-y-1">
                {notes.map((note, index) => (
                  <p
                    key={`${index}-${note}`}
                    className="rounded-control border border-line bg-sunken px-3 py-1.5 text-meta text-fg-muted"
                  >
                    {note}
                  </p>
                ))}
              </div>
            )}

            {versions.length === 0 ? (
              <p className="rounded-card border border-dashed border-line px-4 py-8 text-center text-meta text-fg-faint">
                还没有版本记录；保存一次修改后即可查看与回滚。
              </p>
            ) : (
              <ol className="space-y-2">
                {versions.map((version) => (
                  <li
                    key={version.version}
                    className="rounded-card border border-line bg-surface px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className="text-sub font-medium text-fg">
                        v{version.version}
                      </span>
                      <span className="text-meta text-fg-muted">
                        {ACTION_LABELS[version.action] ?? version.action}
                      </span>
                      <span className="text-meta text-fg-faint">
                        {formatTime(version.changedAt)}
                      </span>
                      <span className="ml-auto font-mono text-meta text-fg-faint">
                        rev {version.revision} · 角色 {version.characterVersion} ·
                        人格 {version.personaVersion}
                      </span>
                    </div>
                    <p className="mt-1 text-meta text-fg-muted">
                      变更：
                      {version.changedFields.length > 0
                        ? version.changedFields
                            .map((field) => FIELD_LABELS[field] ?? field)
                            .join("、")
                        : "无字段差异"}
                    </p>
                    {version.note && (
                      <p className="mt-0.5 text-meta text-fg-faint">
                        备注：{version.note}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}

            <button
              type="button"
              onClick={() => setView("list")}
              className={btnSoft}
            >
              返回列表
            </button>
          </div>
        )}

        {view === "import" && (
          <div className="mx-auto w-full max-w-[760px] space-y-4 px-4 pb-16 pt-4 sm:px-6">
            {imported ? (
              importResultView
            ) : (
              <>
                <div>
                  <h3 className="text-sub font-semibold text-fg">导入角色包</h3>
                  <p className="mt-0.5 text-meta leading-relaxed text-fg-faint">
                    支持 Lumia 角色包 JSON。导入前会校验 Schema、来源与资源清单；
                    导入后来源一律记为「导入」，不会获得官方身份。
                  </p>
                </div>
                <textarea
                  value={importValue}
                  onChange={(event) => {
                    setImportValue(event.target.value);
                    setPreview(null);
                  }}
                  placeholder='粘贴 {"format":"lumia-character-package", …}'
                  aria-label="角色包 JSON"
                  rows={8}
                  className={textareaCls}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <label className={btnSoft + " cursor-pointer"}>
                    选择文件
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        void file.text().then((text) => {
                          setImportValue(text);
                          setPreview(null);
                        });
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void runPreview()}
                    disabled={busy}
                    className={btnPrimary}
                  >
                    校验并预览
                  </button>
                  <button
                    type="button"
                    onClick={() => setView("list")}
                    className={btnSoft}
                  >
                    取消
                  </button>
                </div>

                {preview && !preview.ok && (
                  <p className="rounded-card border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                    Schema 校验失败：{preview.error}
                  </p>
                )}

                {preview?.ok && preview.package && (
                  <div className="space-y-3 rounded-card border border-line bg-surface p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-accent/20 bg-accent-soft px-2 py-0.5 text-meta text-accent">
                        Schema 校验通过
                      </span>
                      <span className="text-meta text-fg-faint">
                        {preview.package.format} · v{preview.package.packageVersion}
                      </span>
                    </div>
                    <dl className="grid gap-x-6 gap-y-1 text-meta sm:grid-cols-2">
                      <div className="flex gap-2">
                        <dt className="text-fg-faint">角色</dt>
                        <dd className="text-fg-muted">
                          {preview.package.character.identity.name}
                        </dd>
                      </div>
                      <div className="flex gap-2">
                        <dt className="text-fg-faint">来源</dt>
                        <dd className="text-fg-muted">
                          {characterSourceLabel(preview.package.source)}
                        </dd>
                      </div>
                      <div className="flex gap-2">
                        <dt className="text-fg-faint">导出时间</dt>
                        <dd className="text-fg-muted">
                          {formatTime(preview.package.exportedAt)}
                        </dd>
                      </div>
                      <div className="flex gap-2">
                        <dt className="text-fg-faint">模型</dt>
                        <dd className="text-fg-muted">
                          {preview.package.character.appearance.models.length} 个
                        </dd>
                      </div>
                    </dl>

                    <div>
                      <p className="text-meta font-medium text-fg">
                        资源清单 · {preview.checks.length}
                      </p>
                      {preview.checks.length === 0 ? (
                        <p className="mt-1 text-meta text-fg-faint">
                          这个角色包没有资源引用。
                        </p>
                      ) : (
                        <ul className="mt-1.5 space-y-1">
                          {preview.checks.map((check) => (
                            <li
                              key={`${check.resource.kind}:${check.resource.path}`}
                              className="flex flex-wrap items-baseline gap-x-2 text-meta"
                            >
                              <span className="text-fg-muted">
                                {RESOURCE_KIND_LABELS[check.resource.kind] ??
                                  check.resource.kind}
                                {check.resource.required ? "（必需）" : ""}
                              </span>
                              <span className="break-all font-mono text-meta text-fg-faint">
                                {check.resource.path}
                              </span>
                              <span className="ml-auto text-fg-faint">
                                {resourceStatus(check)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {preview.warnings.length > 0 && (
                      <ul className="space-y-1 rounded-control border border-line bg-sunken px-3 py-2 text-meta leading-relaxed text-fg-muted">
                        {preview.warnings.map((warning) => (
                          <li key={warning}>· {warning}</li>
                        ))}
                      </ul>
                    )}

                    {error && (
                      <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                        {error}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() => void runImport()}
                      disabled={busy}
                      className={btnPrimary}
                    >
                      {busy ? "导入中…" : "确认导入"}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {view === "ai" && (
          <div className="mx-auto w-full max-w-[760px] space-y-4 px-4 pb-16 pt-4 sm:px-6">
            <div>
              <h3 className="text-sub font-semibold text-fg">AI 辅助创建</h3>
              <p className="mt-0.5 text-meta leading-relaxed text-fg-faint">
                只生成草稿，不会直接入库；逐项确认后才会保存为「AI 辅助」角色，且永远不是官方角色。
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                <span>角色名称</span>
                <input
                  value={aiName}
                  onChange={(event) => setAiName(event.target.value)}
                  placeholder="例如：雨宫 铃"
                  className={inputCls}
                />
              </label>
              <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                <span>作品（可选）</span>
                <input
                  value={aiSeries}
                  onChange={(event) => setAiSeries(event.target.value)}
                  placeholder="例如：星光计划"
                  className={inputCls}
                />
              </label>
            </div>
            <label className="block space-y-1.5 text-xs font-medium text-fg-muted">
              <span>一句话描述</span>
              <textarea
                value={aiPrompt}
                onChange={(event) => setAiPrompt(event.target.value)}
                placeholder="想让她/他是什么样的人？"
                rows={3}
                className={inputCls + " min-h-[88px] resize-y leading-6"}
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={generateDraft}
                disabled={busy}
                className={btnPrimary}
              >
                生成草稿
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setView("list");
                }}
                className={btnSoft}
              >
                返回
              </button>
            </div>

            {error && !draft && (
              <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                {error}
              </p>
            )}

            {draft && (
              <div className="space-y-3 rounded-card border border-line bg-surface p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-line bg-sunken px-2 py-0.5 text-meta text-fg-muted">
                    AI 生成 · ai-generated
                  </span>
                  <span className="text-meta text-fg-faint">
                    {formatTime(draft.createdAt)} · 未确认不会写入
                  </span>
                </div>

                {(
                  [
                    ["identity", "名称"],
                    ["profile", "资料"],
                    ["persona", "人格"],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 text-meta text-fg-muted"
                  >
                    <input
                      type="checkbox"
                      checked={confirmed[key]}
                      onChange={(event) =>
                        setConfirmed((current) => ({
                          ...current,
                          [key]: event.target.checked,
                        }))
                      }
                    />
                    已确认{label}
                  </label>
                ))}

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                    <span>名称</span>
                    <input
                      value={draftName}
                      onChange={(event) =>
                        editDraft("identity", () =>
                          setDraftName(event.target.value),
                        )
                      }
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                    <span>标语</span>
                    <input
                      value={draftTagline}
                      onChange={(event) =>
                        editDraft("profile", () =>
                          setDraftTagline(event.target.value),
                        )
                      }
                      className={inputCls}
                    />
                  </label>
                </div>
                <label className="block space-y-1.5 text-xs font-medium text-fg-muted">
                  <span>介绍</span>
                  <textarea
                    value={draftDescription}
                    onChange={(event) =>
                      editDraft("profile", () =>
                        setDraftDescription(event.target.value),
                      )
                    }
                    rows={2}
                    className={inputCls + " min-h-[72px] resize-y leading-6"}
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                    <span>性格</span>
                    <input
                      value={draftPersonality}
                      onChange={(event) =>
                        editDraft("persona", () =>
                          setDraftPersonality(event.target.value),
                        )
                      }
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-1.5 text-xs font-medium text-fg-muted">
                    <span>语气</span>
                    <input
                      value={draftTone}
                      onChange={(event) =>
                        editDraft("persona", () =>
                          setDraftTone(event.target.value),
                        )
                      }
                      className={inputCls}
                    />
                  </label>
                </div>
                <label className="block space-y-1.5 text-xs font-medium text-fg-muted">
                  <span>背景</span>
                  <textarea
                    value={draftBackground}
                    onChange={(event) =>
                      editDraft("persona", () =>
                        setDraftBackground(event.target.value),
                      )
                    }
                    rows={2}
                    className={inputCls + " min-h-[72px] resize-y leading-6"}
                  />
                </label>

                {error && (
                  <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                    {error}
                  </p>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void saveDraft()}
                    disabled={
                      busy ||
                      !confirmed.identity ||
                      !confirmed.profile ||
                      !confirmed.persona
                    }
                    className={btnPrimary}
                  >
                    确认并保存
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraft(null)}
                    className={btnSoft}
                  >
                    丢弃草稿
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {view === "list" && (
          <div className="mx-auto w-full max-w-[760px] space-y-5 px-4 pb-16 pt-4 sm:px-6">
            {notes.length > 0 && (
              <div className="space-y-1">
                {notes.map((note, index) => (
                  <p
                    key={`${index}-${note}`}
                    className="rounded-control border border-line bg-sunken px-3 py-1.5 text-meta text-fg-muted"
                  >
                    {note}
                  </p>
                ))}
              </div>
            )}
            {error && (
              <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
                {error}
              </p>
            )}

            {groups.map((group) => (
              <section key={group.id} aria-label={group.label}>
                <div className="mb-2">
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-sub font-semibold text-fg">
                      {group.label}
                    </h3>
                    <span className="text-meta text-fg-faint">
                      {group.characters.length}
                    </span>
                  </div>
                  <p className="mt-0.5 text-meta leading-relaxed text-fg-faint">
                    {group.hint}
                  </p>
                </div>
                {group.characters.length === 0 ? (
                  <p className="rounded-card border border-dashed border-line px-4 py-6 text-center text-meta text-fg-faint">
                    {group.id === "custom"
                      ? "还没有自定义角色，点右上角「+ 新建」。"
                      : group.id === "imported"
                        ? "还没有导入过角色包。"
                        : "官方名册为空。"}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {group.characters.map((character) => {
                      const isOfficial = group.readOnly;
                      return (
                        <li
                          key={character.identity.characterId}
                          className="rounded-card border border-line bg-surface p-2.5 transition hover:border-line-strong"
                        >
                          <div className="flex items-start gap-3">
                            <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-control border border-line bg-sunken">
                              <Avatar character={character} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditor(character)}
                                  className="truncate text-left text-sub font-medium text-fg hover:underline"
                                  title={
                                    isOfficial ? "查看角色" : "编辑角色"
                                  }
                                >
                                  {character.identity.name}
                                </button>
                                <SourceBadge character={character} />
                                {character.metadata.aiAssisted && (
                                  <span className="rounded-full border border-line px-1.5 py-0.5 text-meta leading-4 text-fg-faint">
                                    AI 草稿已确认
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-meta text-fg-faint">
                                {character.profile.tagline?.trim() ||
                                  character.profile.series?.trim() ||
                                  "未填写标语"}
                              </p>
                              <p className="mt-0.5 text-meta text-fg-faint">
                                rev {character.metadata.revision} ·{" "}
                                {character.appearance.models.length} 个模型 ·{" "}
                                {formatTime(character.identity.updatedAt)}
                              </p>
                            </div>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2">
                            <button
                              type="button"
                              onClick={() => openEditor(character)}
                              className={ghostBtn + " !px-2.5 !py-1 !text-meta"}
                            >
                              {isOfficial ? "查看" : "编辑"}
                            </button>
                            {!isOfficial && (
                              <button
                                type="button"
                                onClick={() => openHistory(character)}
                                className={ghostBtn + " !px-2.5 !py-1 !text-meta"}
                              >
                                版本历史
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleCopy(character)}
                              disabled={busy}
                              className={ghostBtn + " !px-2.5 !py-1 !text-meta"}
                            >
                              复制
                            </button>
                            <button
                              type="button"
                              onClick={() => handleExport(character)}
                              className={ghostBtn + " !px-2.5 !py-1 !text-meta"}
                            >
                              导出
                            </button>
                            {!isOfficial &&
                              (deleteTarget ===
                              character.identity.characterId ? (
                                <span className="ml-auto flex items-center gap-1">
                                  <button
                                    type="button"
                                    data-variant="ghost"
                                    data-size="xs"
                                    onClick={() => handleDelete(character)}
                                    disabled={busy}
                                    className="tone-btn border border-danger/25 bg-danger/10 px-2.5 text-danger-strong hover:bg-danger/15"
                                  >
                                    确认删除
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(null)}
                                    className={ghostBtn + " !px-2.5 !py-1 !text-meta"}
                                  >
                                    取消
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget(character.identity.characterId)
                                  }
                                  className="ml-auto rounded-[var(--tone-radius-sm)] px-2.5 py-1 text-meta text-fg-faint transition hover:text-danger-strong"
                                >
                                  删除
                                </button>
                              ))}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ))}

            <p className="text-meta leading-relaxed text-fg-faint">
              角色数据只保存在当前浏览器；导出角色包可以带到其他设备导入。官方角色只读，
              修改前请先「复制」。
            </p>
          </div>
        )}
      </div>
      )}

      {exportPkg && (
        <div className="absolute inset-0 z-[var(--z-modal)] flex flex-col bg-surface">
          <header className="flex shrink-0 items-center gap-2 border-b border-line/70 px-4 pb-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:px-6">
            <div className="mx-auto flex w-full max-w-[760px] items-center gap-2">
              <button
                type="button"
                onClick={() => setExportPkg(null)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-meta text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
              >
                返回
              </button>
              <h2 className="min-w-0 flex-1 truncate text-title-sm font-semibold tracking-[-0.01em] text-fg">
                导出角色包
              </h2>
            </div>
          </header>
          <div className="mx-auto w-full max-w-[760px] space-y-3 px-4 py-4 sm:px-6">
            <div className="rounded-card border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-accent/20 bg-accent-soft px-2 py-0.5 text-meta text-accent">
                  Schema v{exportPkg.packageVersion}
                </span>
                <span className="text-meta text-fg-faint">
                  {exportPkg.format}
                </span>
              </div>
              <dl className="mt-2 grid gap-x-6 gap-y-1 text-meta sm:grid-cols-2">
                <div className="flex gap-2">
                  <dt className="text-fg-faint">角色</dt>
                  <dd className="text-fg-muted">
                    {exportPkg.character.identity.name}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-fg-faint">来源</dt>
                  <dd className="text-fg-muted">
                    {characterSourceLabel(exportPkg.source)}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-fg-faint">导出时间</dt>
                  <dd className="text-fg-muted">
                    {formatTime(exportPkg.exportedAt)}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-fg-faint">资源</dt>
                  <dd className="text-fg-muted">
                    {exportPkg.resources.length} 项
                  </dd>
                </div>
              </dl>
              {exportPkg.resources.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {exportPkg.resources.map((resource) => (
                    <li
                      key={`${resource.kind}:${resource.path}`}
                      className="flex flex-wrap items-baseline gap-x-2 text-meta"
                    >
                      <span className="text-fg-muted">
                        {RESOURCE_KIND_LABELS[resource.kind] ?? resource.kind}
                        {resource.required ? "（必需）" : ""}
                      </span>
                      <span className="break-all font-mono text-meta text-fg-faint">
                        {resource.path}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-meta leading-relaxed text-fg-faint">
                角色包不包含 owner 信息；导入方会得到一份来源为「导入」的副本。
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const ok = downloadCharacterPackage(exportPkg);
                    pushNote(
                      ok
                        ? `已下载 ${exportPkg.character.identity.name} 的角色包`
                        : "浏览器阻止了下载，请检查权限后重试",
                    );
                  }}
                  className={btnPrimary}
                >
                  下载 JSON
                </button>
                <button
                  type="button"
                  onClick={() => setExportPkg(null)}
                  className={btnSoft}
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
