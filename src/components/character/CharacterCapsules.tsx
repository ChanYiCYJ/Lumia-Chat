/**
 * Live2D 对话页胶囊
 * ------------------------------------------------------------------
 * - SpeechCapsule：替代沉浸页大消息卡的轻材质语音胶囊（自适应宽度 / 双行 /
 *   展开阅读 / 复制 / 流式 / 错误重试 / 选项）；
 * - ThoughtCapsule：锚定模型头部的思考状态胶囊（三圆点 + 状态文案 + 失败文案）；
 * - CharacterSpeechPanel：只保留最新一条，旧消息平滑退出、新消息淡入缩放。
 *
 * 状态全部来自 CharacterInteractionState（真实 Agent 事件），组件自身不做推断。
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { stripEmotionTag } from "../../lib/live2d";
import { stripToolCmds } from "../../lib/toolCmds";
import type { ChatErrorKind } from "../../lib/chatError";
import type { ChoiceOption } from "../../lib/context/interaction";
import type { CharacterInteractionState } from "../../lib/character/interaction";
import type { HeadAnchor } from "../../lib/live2dAnchor";

export interface CapsuleMessage {
  readonly id?: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly error?: boolean;
  readonly errorKind?: ChatErrorKind;
}

function cleanCapsuleText(content: string): string {
  return stripToolCmds(stripEmotionTag(content)).trim();
}

/* ============================ 语音胶囊 ============================ */

export interface SpeechCapsuleProps {
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  error?: boolean;
  errorKind?: ChatErrorKind;
  ttsOn?: boolean;
  speaking?: boolean;
  busy?: boolean;
  choiceOptions?: readonly ChoiceOption[];
  onChooseOption?: (id: string) => void;
  onSpeak?: () => void;
  onRetry?: () => void;
  /** 附加内容（学习卡片等），放在胶囊正文之后 */
  footer?: ReactNode;
}

