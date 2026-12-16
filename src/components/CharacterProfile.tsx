/**
 * Character Profile：右侧详情 / 移动端第二级页。
 * 数据全部来自 Character Engine（CharacterRecord + Knowledge + relationships），无静态假资料。
 */

import { useMemo, type ReactNode } from "react";
import { CharacterPortrait } from "./CharacterArt";
import {
  characterSourceLabel,
  characterSeries,
  characterTagline,
} from "../lib/character/gallery";
import { loadCharacterKnowledge } from "../lib/character/knowledge/store";
import { queryCharacterRelationships } from "../lib/character/knowledge/query";
import type { CharacterRecord } from "../lib/character/types";

export interface CharacterModelView {
  readonly state: "ready" | "loading" | "error" | "idle" | "none";
  readonly label: string;
  readonly modelName: string;
  readonly detail?: string;
  readonly degraded?: boolean;
}

export interface CharacterProfileProps {
  readonly character: CharacterRecord;
  readonly active: boolean;
  readonly favorite: boolean;
  readonly switching: boolean;
  readonly switchError?: string;
  readonly model: CharacterModelView;
  readonly onToggleFavorite: () => void;
  readonly onStart: () => void;
  readonly onRetryModel: () => void;
  readonly onSkipModel?: () => void;
}

function MetaChip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-sunken px-2.5 py-1 text-meta text-fg-muted">
      {children}
    </span>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-6">
      <h3 className="text-sub font-semibold text-fg">{title}</h3>
      <div className="mt-2 text-sub leading-relaxed text-fg-muted">{children}</div>
    </section>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="text-sub leading-relaxed text-fg-faint">{children}</p>;
}

function StatusDot({ state }: { state: CharacterModelView["state"] }) {
  const color =
    state === "ready"
      ? "bg-success"
      : state === "loading"
        ? "bg-warning animate-pulse"
        : state === "error"
          ? "bg-danger"
          : "bg-fg-faint/60";
  return <span className={`h-2 w-2 shrink-0 rounded-full ${color}`} aria-hidden="true" />;
}

