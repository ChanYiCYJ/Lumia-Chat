/**
 * 角色头像 / 立绘。
 * 只渲染真实资源（角色 avatarUrl 或 bestdori 卡图/立绘）；加载失败或无资源时显示中性占位。
 */

import { useEffect, useState } from "react";
import {
  characterAvatarUrl,
  characterPortraitUrl,
} from "../lib/character/gallery";
import type { CharacterRecord } from "../lib/character/types";

function PersonGlyph({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="3.4" />
      <path d="M5.5 19.2c.9-3.1 3.4-4.8 6.5-4.8s5.6 1.7 6.5 4.8" />
    </svg>
  );
}

export function CharacterAvatar({
  character,
  className = "h-11 w-11",
  imgClassName = "",
  eager = false,
}: {
  character: CharacterRecord;
  className?: string;
  imgClassName?: string;
  /** 首屏卡片 / 当前角色头像优先加载 */
  eager?: boolean;
}) {
  const src = characterAvatarUrl(character);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  if (!src || failed) {
    return (
      <span
        className={`grid shrink-0 place-items-center overflow-hidden bg-sunken text-fg-faint ${className}`}
        aria-label={`${character.identity.name}（暂无头像）`}
        role="img"
      >
        <PersonGlyph className="h-[46%] w-[46%]" />
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={character.identity.name}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className={`shrink-0 bg-sunken object-cover object-[50%_22%] ${className} ${imgClassName}`}
    />
  );
}

export function CharacterPortrait({
  character,
  className = "",
}: {
  character: CharacterRecord;
  className?: string;
}) {
  const src = characterPortraitUrl(character);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  if (!src || failed) {
    return (
      <div
        className={`grid place-items-center bg-sunken text-fg-faint ${className}`}
        role="img"
        aria-label={`${character.identity.name}（暂无立绘）`}
      >
        <span className="flex flex-col items-center gap-2">
          <PersonGlyph className="h-10 w-10" />
          <span className="text-meta">暂无立绘</span>
        </span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={`${character.identity.name} 立绘`}
      loading="eager"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className={`bg-sunken object-contain ${className}`}
    />
  );
}