export const SpeechCapsule = memo(function SpeechCapsule({
  role,
  content,
  streaming,
  error,
  errorKind,
  ttsOn,
  speaking,
  busy,
  choiceOptions,
  onChooseOption,
  onSpeak,
  onRetry,
  footer,
}: SpeechCapsuleProps) {
  const isUser = role === "user";
  const text = cleanCapsuleText(content);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<number | null>(null);

  // 行数溢出检测：只在内容 / 展开态变化时量一次，不逐帧读取布局
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) {
      setOverflowing(false);
      return;
    }
    if (expanded || streaming) {
      setOverflowing((prev) => (prev ? false : prev));
      return;
    }
    const next = el.scrollHeight > el.clientHeight + 2;
    setOverflowing((prev) => (prev === next ? prev : next));
  }, [text, expanded, streaming]);

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const copy = useCallback(() => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1200);
  }, [text]);

  const clamped = !expanded && !error;

  return (
    <div
      className={`k-capsule-in flex w-full ${isUser ? "justify-end" : "justify-start"}`}
      data-role={role}
      data-streaming={streaming ? "1" : "0"}
    >
      <div
        className={
          "relative w-fit min-w-[88px] max-w-[78%] rounded-[20px] border px-3.5 py-2.5 text-fg shadow-soft backdrop-blur-md transition-[background-color,border-color] duration-[var(--dur-quick)] " +
          (isUser
            ? "rounded-br-md border-accent/25 bg-accent-soft/85"
            : "rounded-bl-md border-line/55 bg-surface/80")
        }
      >
        {error ? (
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <svg
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v5M12 16h.01" />
              </svg>
              <p className="text-sub leading-relaxed text-fg">{text || "生成失败"}</p>
            </div>
            <p className="text-meta leading-relaxed text-fg-faint">
              {errorKind === "auth"
                ? "到设置里重新填写 Key，或改用其他模型服务商"
                : errorKind === "network"
                  ? "检查网络或代理后重试"
                  : "可以稍后重试，或检查设置里的模型配置"}
            </p>
            {onRetry && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onRetry}
                  disabled={busy}
                  className="inline-flex h-7 items-center gap-1 rounded-full bg-brand px-3 text-xs font-medium text-on-brand transition hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  重试
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div
              ref={bodyRef}
              className={
                "whitespace-pre-wrap break-words text-[15px] leading-[1.55] " +
                (clamped ? "line-clamp-2" : "") +
                (expanded ? " max-h-[30dvh] overflow-y-auto overscroll-contain" : "")
              }
            >
              {text}
              {streaming && <span className="stream-caret" aria-hidden="true" />}
            </div>

            {(overflowing || expanded) && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="mt-1 text-meta font-medium text-accent transition hover:opacity-80"
                aria-expanded={expanded}
              >
                {expanded ? "收起" : "展开全文"}
              </button>
            )}

            {!isUser && choiceOptions && choiceOptions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {choiceOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    disabled={busy}
                    onClick={() => onChooseOption?.(option.id)}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface/90 px-2.5 py-1 text-meta font-medium text-fg-muted transition hover:border-accent/50 hover:text-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="font-semibold">{option.id}</span>
                    <span className="max-w-[22ch] truncate">{option.label}</span>
                  </button>
                ))}
              </div>
            )}

            {footer}

            {!streaming && !isUser && (
              <div className="mt-1 flex items-center gap-1 text-fg-faint">
                <button
                  type="button"
                  onClick={copy}
                  className="rounded-full p-1 transition hover:text-fg"
                  title="复制回复"
                  aria-label="复制回复"
                >
                  {copied ? (
                    <svg
                      className="h-3.5 w-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden="true"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    <svg
                      className="h-3.5 w-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                      />
                    </svg>
                  )}
                </button>
                {ttsOn && onSpeak && (
                  <button
                    type="button"
                    onClick={onSpeak}
                    className={
                      "rounded-full p-1 transition hover:text-fg " +
                      (speaking ? "text-accent" : "")
                    }
                    title="朗读"
                    aria-label="朗读"
                  >
                    <svg
                      className="h-4 w-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M19.114 5.636a9 9 0 010 12.728M16.463 8.288a5.25 5.25 0 010 7.424M6.75 8.25l4.72-4.72a.75.75 0 011.28.53v15.88a.75.75 0 01-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.01 9.01 0 012.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75z"
                      />
                    </svg>
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

/* ============================ 思考胶囊 ============================ */

const STATE_LABEL: Record<CharacterInteractionState, string> = {
  idle: "",
  listening: "聆听中",
  thinking: "思考中",
  searching: "搜索中",
  retrieving: "查阅知识",
  tool_executing: "执行中",
  speaking: "表达中",
  success: "完成",
  error: "出错了",
};

function isThoughtState(state: CharacterInteractionState): boolean {
  return (
    state === "listening" ||
    state === "thinking" ||
    state === "searching" ||
    state === "retrieving" ||
    state === "tool_executing" ||
    state === "success" ||
    state === "error"
  );
}

export interface ThoughtCapsuleProps {
  state: CharacterInteractionState;
  detail?: string | null;
  anchor: HeadAnchor | null;
  /** error 态文案；无文案时不展示错误胶囊（错误消息由语音胶囊承载） */
  errorMessage?: string | null;
  onRetry?: () => void;
  /** 看角色模式等场景可整体隐藏 */
  hidden?: boolean;
}

export const ThoughtCapsule = memo(function ThoughtCapsule({
  state,
  detail,
  anchor,
  errorMessage,
  onRetry,
  hidden,
}: ThoughtCapsuleProps) {
  const shouldShow =
    !hidden && !!anchor && isThoughtState(state) && !(state === "error" && !errorMessage);
  const [mounted, setMounted] = useState(shouldShow);
  const [visible, setVisible] = useState(shouldShow);

  useEffect(() => {
    if (shouldShow) {
      setMounted(true);
      const frame = window.requestAnimationFrame(() => setVisible(true));
      return () => window.cancelAnimationFrame(frame);
    }
    setVisible(false);
    const timer = window.setTimeout(() => setMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [shouldShow]);

  if (!mounted || !anchor) return null;

  const placement = anchor.placement;
  const transform =
    placement === "top"
      ? "translate(-50%, -100%)"
      : placement === "right"
        ? "translate(0, -50%)"
        : "translate(-100%, -50%)";

  const label = STATE_LABEL[state];
  const isError = state === "error";
  const isSuccess = state === "success";

  return (
    <div
      className="pointer-events-none absolute z-[var(--z-content)] transition-[opacity,transform] duration-200 ease-out"
      style={{
        left: anchor.xPx,
        top: anchor.yPx,
        maxWidth: anchor.maxWidthPx,
        transform,
        opacity: visible ? 1 : 0,
      }}
      aria-hidden={!visible}
    >
      <div
        role="status"
        aria-live="polite"
        className={
          "pointer-events-auto inline-flex max-w-full items-start gap-2 rounded-full border px-3 py-1.5 text-meta leading-4 shadow-soft backdrop-blur-md " +
          (isError
            ? "border-danger/30 bg-surface/90 text-danger"
            : "border-line/55 bg-surface/85 text-fg-muted")
        }
        style={{ transform: visible ? "scale(1)" : "scale(0.94)", transition: "transform 200ms ease" }}
      >
        {isSuccess ? (
          <svg
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        ) : isError ? (
          <svg
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16h.01" />
          </svg>
        ) : (
          <span className="mt-1 flex shrink-0 items-center gap-1">
            <span className="typing-dot" />
            <span className="typing-dot" />
            <span className="typing-dot" />
          </span>
        )}
          <span className="min-w-0">
            <span className={"block font-medium" + (isError ? " line-clamp-2" : "")}>
              {isError ? errorMessage : label}
            </span>
          {!isError && !isSuccess && detail && (
            <span className="mt-0.5 block max-w-[18ch] truncate text-fg-faint">{detail}</span>
          )}
        </span>
        {isError && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="ml-1 shrink-0 rounded-full border border-danger/30 px-2 py-0.5 text-fg transition hover:bg-danger/10"
          >
            重试
          </button>
        )}
      </div>
    </div>
  );
});

/* ======================== 最新一条消息面板 ======================== */

export interface CharacterSpeechPanelProps {
  message: CapsuleMessage | null;
  streaming?: boolean;
  ttsOn?: boolean;
  speaking?: boolean;
  busy?: boolean;
  choiceOptions?: readonly ChoiceOption[];
  onChooseOption?: (id: string) => void;
  onSpeak?: () => void;
  onRetry?: () => void;
  footer?: ReactNode;
}

function messageKey(message: CapsuleMessage | null): string {
  if (!message) return "none";
  // 同一条助手回复从流式（无 id）到完成（有 id）不触发退出动画
  if (message.role === "assistant") return "assistant";
  return message.id || "user";
}

export const CharacterSpeechPanel = memo(function CharacterSpeechPanel({
  message,
  streaming,
  ttsOn,
  speaking,
  busy,
  choiceOptions,
  onChooseOption,
  onSpeak,
  onRetry,
  footer,
}: CharacterSpeechPanelProps) {
  const key = messageKey(message);
  const currentRef = useRef<CapsuleMessage | null>(message);
  const keyRef = useRef(key);
  const [outgoing, setOutgoing] = useState<CapsuleMessage | null>(null);
  const [enteredKey, setEnteredKey] = useState(key);

  useEffect(() => {
    if (key === keyRef.current) {
      currentRef.current = message;
      return;
    }
    const previous = currentRef.current;
    keyRef.current = key;
    currentRef.current = message;
    setEnteredKey(key);
    if (previous) setOutgoing(previous);
    return undefined;
  }, [key, message]);

  useEffect(() => {
    if (!outgoing) return;
    const timer = window.setTimeout(() => setOutgoing(null), 220);
    return () => window.clearTimeout(timer);
  }, [outgoing]);

  if (!message) return null;

  const renderCapsule = (
    m: CapsuleMessage,
    live: boolean,
    isOutgoing: boolean,
  ) => (
    <SpeechCapsule
      role={m.role}
      content={m.content}
      streaming={live && streaming}
      error={m.error}
      errorKind={m.errorKind}
      ttsOn={ttsOn}
      speaking={speaking}
      busy={busy}
      choiceOptions={!isOutgoing ? choiceOptions : undefined}
      onChooseOption={!isOutgoing ? onChooseOption : undefined}
      onSpeak={!isOutgoing ? onSpeak : undefined}
      onRetry={!isOutgoing ? onRetry : undefined}
      footer={!isOutgoing ? footer : undefined}
    />
  );

  return (
    <div className="relative w-full">
      {outgoing && (
        <div
          key={`out-${keyRef.current}`}
          className="k-capsule-out pointer-events-none absolute inset-x-0 bottom-0"
          aria-hidden="true"
        >
          {renderCapsule(outgoing, false, true)}
        </div>
      )}
      <div key={enteredKey}>{renderCapsule(message, true, false)}</div>
    </div>
  );
});
