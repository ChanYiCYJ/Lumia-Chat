// 统一的角色头像 / 预览占位。
// 真实头像或立绘优先；缺失或加载失败时展示同一套剪影占位，
// 不再退回「名字首字」——官方名册本身没有头像资源，单字会让卡片像坏图且无法区分。
import { useEffect, useState } from "react";
import { normalizeAvatar } from "../lib/avatar";

// 占位统一走 Tone 中性色梯（三阶墨色透明度），明暗主题自适应，不再使用彩色粉盒。
const TINTS = [
  {
    bg: "color-mix(in oklab, var(--tone-ink) 6%, transparent)",
    ink: "color-mix(in oklab, var(--tone-ink) 34%, transparent)",
  },
  {
    bg: "color-mix(in oklab, var(--tone-ink) 9%, transparent)",
    ink: "color-mix(in oklab, var(--tone-ink) 38%, transparent)",
  },
  {
    bg: "color-mix(in oklab, var(--tone-ink) 12%, transparent)",
    ink: "color-mix(in oklab, var(--tone-ink) 42%, transparent)",
  },
] as const;

/** 同一模型 / 名字始终得到同一阶灰，避免每张卡片看起来完全一样。 */
function tintOf(key: string): (typeof TINTS)[number] {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return TINTS[hash % TINTS.length];
}

export interface CharacterAvatarProps {
  /** 角色显示名（仅用于稳定取色，不渲染文字） */
  name?: string;
  /** 模型名（优先用于取色） */
  model?: string;
  /** profile.avatarUrl / profile.portraitUrl */
  src?: string | null;
  className?: string;
  imageClassName?: string;
  /** 立绘用 contain，头像用 cover */
  fit?: "cover" | "contain";
}

export function CharacterAvatar({
  name = "",
  model = "",
  src,
  className = "",
  imageClassName = "",
  fit = "cover",
}: CharacterAvatarProps) {
  const normalized = normalizeAvatar(src);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [normalized]);

  if (normalized && !broken) {
    return (
      <img
        src={normalized}
        alt=""
        loading="lazy"
        draggable={false}
        data-character-avatar="image"
        onError={() => setBroken(true)}
        className={`h-full w-full select-none ${fit === "contain" ? "object-contain" : "object-cover"} ${imageClassName}`}
      />
    );
  }

  const tint = tintOf(model.trim() || name.trim() || "character");
  return (
    <span
      aria-hidden="true"
      data-character-avatar="placeholder"
      className={`relative block h-full w-full overflow-hidden rounded-[inherit] ${className}`}
      style={{ backgroundColor: tint.bg }}
    >
      <svg
        viewBox="0 0 64 64"
        preserveAspectRatio="xMidYMid slice"
        className="h-full w-full"
      >
        <rect width="64" height="64" fill={tint.bg} />
        <circle cx="32" cy="24" r="10.5" fill={tint.ink} opacity="0.3" />
        <path
          d="M11.5 64c1.7-13.6 9.8-21 20.5-21s18.8 7.4 20.5 21z"
          fill={tint.ink}
          opacity="0.26"
        />
        <path
          d="M46.5 12.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.2z"
          fill={tint.ink}
          opacity="0.38"
        />
      </svg>
    </span>
  );
}
