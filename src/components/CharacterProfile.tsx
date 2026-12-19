// Character Profile：从 Character Engine 的 Profile / Persona / Knowledge / relationships
// 读取真实资料；缺失字段明确显示「暂无资料」，不生成静态假内容。
import { useEffect, type ReactNode } from "react";
import { normalizeAvatar } from "../lib/avatar";
import type { CharacterGalleryEntry } from "../lib/character/gallery";
import {
  characterModelName,
  resolveCharacterModel,
} from "../lib/character/modelRef";
import type {
  CharacterRecord,
  CharacterRelationType,
} from "../lib/character/types";
import type { Live2dStatus } from "../lib/live2dCore";

export interface CharacterProfileProps {
  entry: CharacterGalleryEntry;
  character: CharacterRecord | null;
  characters: readonly CharacterRecord[];
  sessionId: string;
  activeModel: string;
  live2dStatus: Live2dStatus;
  live2dError?: string;
  starting: boolean;
  startError: string;
  onBack: () => void;
  onStartChat: () => void;
}

const RELATION_LABELS: Record<CharacterRelationType, string> = {
  friend: "朋友",
  family: "家人",
  partner: "伙伴",
  rival: "对手",
  colleague: "同事",
  mentor: "导师",
  other: "其他",
};

function genderLabel(value: string | undefined): string {
  if (value === "female") return "女";
  if (value === "male") return "男";
  if (value === "nonbinary") return "非二元";
  if (value === "unknown") return "未知";
  return "";
}

function TextSection({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
        {title}
      </h3>
      {text ? (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-fg-muted">
          {text}
        </p>
      ) : (
        <p className="mt-2 text-meta text-fg-faint">暂无资料</p>
      )}
    </section>
  );
}