export function CharacterProfile({
  character,
  active,
  favorite,
  switching,
  switchError,
  model,
  onToggleFavorite,
  onStart,
  onRetryModel,
  onSkipModel,
}: CharacterProfileProps) {
  const relationships = useMemo(
    () => queryCharacterRelationships(character.identity.characterId),
    [character.identity.characterId, character.identity.updatedAt],
  );
  const knowledge = useMemo(
    () => loadCharacterKnowledge(character.identity.characterId),
    [character.identity.characterId, character.identity.updatedAt],
  );
  const persona = character.persona;
  const profile = character.profile;
  const tags = profile.tags || [];
  const facts = [
    profile.gender ? `性别：${profile.gender}` : "",
    profile.age ? `年龄：${profile.age}` : "",
    profile.birthday ? `生日：${profile.birthday}` : "",
    profile.height ? `身高：${profile.height}` : "",
  ].filter(Boolean);
  const language = [
    persona.tone,
    persona.firstPerson ? `第一人称：${persona.firstPerson}` : "",
    persona.catchphrases && persona.catchphrases.length > 0
      ? `口癖：${persona.catchphrases.join("、")}`
      : "",
  ].filter(Boolean);
  /** 已在上方分区展示的派生条目不再重复出现在「补充资料」 */
  const shownTitles = new Set([
    "基本身份",
    "角色档案",
    "性格",
    "语气与语言风格",
    "背景故事",
    "喜好与擅长",
    "世界观",
    "重要关系",
  ]);
  const entries = [
    ...(character.knowledge.entries || []).map((entry) => ({
      id: entry.id,
      title: entry.title,
      content: entry.content,
    })),
    ...(knowledge?.items || [])
      .filter((item) => item.layer === "lore" && !shownTitles.has(item.title))
      .slice(0, 3)
      .map((item) => ({ id: item.id, title: item.title, content: item.content })),
  ].filter((entry, index, list) => list.findIndex((item) => item.id === entry.id) === index);

  const primaryLabel = switching
    ? "正在切换…"
    : active && model.state === "error"
      ? "重试模型"
      : switchError
        ? "重试切换"
        : active
          ? "开始对话"
          : "开始交流";
  const canSkipModel = active && model.state === "error" && !switching;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="px-4 pb-6 pt-4 sm:px-5 lg:px-6">
          {/* 立绘：真实 bestdori 立绘 / avatarUrl；没有则中性占位 */}
          <div className="relative h-[clamp(210px,30vh,320px)] overflow-hidden rounded-card bg-sunken">
            <CharacterPortrait character={character} className="h-full w-full" />
            <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
              {active && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-surface/95 px-2.5 py-1 text-meta font-medium text-fg shadow-soft">
                  <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                  使用中
                </span>
              )}
              <span className="inline-flex items-center rounded-full bg-surface/90 px-2.5 py-1 text-meta text-fg-muted shadow-soft">
                {characterSourceLabel(character.identity.source)}
              </span>
            </div>
            <button
              type="button"
              onClick={onToggleFavorite}
              aria-label={favorite ? "取消收藏" : "收藏角色"}
              aria-pressed={favorite}
              className="absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full bg-surface/95 text-fg-muted shadow-soft transition hover:text-fg active:scale-95"
            >
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill={favorite ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 4.5l2.35 4.76 5.25.77-3.8 3.7.9 5.23L12 16.48 7.3 18.96l.9-5.23-3.8-3.7 5.25-.77L12 4.5z" />
              </svg>
            </button>
          </div>

          <div className="mt-4">
            <h2 className="text-title-sm font-semibold tracking-[-0.01em] text-fg">
              {character.identity.name}
            </h2>
            <p className="mt-1 text-sub text-fg-muted">{characterSeries(character)}</p>
            {characterTagline(character) && (
              <p className="mt-2 text-sub leading-relaxed text-fg-muted">
                {characterTagline(character)}
              </p>
            )}
            {(tags.length > 0 || facts.length > 0) && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {facts.map((fact) => (
                  <MetaChip key={fact}>{fact}</MetaChip>
                ))}
                {tags.map((tag) => (
                  <MetaChip key={tag}>#{tag}</MetaChip>
                ))}
              </div>
            )}
          </div>

          {/* 模型状态前置：首屏可见，失败时直接给出真实错误与重试 */}
          <div className="mt-5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sub font-semibold text-fg">Live2D 模型</p>
              <p className="mt-0.5 truncate text-meta text-fg-faint" title={model.modelName}>
                {model.modelName || "该角色未配置 Live2D 模型"}
              </p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-sunken px-2.5 py-1 text-meta text-fg-muted">
              <StatusDot state={model.state} />
              {model.label}
            </span>
          </div>
          {model.state === "error" ? (
            <div className="mt-2.5">
              <p className="text-meta leading-relaxed text-danger-strong">
                {model.detail || "模型加载失败"}
              </p>
              <button
                type="button"
                onClick={onRetryModel}
                className="mt-2 min-h-11 rounded-control border border-border-control px-3 text-meta font-medium text-fg transition hover:bg-sunken"
              >
                重试模型
              </button>
            </div>
          ) : model.degraded && model.state === "ready" ? (
            <p className="mt-2 text-meta text-warning-strong">
              当前为降级显示（静态帧）；角色切换已成功。
            </p>
          ) : null}

          <Section title="介绍">
            {profile.description ? (
              <p className="whitespace-pre-wrap">{profile.description}</p>
            ) : (
              <EmptyLine>这个角色还没有填写介绍。</EmptyLine>
            )}
          </Section>

          <Section title="性格">
            {persona.personality ? (
              <p className="whitespace-pre-wrap">{persona.personality}</p>
            ) : (
              <EmptyLine>暂无性格资料。</EmptyLine>
            )}
          </Section>

          <Section title="语言风格">
            {language.length > 0 ? (
              <p className="whitespace-pre-wrap">{language.join("\n")}</p>
            ) : (
              <EmptyLine>暂无语言风格资料。</EmptyLine>
            )}
          </Section>

          <Section title="背景故事">
            {persona.background ? (
              <p className="whitespace-pre-wrap">{persona.background}</p>
            ) : (
              <EmptyLine>暂无背景故事。</EmptyLine>
            )}
          </Section>

          <Section title="人物关系">
            {relationships.relations.length > 0 ? (
              <ul className="space-y-2.5">
                {relationships.relations.map((relation) => (
                  <li key={`${relation.targetCharacterId}-${relation.type}`}>
                    <span className="font-medium text-fg">
                      {relation.targetName || relation.targetCharacterId}
                    </span>
                    <span className="text-fg-faint">
                      {" "}
                      · {relation.type}
                      {relation.label ? ` / ${relation.label}` : ""}
                      {relation.mutual ? " · 双向" : ""}
                    </span>
                    {relation.description && (
                      <p className="mt-0.5 whitespace-pre-wrap">{relation.description}</p>
                    )}
                  </li>
                ))}
              </ul>
            ) : character.relationships.note ? (
              <p className="whitespace-pre-wrap">{character.relationships.note}</p>
            ) : (
              <EmptyLine>暂无人物关系资料。</EmptyLine>
            )}
          </Section>

          {entries.length > 0 && (
            <Section title="补充资料">
              <ul className="space-y-2.5">
                {entries.slice(0, 4).map((entry) => (
                  <li key={entry.id}>
                    <p className="font-medium text-fg">{entry.title}</p>
                    <p className="mt-0.5 whitespace-pre-wrap">{entry.content}</p>
                  </li>
                ))}
              </ul>
            </Section>
          )}

        </div>
      </div>

      {/* 底部主操作：始终可达，移动端兼容安全区 */}
      <div className="shrink-0 border-t border-line/70 bg-surface px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 sm:px-5 lg:px-6">
        {switchError && (
          <p className="mb-2 text-meta leading-relaxed text-danger-strong" role="alert">
            {switchError}
          </p>
        )}
        <button
          type="button"
          onClick={onStart}
          disabled={switching}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-control bg-brand px-4 text-sub font-medium text-on-brand transition hover:opacity-95 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {switching && (
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-on-brand/40 border-t-on-brand" />
          )}
          {primaryLabel}
        </button>
        <div className="mt-1.5 flex min-h-11 items-center justify-between gap-2">
          <p className="min-w-0 text-meta leading-relaxed text-fg-faint">
            {active
              ? model.state === "loading"
                ? "模型加载中，请稍候"
                : "将回到对话继续交流"
              : "选择角色会调用 Agent 的 switch_character 工具"}
          </p>
          {canSkipModel && onSkipModel && (
            <button
              type="button"
              onClick={onSkipModel}
              className="min-h-11 shrink-0 rounded-control px-2 text-meta font-medium text-fg-muted underline-offset-2 hover:bg-sunken hover:text-fg hover:underline"
            >
              仍然进入对话
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
