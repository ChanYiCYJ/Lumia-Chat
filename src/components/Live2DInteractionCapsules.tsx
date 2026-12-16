// Live2D 对话页 · 角色交互胶囊
// ------------------------------------------------------------------
// 三件事：
// 1. 思考胶囊：订阅角色交互状态机（thinking / searching / retrieving /
//    tool_executing / speaking / error），只展示事实，不做关键词或定时推断；
// 2. 语音胶囊：TTS 开关 + 朗读中状态（朗读由 playTTS 真实播放驱动）；
// 3. 头部锚点：胶囊固定挂在角色头顶安全区（顶栏下方、五官上方），
//    既不遮挡角色表情，也给后续悬浮层一个统一挂载点。
import { memo } from "react";
import type { CharacterInteractionSnapshot } from "../lib/character/interaction";

export type CapsuleSnapshot = Pick<
  CharacterInteractionSnapshot,
  "state" | "lastToolName" | "active"
>;

/** 头部锚点标识：胶囊挂在角色头顶，不覆盖脸部 */
export const CHARACTER_HEAD_ANCHOR = "character-head-anchor";

/**
 * 交互状态 → 思考胶囊文案。
 * idle / success 不展示（避免成功态长期挂在角色脸上），error 展示到下一轮开始。
 */
export function interactionStatusLabel(
  snapshot: CapsuleSnapshot,
): string | null {
  switch (snapshot.state) {
    case "listening":
      return "已收到，正在准备…";
    case "thinking":
      return "正在思考…";
    case "searching":
      return snapshot.active.webSearch > 1
        ? `正在联网搜索 · ${snapshot.active.webSearch}`
        : "正在联网搜索…";
    case "retrieving":
      return "正在检索知识库…";
    case "tool_executing":
      return "正在执行工具…";
    case "speaking":
      return "正在回复…";
    case "error":
      return "这次没有完成";
    case "success":
    case "idle":
    default:
      return null;
  }
}

/** 语音胶囊文案：朗读中 > 已开 > 已关 */
export function voiceCapsuleLabel(ttsOn: boolean, speaking: boolean): string {
  if (speaking) return "朗读中";
  return ttsOn ? "语音已开" : "语音已关";
}

function Spinner() {
  return (
    <svg
      className="h-3 w-3 shrink-0 animate-spin"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-90"
        fill="currentColor"
        d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
      />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg
      className="h-3 w-3 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5h.01" />
    </svg>
  );
}

function VoiceIcon({ on, speaking }: { on: boolean; speaking: boolean }) {
  if (speaking) {
    return (
      <svg
        className="h-3.5 w-3.5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M11 5L6 9H3v6h3l5 4V5z" />
        <path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" />
      </svg>
    );
  }
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 5L6 9H3v6h3l5 4V5z" />
      {on ? (
        <path d="M15.5 8.5a5 5 0 010 7" />
      ) : (
        <path d="M16 9l5 6M21 9l-5 6" />
      )}
    </svg>
  );
}

export interface Live2DInteractionCapsulesProps {
  /** 交互状态机快照（AIChat 订阅后透传） */
  snapshot: CapsuleSnapshot;
  ttsOn: boolean;
  /** 当前是否有 TTS 正在播放（speakingIdx >= 0） */
  speaking: boolean;
  /** 点击语音胶囊：开/关朗读 */
  onToggleVoice: () => void;
}

export const Live2DInteractionCapsules = memo(
  function Live2DInteractionCapsules({
    snapshot,
    ttsOn,
    speaking,
    onToggleVoice,
  }: Live2DInteractionCapsulesProps) {
    const status = interactionStatusLabel(snapshot);
    const isError = snapshot.state === "error";
    const tooltip =
      snapshot.state === "tool_executing" && snapshot.lastToolName
        ? snapshot.lastToolName
        : status ?? undefined;

    return (
      <div
        data-character-head-anchor={CHARACTER_HEAD_ANCHOR}
        className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+3.5rem)] z-[var(--z-content)] flex flex-wrap items-center justify-center gap-1.5 px-4"
      >
        {status && (
          <div
            role="status"
            aria-live="polite"
            data-interaction-state={snapshot.state}
            title={tooltip}
            className={
              "inline-flex max-w-full items-center gap-1.5 rounded-pill border px-3 py-1.5 text-xs shadow-soft backdrop-blur " +
              (isError
                ? "border-warning/40 bg-surface/90 text-warning-strong"
                : "border-line bg-surface/85 text-fg-muted")
            }
          >
            {isError ? <WarningIcon /> : <Spinner />}
            <span className="truncate">{status}</span>
          </div>
        )}
        <button
          type="button"
          onClick={onToggleVoice}
          aria-pressed={ttsOn}
          data-voice-state={speaking ? "speaking" : ttsOn ? "on" : "off"}
          title={ttsOn ? "关闭语音朗读" : "开启语音朗读"}
          className={
            "pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-pill border bg-surface/85 px-3 text-xs shadow-soft backdrop-blur transition duration-[var(--dur-quick)] ease-out hover:border-line-strong hover:text-fg active:scale-[0.98] " +
            (speaking
              ? "border-accent/50 text-accent"
              : "border-line text-fg-muted")
          }
        >
          <VoiceIcon on={ttsOn} speaking={speaking} />
          <span>{voiceCapsuleLabel(ttsOn, speaking)}</span>
          {speaking && (
            <span
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
              aria-hidden="true"
            />
          )}
        </button>
      </div>
    );
  },
);