function Section({
  title,
  extra,
  children,
}: {
  title: string;
  extra?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
          {title}
        </h3>
        {extra && <span className="text-meta text-fg-faint">{extra}</span>}
      </div>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="mt-2 text-meta text-fg-faint">{text}</p>;
}

export function CharacterProfile({
  entry,
  character,
  characters,
  sessionId,
  activeModel,
  live2dStatus,
  live2dError,
  starting,
  startError,
  onBack,
  onStartChat,
}: CharacterProfileProps) {
  const identity = character?.identity;
  const profile = character?.profile;
  const persona = character?.persona;
  const knowledge = character?.knowledge;
  const relationships = character?.relationships;

  const displayName = identity?.name?.trim() || entry.name;
  const series = profile?.series?.trim() || entry.band;
  const description =
    profile?.description?.trim() || profile?.tagline?.trim() || "";
  const portrait =
    normalizeAvatar(profile?.portraitUrl) ||
    normalizeAvatar(profile?.avatarUrl) ||
    normalizeAvatar(entry.avatarUrl);

  const model = character ? resolveCharacterModel(character, entry.model) : null;
  const modelName = model ? characterModelName(model) : "";
  const modelLabel =
    model?.label?.trim() ||
    model?.modelId ||
    modelName ||
    "未配置";
  const isActive =
    entry.model === activeModel || (!!modelName && modelName === activeModel);
  const statusLabel = !model
    ? "未配置"
    : isActive
      ? live2dStatus === "loading"
        ? "加载中"
        : live2dStatus === "error"
          ? "加载失败"
          : live2dStatus === "idle"
            ? "已选择"
            : "使用中"
      : "未加载";
  const sourceLabel =
    model?.source.type === "bestdori"
      ? "Bestdori"
      : model?.source.type === "url"
        ? "第三方 URL"
        : model?.source.type === "local"
          ? "本地资源"
          : "";

  const metaRows = [
    { label: "性别", value: genderLabel(profile?.gender) },
    { label: "年龄", value: profile?.age?.trim() || "" },
    { label: "生日", value: profile?.birthday?.trim() || "" },
    { label: "身高", value: profile?.height?.trim() || "" },
  ].filter((row) => row.value);
  const tags = profile?.tags ?? [];

  const byId = new Map(
    characters.map((item) => [item.identity.characterId, item]),
  );
  const relationRows = (relationships?.items ?? []).map((item) => {
    const target = byId.get(item.targetCharacterId);
    return {
      key: `${item.targetCharacterId}-${item.type}-${item.label || ""}`,
      name: target?.identity.name?.trim() || item.targetCharacterId,
      known: Boolean(target),
      type: RELATION_LABELS[item.type] || "其他",
      label: item.label?.trim() || "",
      description: item.description?.trim() || "",
      mutual: item.mutual === true,
    };
  });

  const knowledgeEntries = knowledge?.entries ?? [];
  const hasProfileContent = Boolean(
    description ||
      persona?.personality?.trim() ||
      persona?.tone?.trim() ||
      persona?.background?.trim() ||
      persona?.world?.trim() ||
      knowledgeEntries.length > 0 ||
      relationRows.length > 0,
  );
  const canStart = Boolean(character) && sessionId.trim() !== "" && !starting;
  const blockReason = !character
    ? "该角色尚未建立 Character Engine 档案，暂不能切换。"
    : sessionId.trim() === ""
      ? "当前会话未就绪，暂不能切换角色。"
      : "";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack]);

  return (
    <div className="absolute inset-0 z-[var(--z-modal)] flex flex-col bg-surface lg:left-auto lg:w-[560px] lg:border-l lg:border-line lg:shadow-float">
      <header className="flex shrink-0 items-center gap-2 border-b border-line/70 px-4 pb-3 pt-[max(0.75rem,calc(env(safe-area-inset-top)+0.5rem))] sm:px-6">
        <button
          type="button"
          onClick={onBack}
          title="返回角色列表"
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
          {displayName}
        </h2>
        <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-meta text-fg-faint">
          {entry.source === "official" ? "官方角色" : "自定义"}
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="relative h-[240px] w-full overflow-hidden bg-sunken sm:h-[300px]">
          {portrait ? (
            <img
              src={portrait}
              alt=""
              draggable={false}
              className="h-full w-full object-cover object-top"
            />
          ) : (
            <div
              aria-hidden
              className="flex h-full w-full flex-col items-center justify-center gap-2"
            >
              <span className="grid h-24 w-24 place-items-center rounded-full border border-line bg-surface text-4xl font-medium text-fg-faint">
                {displayName.replace(/\s+/g, "").slice(0, 1) || "?"}
              </span>
              <span className="text-meta text-fg-faint">暂无立绘</span>
            </div>
          )}
        </div>

        <div className="space-y-6 px-4 pb-8 pt-4 sm:px-6">
          <div>
            <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">
              {displayName}
            </h1>
            <p className="mt-1 text-sub text-fg-muted">{series || "作品未填写"}</p>
            {profile?.tagline?.trim() && (
              <p className="mt-2 text-sm leading-6 text-fg-muted">
                {profile.tagline.trim()}
              </p>
            )}
            {identity?.aliases && identity.aliases.length > 0 && (
              <p className="mt-2 text-meta text-fg-faint">
                别名：{identity.aliases.join("、")}
              </p>
            )}
          </div>

          {character && !hasProfileContent && (
            <p className="rounded-control border border-dashed border-line px-3 py-2 text-meta leading-relaxed text-fg-faint">
              该角色档案尚未填写介绍、性格、背景与关系资料。
            </p>
          )}

          {(metaRows.length > 0 || tags.length > 0) && (
            <section>
              <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
                基本资料
              </h3>
              {metaRows.length > 0 && (
                <dl className="mt-2 space-y-1.5">
                  {metaRows.map((row) => (
                    <div key={row.label} className="flex gap-3 text-sm">
                      <dt className="w-10 shrink-0 text-fg-faint">
                        {row.label}
                      </dt>
                      <dd className="min-w-0 text-fg-muted">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-line px-2 py-0.5 text-meta text-fg-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          <TextSection title="介绍" text={description} />
          <TextSection
            title="性格"
            text={persona?.personality?.trim() || ""}
          />

          <section>
            <h3 className="text-sub font-semibold tracking-[0.01em] text-fg">
              语言风格
            </h3>
            {persona?.tone?.trim() ? (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-fg-muted">
                {persona.tone.trim()}
              </p>
            ) : (
              <Empty text="暂无资料" />
            )}
            {persona?.firstPerson?.trim() && (
              <p className="mt-2 text-meta text-fg-faint">
                自称：{persona.firstPerson.trim()}
              </p>
            )}
            {(persona?.catchphrases?.length ?? 0) > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {persona?.catchphrases?.map((phrase) => (
                  <span
                    key={phrase}
                    className="rounded-full border border-line px-2 py-0.5 text-meta text-fg-muted"
                  >
                    “{phrase}”
                  </span>
                ))}
              </div>
            )}
          </section>

          <TextSection
            title="背景故事"
            text={persona?.background?.trim() || persona?.world?.trim() || ""}
          />

          {persona?.likes?.trim() && (
            <TextSection title="喜好" text={persona.likes.trim()} />
          )}

          <Section
            title="人物关系"
            extra={
              relationRows.length > 0 ? `${relationRows.length} 条` : undefined
            }
          >
            {relationRows.length === 0 ? (
              <Empty text="暂无人物关系资料" />
            ) : (
              <ul className="mt-2 divide-y divide-line/60">
                {relationRows.map((row) => (
                  <li key={row.key} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className="text-sm font-medium text-fg">
                        {row.name}
                      </span>
                      <span className="text-meta text-fg-faint">{row.type}</span>
                      {!row.known && (
                        <span className="text-meta text-fg-faint">
                          （角色库未收录）
                        </span>
                      )}
                      {row.mutual && (
                        <span className="text-meta text-fg-faint">双向</span>
                      )}
                    </div>
                    {row.label && (
                      <p className="mt-1 text-meta text-fg-muted">{row.label}</p>
                    )}
                    {row.description && (
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-fg-muted">
                        {row.description}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {relationships?.note?.trim() && (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-fg-muted">
                {relationships.note.trim()}
              </p>
            )}
          </Section>

          <Section
            title="知识"
            extra={
              knowledgeEntries.length > 0
                ? `${knowledgeEntries.length} 条`
                : undefined
            }
          >
            {(knowledge?.verified || knowledge?.allowWebLookup) && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {knowledge?.verified && (
                  <span className="rounded-full border border-accent/25 bg-accent-soft px-2 py-0.5 text-meta text-accent">
                    已核验
                  </span>
                )}
                {knowledge?.allowWebLookup && (
                  <span className="rounded-full border border-line px-2 py-0.5 text-meta text-fg-faint">
                    允许联网补全
                  </span>
                )}
              </div>
            )}
            {knowledgeEntries.length === 0 ? (
              <Empty text="暂无知识条目" />
            ) : (
              <ul className="mt-2 divide-y divide-line/60">
                {knowledgeEntries.map((item) => (
                  <li key={item.id} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-sm font-medium text-fg">
                      {item.title}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-fg-muted">
                      {item.content}
                    </p>
                    {(item.tags?.length ?? 0) > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {item.tags?.map((tag) => (
                          <span
                            key={tag}
                            className="text-meta text-fg-faint"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Live2D 模型">
            {!model ? (
              <Empty text="该角色未配置 Live2D 模型，开始交流后将使用文字对话。" />
            ) : (
              <dl className="mt-2 space-y-1.5">
                <div className="flex gap-3 text-sm">
                  <dt className="w-10 shrink-0 text-fg-faint">模型</dt>
                  <dd className="min-w-0 break-all text-fg-muted">
                    {modelLabel}
                  </dd>
                </div>
                {model.costume?.trim() &&
                  model.costume.trim() !== model.modelId && (
                    <div className="flex gap-3 text-sm">
                      <dt className="w-10 shrink-0 text-fg-faint">服装</dt>
                      <dd className="min-w-0 text-fg-muted">
                        {model.costume.trim()}
                      </dd>
                    </div>
                  )}
                {sourceLabel && (
                  <div className="flex gap-3 text-sm">
                    <dt className="w-10 shrink-0 text-fg-faint">来源</dt>
                    <dd className="min-w-0 text-fg-muted">{sourceLabel}</dd>
                  </div>
                )}
                <div className="flex gap-3 text-sm">
                  <dt className="w-10 shrink-0 text-fg-faint">状态</dt>
                  <dd
                    className={
                      "min-w-0 " +
                      (isActive && live2dStatus === "ready"
                        ? "text-accent"
                        : "text-fg-muted")
                    }
                  >
                    {statusLabel}
                  </dd>
                </div>
                {character &&
                  character.appearance.models.length > 1 && (
                    <div className="flex gap-3 text-sm">
                      <dt className="w-10 shrink-0 text-fg-faint">模型数</dt>
                      <dd className="min-w-0 text-fg-muted">
                        {character.appearance.models.length} 个
                      </dd>
                    </div>
                  )}
              </dl>
            )}
            {isActive && live2dStatus === "error" && live2dError && (
              <p className="mt-2 text-meta leading-relaxed text-danger-strong">
                {live2dError}
              </p>
            )}
          </Section>
        </div>
      </div>

      <footer className="shrink-0 border-t border-line/70 bg-surface px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6">
        {startError && (
          <p className="mb-2 rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-relaxed text-danger-strong">
            {startError}
          </p>
        )}
        {blockReason && (
          <p className="mb-2 text-meta text-fg-faint">{blockReason}</p>
        )}
        <button
          type="button"
          onClick={onStartChat}
          disabled={!canStart}
          className="inline-flex w-full items-center justify-center gap-2 rounded-control bg-brand px-4 py-2.5 text-sm font-medium text-on-brand transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {starting && (
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-on-brand/30 border-t-on-brand" />
          )}
          {starting ? "正在切换…" : "开始交流"}
        </button>
      </footer>
    </div>
  );
}
