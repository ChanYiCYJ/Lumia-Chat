/**
 * Live2D 悬浮消息容器
 * ------------------------------------------------------------------
 * 一条 AI 消息 + 输入栏共用一个容器：同背景、同圆角、同边框、同阴影，
 * 展开时向上扩展（卡片在上、输入栏在下），输入栏始终可用。
 *
 * 高度策略（内容自适应，不做固定高度）：
 * - 折叠：只显示简短预览（最多 3 行），保证角色可见；
 * - 展开：按实测内容高度展开，超过上限后卡片内部滚动；
 * - 流式中：始终展开并跟随最新内容，生成完成后可收起；
 * - 上限跟随 visualViewport（软键盘/地址栏变化）重算，避免撑爆页面。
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

/** 卡片展开上限：屏幕可视高度的 46%，同时夹在 180–440px，给角色面部留空间 */
function cardCap(): number {
  const viewport =
    typeof window === "undefined"
      ? 0
      : window.visualViewport?.height || window.innerHeight || 0;
  if (!viewport) return 320;
  return Math.max(180, Math.min(440, Math.round(viewport * 0.46)));
}

/** 折叠态高度：预览 3 行（行高约 20px）+ 上下留白 */
const COLLAPSED_H = 84;

export interface Live2DMessageComposerProps {
  /** 折叠态预览（纯文本，已剔除 UI 源码与工具指令） */
  preview: string;
  /** 展开态完整内容（Markdown / 生成式 UI / 学习卡等） */
  content: ReactNode;
  /** 内容标识：换消息时回到展开态并滚到顶部 */
  messageKey: string;
  /** 是否正在流式生成（流式中不允许收起，避免看一半被折叠） */
  streaming?: boolean;
  /** 卡片右上角说明（角色名 / 状态） */
  hint?: string;
}

export const Live2DMessageComposer = memo(
  function Live2DMessageComposer({
    preview,
    content,
    messageKey,
    streaming = false,
    hint,
  }: Live2DMessageComposerProps) {
    const [expanded, setExpanded] = useState(true);
    const [contentH, setContentH] = useState(0);
    const [cap, setCap] = useState(cardCap);
    const innerRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const prevKey = useRef(messageKey);

    // 视口变化（软键盘/地址栏/横竖屏）重算上限：不写死 px，避免遮挡输入栏
    useEffect(() => {
      const update = () => setCap(cardCap());
      update();
      const vv = window.visualViewport;
      vv?.addEventListener("resize", update);
      window.addEventListener("resize", update);
      window.addEventListener("orientationchange", update);
      return () => {
        vv?.removeEventListener("resize", update);
        window.removeEventListener("resize", update);
        window.removeEventListener("orientationchange", update);
      };
    }, []);

    // 新消息：默认展开，并从卡片顶部开始阅读
    useLayoutEffect(() => {
      if (prevKey.current === messageKey) return;
      prevKey.current = messageKey;
      setExpanded(true);
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    }, [messageKey]);

    // 实测内容高度（图片/表格/图表/代码块高度变化都会重新计算，不写死行数）
    useEffect(() => {
      const el = innerRef.current;
      if (!el) return;
      const measure = () => setContentH(el.scrollHeight);
      measure();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [content, expanded]);

    // 流式输出：跟随底部，保证新 token 可见（只在用户未上翻时）
    useEffect(() => {
      if (!streaming) return;
      const el = bodyRef.current;
      if (!el) return;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
      if (nearBottom) el.scrollTop = el.scrollHeight;
    }, [contentH, streaming]);

    const toggle = useCallback(() => setExpanded((v) => !v), []);
    const showFull = expanded || streaming;
    const overscroll = showFull && contentH > cap;
    const bodyMaxHeight = showFull
      ? Math.min(contentH || cap, cap)
      : Math.min(COLLAPSED_H, contentH || COLLAPSED_H);
    const canCollapse = contentH > COLLAPSED_H + 8;

    return (
      <section
        data-live2d-composer=""
        aria-label="最新回复"
        className="w-full border-b border-line/45"
      >
        {(hint || (canCollapse && !streaming)) && (
            <div className="flex items-center gap-2 px-4 pb-0.5 pt-2">
              <span className="min-w-0 flex-1 truncate text-[11px] text-fg-faint">
                {hint || ""}
              </span>
              {canCollapse && !streaming && (
                <button
                  type="button"
                  onClick={toggle}
                  aria-expanded={showFull}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] text-fg-muted transition hover:bg-sunken hover:text-fg"
                >
                  {showFull ? "收起" : "展开"}
                  <svg
                    className={
                      "h-3 w-3 transition-transform duration-[var(--dur-base)] " +
                      (showFull ? "rotate-180" : "")
                    }
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                  </svg>
                </button>
              )}
            </div>
          )}
          <div
            ref={bodyRef}
            className={
              "no-scrollbar overscroll-contain px-4 pb-2.5 pt-0.5 transition-[max-height] duration-[var(--dur-base)] ease-[cubic-bezier(.22,1,.36,1)] " +
              (overscroll
                ? "overflow-y-auto"
                : showFull
                  ? "overflow-visible"
                  : "overflow-hidden")
            }
            style={{ maxHeight: bodyMaxHeight }}
          >
            {showFull ? (
              <div ref={innerRef}>{content}</div>
            ) : (
              <p className="line-clamp-3 whitespace-pre-wrap break-words text-meta leading-[1.65] text-fg-muted">
                {preview || "点右侧展开查看"}
              </p>
            )}
          </div>
        </section>
    );
  },
);
