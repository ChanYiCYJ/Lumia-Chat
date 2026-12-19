// Live2D 对话页 · 角色状态胶囊
// ------------------------------------------------------------------
// 1. 思考胶囊：订阅角色交互状态机（thinking / searching / retrieving /
//    tool_executing / speaking / error），只展示事实，不做关键词或定时推断；
// 2. 语音/说话胶囊（仅手机沉浸传入 tts/说话参数时渲染）：桌面只走状态胶囊，
//    不传参数时输出与旧版桌面完全一致；
// 3. 头部锚点：胶囊固定挂在角色头顶安全区（顶栏下方、五官上方），
//    既不遮挡角色表情，也给悬浮层一个统一挂载点。
import { memo, useEffect, useRef, useState, type RefObject } from "react";
import type { CharacterInteractionSnapshot } from "../lib/character/interaction";
import {
  getCharacterHeadAnchor,
  subscribe as subscribeLive2d,
} from "../lib/live2dCore";
import {
  DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
  fallbackCharacterHeadAnchor,
  type CharacterHeadAnchor,
  type CharacterHeadAnchorRatios,
} from "../lib/live2dAnchor";
import { CharacterSpeechCapsule } from "./CharacterSpeechCapsule";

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

/** 语音胶囊文案：朗读中 > 已开 > 已关 */
export function voiceCapsuleLabel(ttsOn: boolean, speaking: boolean): string {
  if (speaking) return "朗读中";
  return ttsOn ? "语音已开" : "语音已关";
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
  /** 模型坐标不可用时的兜底比例（默认值见 DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS） */
  fallbackAnchor?: CharacterHeadAnchorRatios;
  /** 手机沉浸：TTS 是否开启（不传则不渲染语音胶囊，桌面保持纯状态胶囊） */
  ttsOn?: boolean;
  /** 手机沉浸：当前是否有 TTS 正在播放（speakingIdx >= 0） */
  speaking?: boolean;
  /** 手机沉浸：点击语音胶囊开/关朗读 */
  onToggleVoice?: () => void;
  /** 手机沉浸：当前 AI 文本（说话胶囊）；为空时不渲染 */
  speechText?: string;
  /** 是否仍在流式填充 */
  speechStreaming?: boolean;
  /** 淡入淡出开关（工作态淡出，结束保持可见） */
  speechVisible?: boolean;
  /** 消息标识：变化时说话胶囊淡入替换 */
  speechMessageId?: string;
}

/**
 * 读取角色头部锚点：模型就绪时用变换矩阵，未就绪时用宿主容器尺寸 + 可配置比例。
 * 窗口/横竖屏/视觉视口/DPR/核心状态变化都重新取，适应缩放与安全区。
 */
function useCharacterHeadAnchor(
  hostRef: RefObject<HTMLDivElement | null>,
  ratios: CharacterHeadAnchorRatios,
): CharacterHeadAnchor | null {
  const [anchor, setAnchor] = useState<CharacterHeadAnchor | null>(null);

  useEffect(() => {
    const update = () => {
      const rect = hostRef.current?.getBoundingClientRect();
      const next = getCharacterHeadAnchor(ratios);
      // 实现未就绪时 wrapper 以视口兜底；这里改用真实宿主容器尺寸，
      // 桌面（对话列）与手机沉浸共用同一套坐标。
      if (
        next.source === "fallback" &&
        rect &&
        rect.width > 1 &&
        rect.height > 1
      ) {
        setAnchor(fallbackCharacterHeadAnchor(rect.width, rect.height, ratios));
        return;
      }
      setAnchor(next);
    };

    update();
    const unsub = subscribeLive2d(update);
    const vv = window.visualViewport;
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    vv?.addEventListener("resize", update);
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        : null;
    media?.addEventListener?.("change", update);
    return () => {
      unsub();
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      vv?.removeEventListener("resize", update);
      media?.removeEventListener?.("change", update);
    };
  }, [hostRef, ratios]);

  return anchor;
}

