// Character Studio 编辑器：分区编辑角色记录，保存走 Phase 6a service（create/update），
// 不直接写 localStorage，也不碰 Live2D 舞台渲染。
import { useMemo, useState, type ReactNode } from "react";
import { normalizeAvatar } from "../lib/avatar";
import { createCustomCharacter, updateCustomCharacter } from "../lib/character/studio";
import type { CharacterRecord } from "../lib/character/types";
import {
  draftFromCharacter,
  draftToCreateInput,
  draftToUpdateInput,
  splitTokens,
  validateStudioDraft,
  STUDIO_EMOTION_LABELS,
  STUDIO_MODEL_SOURCE_TYPES,
  type CharacterEditorDraft,
  type StudioModelDraft,
  type StudioModelSourceType,
} from "../lib/characterStudioDraft";
import {
  localStudioContext,
  studioErrorMessage,
} from "../lib/characterStudioHost";
import {
  btnPrimary,
  btnSoft,
  chipCls,
  chipOff,
  Field,
  inputCls,
  Switch,
} from "./ui";
import { CHARACTER_EMOTIONS } from "../lib/character/expression";

export interface CharacterStudioEditorProps {
  /** null 表示新建。 */
  character: CharacterRecord | null;
  sessionId: string;
  onCancel: () => void;
  onSaved: (character: CharacterRecord, mode: "create" | "update") => void;
}

const textareaCls = inputCls + " min-h-[88px] resize-y leading-6";

function TextField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  textarea = false,
  mono = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  textarea?: boolean;
  mono?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      {textarea ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          rows={3}
          className={textareaCls + (mono ? " font-mono text-meta" : "")}
        />
      ) : (
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className={inputCls + (mono ? " font-mono text-meta" : "")}
        />
      )}
    </Field>
  );
}

