// 聊天页的紧凑角色卡片：头像/占位 + 名称 + 当前状态，点击打开角色库面板。
// 只占一行高度，放在消息区上方的正常文档流里，不覆盖消息与输入框。
// 视觉对齐 Tone：hairline 边界（静置无阴影）+ 轻 hover 面，头像 6px 圆角。
import { CharacterAvatar } from "./CharacterAvatar";

export type CharacterCardTone = "accent" | "muted" | "warning" | "danger";

export interface Live2DCharacterCardProps {
  name: string;
  model: string;
  avatarUrl?: string;
  statusLabel: string;
  statusTone: CharacterCardTone;
  /** 加载失败等补充信息，作为 title 展示 */
  detail?: string;
  onOpen: () => void;
}

const DOT_TONE: Record<CharacterCardTone, string> = {
  accent: "bg-accent",
  muted: "bg-fg-faint",
  warning: "bg-warning",
  danger: "bg-danger",
};

const TEXT_TONE: Record<CharacterCardTone, string> = {
  accent: "text-accent",
  muted: "text-fg-faint",
  warning: "text-warning-strong",
  danger: "text-danger-strong",
};

export function Live2DCharacterCard({
  name,
  model,
  avatarUrl,
  statusLabel,
  statusTone,
  detail,
  onOpen,
}: Live2DCharacterCardProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="live2d-character-card"
      title={detail || `${name} · ${statusLabel} · 点击切换角色`}
      aria-label={`当前角色 ${name}，${statusLabel}，打开角色选择`}
      className="group flex w-full min-w-0 items-center gap-2.5 rounded-control border border-line bg-surface px-2.5 py-2 text-left transition duration-[var(--dur-quick)] ease-out hover:border-line-strong hover:bg-[var(--tone-bg-hover)] active:scale-[0.995] sm:w-[268px]"
    >
      <span className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[var(--tone-radius-sm)] border border-line bg-sunken">
        <CharacterAvatar name={name} model={model} src={avatarUrl} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sub font-medium text-fg">
          {name}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-meta">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_TONE[statusTone]}`}
          />
          <span className={`truncate ${TEXT_TONE[statusTone]}`}>
            {statusLabel}
          </span>
        </span>
      </span>
      <span className="shrink-0 text-meta text-fg-faint transition group-hover:text-fg-muted">
        切换
      </span>
      <svg
        className="h-3.5 w-3.5 shrink-0 text-fg-faint transition group-hover:translate-x-0.5 group-hover:text-fg-muted"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
    </button>
  );
}