export const Live2DInteractionCapsules = memo(
  function Live2DInteractionCapsules({
    snapshot,
    fallbackAnchor = DEFAULT_CHARACTER_HEAD_ANCHOR_RATIOS,
    ttsOn,
    speaking,
    onToggleVoice,
    speechText,
    speechStreaming = false,
    speechVisible = true,
    speechMessageId,
  }: Live2DInteractionCapsulesProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const anchor = useCharacterHeadAnchor(hostRef, fallbackAnchor);
    const status = interactionStatusLabel(snapshot);
    const isError = snapshot.state === "error";
    const tooltip =
      snapshot.state === "tool_executing" && snapshot.lastToolName
        ? snapshot.lastToolName
        : status ?? undefined;
    // 状态/语音胶囊放头顶上方；说话胶囊放下巴下方（都不覆盖五官）
    const statusTop = anchor ? Math.max(anchor.y - 40, 8) : 8;
    // 头顶行同样按内容宽度布局，避免 left 定位把可用宽度压窄导致换行压到脸上
    const statusMaxWidth = anchor
      ? Math.max(160, anchor.containerWidth - 24)
      : 320;
    const statusLeft = anchor
      ? Math.min(
          Math.max(anchor.x, statusMaxWidth / 2 + 12),
          Math.max(
            anchor.containerWidth - statusMaxWidth / 2 - 12,
            statusMaxWidth / 2 + 12,
          ),
        )
      : 0;
    const hasSpeech = speechText !== undefined;
    const speechTop = anchor ? anchor.y + anchor.height + 10 : 0;
    // 最大宽度 78%（要求 75–80%），桌面再收敛到 520px 保证阅读行长
    const speechMaxWidth = anchor
      ? Math.max(200, Math.min(anchor.containerWidth * 0.78, 520))
      : 320;
    // 水平方向按锚点居中，同时把胶囊夹在容器内，避免角色被拖到边缘时溢出
    const speechLeft = anchor
      ? Math.min(
          Math.max(anchor.x, speechMaxWidth / 2 + 12),
          Math.max(
            anchor.containerWidth - speechMaxWidth / 2 - 12,
            speechMaxWidth / 2 + 12,
          ),
        )
      : 0;

    return (
      <div
        ref={hostRef}
        data-character-head-anchor={CHARACTER_HEAD_ANCHOR}
        data-head-anchor-source={anchor?.source ?? "pending"}
        data-head-anchor-basis={anchor?.basis ?? "pending"}
        data-head-anchor-x={anchor ? Math.round(anchor.x) : undefined}
        data-head-anchor-y={anchor ? Math.round(anchor.y) : undefined}
        data-head-anchor-width={anchor ? Math.round(anchor.width) : undefined}
        data-head-anchor-height={anchor ? Math.round(anchor.height) : undefined}
        className="pointer-events-none absolute inset-0 z-[var(--z-content)]"
      >
        {anchor && (status || onToggleVoice) && (
          <div
            className="absolute flex w-max -translate-x-1/2 flex-wrap items-center justify-center gap-1.5"
            style={{
              left: statusLeft,
              top: statusTop,
              maxWidth: statusMaxWidth,
            }}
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
            {onToggleVoice && (
              <button
                type="button"
                onClick={onToggleVoice}
                aria-pressed={!!ttsOn}
                data-voice-state={speaking ? "speaking" : ttsOn ? "on" : "off"}
                title={ttsOn ? "关闭语音朗读" : "开启语音朗读"}
                className={
                  "pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-pill border bg-surface/85 px-3 text-xs shadow-soft backdrop-blur transition duration-[var(--dur-quick)] ease-out hover:border-line-strong hover:text-fg active:scale-[0.98] " +
                  (speaking
                    ? "border-accent/50 text-accent"
                    : "border-line text-fg-muted")
                }
              >
                <VoiceIcon on={!!ttsOn} speaking={!!speaking} />
                <span>{voiceCapsuleLabel(!!ttsOn, !!speaking)}</span>
                {speaking && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
                    aria-hidden="true"
                  />
                )}
              </button>
            )}
          </div>
        )}
        {anchor && hasSpeech && (
          <CharacterSpeechCapsule
            key={speechMessageId || "speech"}
            text={speechText || ""}
            streaming={speechStreaming}
            visible={speechVisible}
            maxWidth={speechMaxWidth}
            style={{ left: speechLeft, top: speechTop }}
          />
        )}
      </div>
    );
  },
);