function Section({
  title,
  hint,
  right,
  children,
}: {
  title: string;
  hint?: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-line/70 pt-5 first:border-t-0 first:pt-0">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-[0.01em] text-fg">
            {title}
          </h3>
          {hint && (
            <p className="mt-0.5 text-meta leading-relaxed text-fg-faint">
              {hint}
            </p>
          )}
        </div>
        {right}
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function TwoCol({ children }: { children: ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2">{children}</div>;
}

function AssetField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  const src = normalizeAvatar(value);
  return (
    <div>
      <div className="flex items-start gap-3">
        <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-control border border-line bg-sunken">
          {src ? (
            <img
              src={src}
              alt=""
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : (
            <span className="text-meta text-fg-faint">空</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <TextField
            label={label}
            value={value}
            onChange={onChange}
            placeholder="/assets/avatar.png 或 https://…"
            hint={hint}
            mono
          />
        </div>
      </div>
    </div>
  );
}

function newModelDraft(): StudioModelDraft {
  return {
    modelId: "",
    label: "",
    costume: "",
    sourceType: "bestdori",
    sourceValue: "",
    isDefault: false,
  };
}

export function CharacterStudioEditor({
  character,
  sessionId,
  onCancel,
  onSaved,
}: CharacterStudioEditorProps) {
  const [draft, setDraft] = useState<CharacterEditorDraft>(() =>
    draftFromCharacter(character),
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const isOfficial = character?.identity.source === "official";
  const title = character
    ? isOfficial
      ? "查看官方角色（只读）"
      : "编辑角色"
    : "新建角色";

  const patch = (next: Partial<CharacterEditorDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
  };

  const modelCount = draft.models.length;
  const defaultModelId = useMemo(() => {
    const explicit = draft.models.find((model) => model.isDefault);
    return (
      explicit?.modelId ||
      explicit?.sourceValue ||
      draft.models[0]?.modelId ||
      draft.models[0]?.sourceValue ||
      ""
    );
  }, [draft.models]);

  const updateModel = (index: number, next: Partial<StudioModelDraft>) => {
    setDraft((current) => ({
      ...current,
      models: current.models.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...next } : item,
      ),
    }));
  };

  const setDefaultModel = (index: number) => {
    setDraft((current) => ({
      ...current,
      models: current.models.map((item, itemIndex) => ({
        ...item,
        isDefault: itemIndex === index,
      })),
    }));
  };

  const removeModel = (index: number) => {
    setDraft((current) => ({
      ...current,
      models: current.models.filter((_, itemIndex) => itemIndex !== index),
    }));
  };

  const submit = async () => {
    if (saving || isOfficial) return;
    const invalid = validateStudioDraft(draft);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError("");
    const ctx = localStudioContext(sessionId);
    try {
      if (character) {
        const result = await updateCustomCharacter(
          character.identity.characterId,
          draftToUpdateInput(draft, character, note),
          ctx,
        );
        onSaved(result.character, "update");
      } else {
        const created = await createCustomCharacter(
          draftToCreateInput(draft),
          ctx,
        );
        onSaved(created, "create");
      }
    } catch (cause) {
      setError(studioErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-surface">
      <header className="flex shrink-0 items-center gap-2 border-b border-line/70 px-4 pb-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:px-6">
        <div className="mx-auto flex w-full max-w-[760px] items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            title="返回 Studio"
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
            返回
          </button>
          <h2 className="min-w-0 flex-1 truncate text-title-sm font-semibold tracking-[-0.01em] text-fg">
            {title}
          </h2>
          {!isOfficial && (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className={btnPrimary + " shrink-0 !px-3 !py-1.5 !text-meta"}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[760px] space-y-6 px-4 pb-16 pt-4 sm:px-6">
          {isOfficial && (
            <p className="rounded-control border border-line bg-sunken px-3 py-2 text-meta leading-relaxed text-fg-muted">
              官方角色只读。需要修改请先在列表里「复制」，副本会作为自定义角色保存。
            </p>
          )}
          <Section
            title="Identity / Profile"
            hint="身份与公开资料；名称为必填，其余留空即不写入。"
          >
            <TwoCol>
              <TextField
                label="角色名称 *"
                value={draft.name}
                onChange={(value) => patch({ name: value })}
                placeholder="例如：星野 遥"
              />
              <TextField
                label="别名"
                value={draft.aliases}
                onChange={(value) => patch({ aliases: value })}
                placeholder="顿号或逗号分隔"
              />
            </TwoCol>
            <TwoCol>
              <TextField
                label="作品"
                value={draft.series}
                onChange={(value) => patch({ series: value })}
                placeholder="例如：偶像大师"
              />
              <TextField
                label="标签"
                value={draft.tags}
                onChange={(value) => patch({ tags: value })}
                placeholder="顿号分隔，例如：元气、知性"
              />
            </TwoCol>
            <TextField
              label="一句话标语"
              value={draft.tagline}
              onChange={(value) => patch({ tagline: value })}
              placeholder="卡片与详情页的副标题"
            />
            <TextField
              label="介绍"
              value={draft.description}
              onChange={(value) => patch({ description: value })}
              textarea
            />
            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="性别">
                <select
                  value={draft.gender}
                  onChange={(event) =>
                    patch({
                      gender: event.target.value as CharacterEditorDraft["gender"],
                    })
                  }
                  className={inputCls}
                >
                  <option value="">未填写</option>
                  <option value="female">女</option>
                  <option value="male">男</option>
                  <option value="nonbinary">非二元</option>
                  <option value="unknown">未知</option>
                </select>
              </Field>
              <TextField
                label="年龄"
                value={draft.age}
                onChange={(value) => patch({ age: value })}
              />
              <TextField
                label="生日"
                value={draft.birthday}
                onChange={(value) => patch({ birthday: value })}
              />
              <TextField
                label="身高"
                value={draft.height}
                onChange={(value) => patch({ height: value })}
              />
            </div>
          </Section>

          <Section
            title="Persona Prompt"
            hint="人格提示词与角色设定；留空字段不会覆盖已有资料。"
          >
            <TextField
              label="系统提示词"
              value={draft.systemPrompt}
              onChange={(value) => patch({ systemPrompt: value })}
              textarea
              hint="最高优先级的角色指令，保持简短。"
            />
            <TwoCol>
              <TextField
                label="性格"
                value={draft.personality}
                onChange={(value) => patch({ personality: value })}
              />
              <TextField
                label="语气"
                value={draft.tone}
                onChange={(value) => patch({ tone: value })}
              />
            </TwoCol>
            <TwoCol>
              <TextField
                label="世界观"
                value={draft.world}
                onChange={(value) => patch({ world: value })}
              />
              <TextField
                label="背景故事"
                value={draft.background}
                onChange={(value) => patch({ background: value })}
              />
            </TwoCol>
            <TwoCol>
              <TextField
                label="喜好与擅长"
                value={draft.likes}
                onChange={(value) => patch({ likes: value })}
              />
              <TextField
                label="自称"
                value={draft.firstPerson}
                onChange={(value) => patch({ firstPerson: value })}
                placeholder="例如：我 / 咱"
              />
            </TwoCol>
            <TextField
              label="口头禅"
              value={draft.catchphrases}
              onChange={(value) => patch({ catchphrases: value })}
              textarea
              hint="一行一句。"
            />
            <TextField
              label="行为规则"
              value={draft.rules}
              onChange={(value) => patch({ rules: value })}
              textarea
              hint="一行一条，例如「不谈政治」。"
            />
          </Section>

          <Section
            title="Knowledge"
            hint="角色专属知识条目，会随角色包导出；不填写也可以保存。"
            right={
              <button
                type="button"
                onClick={() =>
                  patch({
                    knowledge: [
                      ...draft.knowledge,
                      {
                        id: `kb-${Date.now().toString(36)}`,
                        title: "",
                        content: "",
                        tags: "",
                      },
                    ],
                  })
                }
                className={chipCls + " " + chipOff}
              >
                + 添加条目
              </button>
            }
          >
            {draft.knowledge.length === 0 ? (
              <p className="rounded-control border border-dashed border-line px-3 py-3 text-meta text-fg-faint">
                还没有知识条目。
              </p>
            ) : (
              <div className="space-y-2.5">
                {draft.knowledge.map((entry, index) => (
                  <div
                    key={entry.id || index}
                    className="rounded-control border border-line p-3"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1 space-y-2">
                        <input
                          value={entry.title}
                          onChange={(event) =>
                            patch({
                              knowledge: draft.knowledge.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, title: event.target.value }
                                  : item,
                              ),
                            })
                          }
                          placeholder="条目标题"
                          aria-label={`知识条目 ${index + 1} 标题`}
                          className={inputCls}
                        />
                        <textarea
                          value={entry.content}
                          onChange={(event) =>
                            patch({
                              knowledge: draft.knowledge.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, content: event.target.value }
                                  : item,
                              ),
                            })
                          }
                          placeholder="条目内容"
                          aria-label={`知识条目 ${index + 1} 内容`}
                          rows={2}
                          className={textareaCls}
                        />
                        <input
                          value={entry.tags}
                          onChange={(event) =>
                            patch({
                              knowledge: draft.knowledge.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, tags: event.target.value }
                                  : item,
                              ),
                            })
                          }
                          placeholder="标签（可选，顿号分隔）"
                          aria-label={`知识条目 ${index + 1} 标签`}
                          className={inputCls}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          patch({
                            knowledge: draft.knowledge.filter(
                              (_, itemIndex) => itemIndex !== index,
                            ),
                          })
                        }
                        title="删除条目"
                        aria-label={`删除知识条目 ${index + 1}`}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-fg-faint transition hover:bg-[var(--tone-bg-hover)] hover:text-danger-strong"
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
                            d="M6 18L18 6M6 6l12 12"
                          />
                        </svg>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <Switch
              on={draft.allowWebLookup}
              onChange={(value) => patch({ allowWebLookup: value })}
              label="允许联网查询"
              sub="知识库没有答案时，允许 Agent 搜索后再回答。"
            />
          </Section>

          <Section
            title="Appearance"
            hint="头像 / 立绘 / 背景与 Live2D 模型绑定；没有模型也可以保存。"
          >
            <AssetField
              label="头像地址"
              value={draft.avatarUrl}
              onChange={(value) => patch({ avatarUrl: value })}
              hint="只支持站内相对路径或可信图片域名。"
            />
            <AssetField
              label="立绘地址"
              value={draft.portraitUrl}
              onChange={(value) => patch({ portraitUrl: value })}
            />
            <AssetField
              label="背景地址"
              value={draft.backgroundUrl}
              onChange={(value) => patch({ backgroundUrl: value })}
            />

            <div className="rounded-control border border-line">
              <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-meta font-medium text-fg">
                    模型绑定 · {modelCount} 个
                  </p>
                  <p className="mt-0.5 truncate text-meta text-fg-faint">
                    {modelCount === 0
                      ? "未绑定模型（可保存，舞台会显示空态）"
                      : `默认模型：${defaultModelId}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    patch({ models: [...draft.models, newModelDraft()] })
                  }
                  className={chipCls + " shrink-0 " + chipOff}
                >
                  + 添加模型
                </button>
              </div>
              {draft.models.length === 0 ? (
                <p className="px-3 py-4 text-meta leading-relaxed text-fg-faint">
                  一个角色可以绑定多个模型（例如不同服装），也可以不绑定。
                </p>
              ) : (
                <div className="divide-y divide-line/70">
                  {draft.models.map((model, index) => (
                    <div key={index} className="space-y-2 px-3 py-3">
                      <div className="flex items-center gap-2">
                        <label className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-meta text-fg-muted">
                          <input
                            type="radio"
                            checked={model.isDefault}
                            onChange={() => setDefaultModel(index)}
                            name="studio-default-model"
                            aria-label={`把模型 ${index + 1} 设为默认`}
                          />
                          <span>默认</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => removeModel(index)}
                          className="text-meta text-fg-faint transition hover:text-danger-strong"
                        >
                          移除
                        </button>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          value={model.sourceType}
                          onChange={(event) =>
                            updateModel(index, {
                              sourceType: event.target
                                .value as StudioModelSourceType,
                            })
                          }
                          aria-label={`模型 ${index + 1} 来源类型`}
                          className={inputCls}
                        >
                          {STUDIO_MODEL_SOURCE_TYPES.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                        <input
                          value={model.sourceValue}
                          onChange={(event) =>
                            updateModel(index, { sourceValue: event.target.value })
                          }
                          placeholder={
                            model.sourceType === "bestdori"
                              ? "例如 026_casual"
                              : model.sourceType === "url"
                                ? "https://…/model.json"
                                : "/models/xxx.model3.json"
                          }
                          aria-label={`模型 ${index + 1} 来源`}
                          className={inputCls}
                        />
                        <input
                          value={model.modelId}
                          onChange={(event) =>
                            updateModel(index, { modelId: event.target.value })
                          }
                          placeholder="模型 id（留空用来源值）"
                          aria-label={`模型 ${index + 1} id`}
                          className={inputCls}
                        />
                        <input
                          value={model.label}
                          onChange={(event) =>
                            updateModel(index, { label: event.target.value })
                          }
                          placeholder="显示名 / 服装（可选）"
                          aria-label={`模型 ${index + 1} 显示名`}
                          className={inputCls}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Section>

          <Section
            title="表情与动作映射"
            hint="emotion → 表情或动作名；留空沿用默认（neutral）。"
          >
            <div className="grid gap-2 sm:grid-cols-2">
              {CHARACTER_EMOTIONS.map((emotion) => (
                <Field key={emotion} label={STUDIO_EMOTION_LABELS[emotion]}>
                  <input
                    value={draft.emotions[emotion].expression}
                    onChange={(event) =>
                      patch({
                        emotions: {
                          ...draft.emotions,
                          [emotion]: { expression: event.target.value },
                        },
                      })
                    }
                    placeholder={`${emotion} 的表情或动作名`}
                    aria-label={`${emotion} 表情或动作`}
                    className={inputCls}
                  />
                </Field>
              ))}
            </div>
          </Section>

          <Section
            title="Voice"
            hint="语音完全可选；留空表示使用默认 TTS 设置。"
          >
            <Switch
              on={draft.voice.enabled}
              onChange={(value) =>
                patch({ voice: { ...draft.voice, enabled: value } })
              }
              label="启用角色语音"
              sub="关闭后不会朗读回复。"
            />
            <TwoCol>
              <Field label="TTS 来源">
                <select
                  value={draft.voice.ttsSource}
                  onChange={(event) =>
                    patch({
                      voice: {
                        ...draft.voice,
                        ttsSource: event.target
                          .value as CharacterEditorDraft["voice"]["ttsSource"],
                      },
                    })
                  }
                  className={inputCls}
                >
                  <option value="">未设置</option>
                  <option value="backend">后端 TTS</option>
                  <option value="thirdparty">第三方 TTS</option>
                </select>
              </Field>
              <Field label="音量">
                <select
                  value={draft.voice.volume}
                  onChange={(event) =>
                    patch({
                      voice: {
                        ...draft.voice,
                        volume: event.target
                          .value as CharacterEditorDraft["voice"]["volume"],
                      },
                    })
                  }
                  className={inputCls}
                >
                  <option value="">未设置</option>
                  <option value="low">低</option>
                  <option value="medium">中</option>
                  <option value="high">高</option>
                </select>
              </Field>
            </TwoCol>
            <TwoCol>
              <TextField
                label="音色 ID"
                value={draft.voice.voiceId}
                onChange={(value) =>
                  patch({ voice: { ...draft.voice, voiceId: value } })
                }
                mono
              />
              <TextField
                label="TTS 音色"
                value={draft.voice.ttsVoice}
                onChange={(value) =>
                  patch({ voice: { ...draft.voice, ttsVoice: value } })
                }
              />
            </TwoCol>
            <TextField
              label="TTS 模板"
              value={draft.voice.ttsTemplate}
              onChange={(value) =>
                patch({ voice: { ...draft.voice, ttsTemplate: value } })
              }
              hint="可选；后端需要的模板名。"
            />
            <TextField
              label="语速"
              value={draft.voice.speed}
              onChange={(value) =>
                patch({ voice: { ...draft.voice, speed: value } })
              }
              placeholder="例如 1"
            />
          </Section>

          {character && (
            <TextField
              label="本次改动说明"
              value={note}
              onChange={setNote}
              placeholder="会写入版本历史"
            />
          )}

          {error && (
            <p className="rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
              {error}
            </p>
          )}

          {!isOfficial && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void submit()}
                disabled={saving}
                className={btnPrimary}
              >
                {saving ? "保存中…" : character ? "保存修改" : "创建角色"}
              </button>
              <button type="button" onClick={onCancel} className={btnSoft}>
                取消
              </button>
              {draft.tags.trim() && (
                <span className="ml-auto truncate text-meta text-fg-faint">
                  {splitTokens(draft.tags).length} 个标签
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
