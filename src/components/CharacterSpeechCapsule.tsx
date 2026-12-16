// Character Speech Capsule — Live2D 对话页的「AI 说话胶囊」
// ------------------------------------------------------------------
// - 角色旁显示当前 AI 文本，流式逐字填充；
// - 宽度按内容自适应，最大宽度由调用方按角色区域 75–80% 计算；
// - 默认最多两行，长文可展开阅读，展开后保留复制；
// - 绝对定位 + 只做透明度/位移动画，尺寸变化不推挤页面其它元素；
// - 结束后保持可见，下一条 AI 消息到达时由父级换 key 淡入替换。
import { useEffect, useRef, useState, type CSSProperties } from "react";

export interface CharacterSpeechCapsuleProps {
  /** 当前 AI 文本（已剥离工具指令/表情标签） */
  text: string;
  /** 是否仍在流式填充（显示光标） */
  streaming?: boolean;
  /** 淡入淡出开关：false 时只降透明度并禁用交互，不改变布局 */
  visible?: boolean;
  /** 胶囊最大宽度（px，调用方按容器 75–80% 计算） */
  maxWidth: number;
  /** 定位（left / top），由头部锚点计算 */
  style?: CSSProperties;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 继续走兼容路径 */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CharacterSpeechCapsule({
  text,
  streaming = false,
  visible = true,
  maxWidth,
  style,
}: CharacterSpeechCapsuleProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  // 真实测量是否被两行截断（流式增长/换行都会重新判断）
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || expanded) return;
    const check = () => {
      setOverflowing(el.scrollHeight > el.clientHeight + 1);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, expanded]);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  if (!text.trim()) return null;

  // 无法测量（如无布局环境）时按长度兜底：中文约 80 字已超两行，同样给展开入口
  const canExpand = overflowing || text.length > 80;
  const showFooter = canExpand;

  const onCopy = () => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      data-character-speech-capsule="1"
      data-visible={visible ? "1" : "0"}
      className={
        "pointer-events-none absolute z-[var(--z-content)] w-max -translate-x-1/2 transition-opacity duration-[220ms] ease-out " +
        (visible ? "opacity-100" : "opacity-0")
      }
      style={{ ...style, maxWidth }}
    >
      <div
        className={
          "pointer-events-auto relative w-fit max-w-full rounded-card border border-line/80 bg-surface/92 px-3.5 py-2.5 text-left text-body leading-relaxed text-fg shadow-float backdrop-blur animate-[kfade_0.22s_ease-out] " +
          (visible ? "" : "pointer-events-none")
        }
      >
        {/* 指向角色下巴的小尾巴（纯装饰，不参与布局） */}
        <span
          aria-hidden
          className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-l border-t border-line/80 bg-surface/92"
        />
        <div
          ref={bodyRef}
          className={
            "select-text break-words " +
            (expanded
              ? "max-h-[38vh] overflow-y-auto"
              : "line-clamp-2 overflow-hidden")
          }
        >
          {text}
          {streaming && (
            <span className="ml-0.5 inline-block animate-pulse text-fg-faint">
              ▍
            </span>
          )}
        </div>
        {showFooter && (
          <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-fg-faint">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="rounded-control px-1 py-0.5 text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              {expanded ? "收起" : "展开"}
            </button>
            <button
              type="button"
              onClick={onCopy}
              aria-label="复制回复"
              className="inline-flex items-center gap-1 rounded-control px-1 py-0.5 text-fg-muted transition hover:bg-sunken hover:text-fg"
            >
              {copied ? (
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 6L9 17l-5-5" />
                </svg>
              ) : (
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15V5a2 2 0 012-2h10" />
                </svg>
              )}
              {copied ? "已复制" : "复制"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
