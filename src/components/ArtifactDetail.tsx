import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Artifact, ArtifactKind } from "../lib/artifacts";
import {
  artifactKindLabel,
  artifactUrl,
  isHttpUrl,
  previewEmbedUrl,
} from "../lib/artifacts";

/** 产物类型图标（列表/详情共用，尺寸由 className 控制） */
export function ArtifactKindIcon({
  kind,
  className = "h-3.5 w-3.5",
}: {
  kind: ArtifactKind;
  className?: string;
}) {
  const common = {
    className,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (kind) {
    case "article":
      return (
        <svg {...common}>
          <path d="M4 19.5A2.5 2.5 0 016.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
          <path d="M8 7h8M8 11h8M8 15h5" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="M21 21l-4.35-4.35" />
        </svg>
      );
    case "web":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a15 15 0 014 9 15 15 0 01-4 9 15 15 0 01-4-9 15 15 0 014-9z" />
        </svg>
      );
    case "doc":
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
          <path d="M14 2v6h6M8 13h8M8 17h6" />
        </svg>
      );
    case "kb":
      return (
        <svg {...common}>
          <path d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
        </svg>
      );
    case "image":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="M21 15l-5-5L5 21" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M4 4h11l5 5v11H4z" />
          <path d="M15 4v5h5M8 13h8M8 17h5" />
        </svg>
      );
  }
}

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60_000) return "刚刚";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (d.toDateString() === new Date().toDateString()) {
      return `今天 ${d.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
    }
    return d.toLocaleDateString("zh-CN", {
      month: "numeric",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function wordCount(text: string): number {
  return (text || "").replace(/\s+/g, "").length;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const PanelMarkdown = memo(function PanelMarkdown({
  content,
}: {
  content: string;
}) {
  return (
    <div className="markdown-body kimo-panel">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
});

/** 从 Markdown 中提取图片直链（图片产物展示用） */
function extractImages(md: string, max = 12): string[] {
  const out: string[] = [];
  const re = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) && out.length < max) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** 顶部工具按钮：统一 32px 触达区域，hover 显示名称 */
function ToolButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="grid h-8 w-8 cursor-pointer place-content-center rounded-md text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg active:scale-95 disabled:cursor-default disabled:opacity-40"
    >
      <svg
        className="h-4 w-4"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

/**
 * 产物详情：以阅读为核心。
 * - 文章/文档/网页/知识条/笔记：Markdown 正文
 * - 搜索：检索摘要 + 来源列表
 * - 图片：图片网格
 * 顶部只保留返回、复制、保存与 ⋯ 菜单；来源统一放在正文之后。
 */
export const ArtifactDetail = memo(function ArtifactDetail({
  artifact,
  busy,
  onSaveToKb,
  onDelete,
  onRegenerate,
  onAsk,
  onOpenKb,
  onBack,
}: {
  artifact: Artifact;
  busy?: boolean;
  onSaveToKb?: () => void;
  onDelete?: () => void;
  onRegenerate?: () => void;
  /** 把「基于该产物继续对话」的提示词发回聊天（让 Agent 主动接续） */
  onAsk?: (text: string) => void;
  onOpenKb?: () => void;
  /** 返回产物列表（列表/详情切换） */
  onBack?: () => void;
}) {
  const images = useMemo(
    () => (artifact.kind === "image" ? extractImages(artifact.content) : []),
    [artifact.kind, artifact.content],
  );
  const sources = artifact.sources || [];
  const words = wordCount(artifact.content);
  const hasText = !!artifact.content.trim();
  /** 网页产物可打开的地址（原网页 / 阅读模式切换） */
  const pageUrl = artifactUrl(artifact);
  /** 可外链打开的地址：只认绝对 http(s)，挡掉 javascript: / data: 等协议 */
  const openUrl = isHttpUrl(pageUrl) ? pageUrl : "";
  /** 可在 iframe 内嵌预览的地址：必须是跨源公网地址，否则回退「打开原网页」 */
  const embedUrl = previewEmbedUrl(artifact);
  /** 网页产物视图：read=抓取正文，web=嵌入原网页 */
  const [view, setView] = useState<"read" | "web">("read");
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // 切换产物时回到阅读模式，避免把上一页的预览状态带过来
  useEffect(() => {
    setView("read");
    setMenuOpen(false);
    setCopied(false);
  }, [artifact.id]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const copy = () => {
    if (!hasText) return;
    try {
      const task = navigator.clipboard?.writeText(artifact.content);
      if (task) void task.then(() => setCopied(true)).catch(() => {});
    } catch {
      /* 剪贴板不可用时保持静默 */
    }
  };

  const meta = [
    artifactKindLabel(artifact.kind),
    formatTime(artifact.updatedAt),
    words > 0 ? `${words} 字` : "",
    sources.length > 0 ? `${sources.length} 条来源` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  /** ⋯ 菜单：低频/管理操作集中在这里 */
  const menuItems: {
    label: string;
    onSelect: () => void;
    danger?: boolean;
    disabled?: boolean;
  }[] = [];
  if (onOpenKb && artifact.kind === "kb") {
    menuItems.push({ label: "打开知识库", onSelect: onOpenKb });
  }
  if (onAsk && artifact.kind === "article") {
    menuItems.push({
      label: "让 AI 继续优化",
      onSelect: () => onAsk(`继续优化这篇文章：${artifact.title}`),
    });
  }
  if (onRegenerate && artifact.kind === "article") {
    menuItems.push({
      label: busy ? "重新生成中…" : "重新生成",
      onSelect: onRegenerate,
      disabled: busy,
    });
  }
  if (openUrl) {
    menuItems.push({
      label: "打开原网页",
      onSelect: () =>
        window.open(openUrl, "_blank", "noopener,noreferrer"),
    });
  }
  if (onDelete) {
    menuItems.push({ label: "删除产物", onSelect: onDelete, danger: true });
  }

  return (
    <article className="flex min-h-full flex-col">
      {/* 顶部：返回 + 产物 + 常用操作 / 更多菜单 */}
      <header className="sticky top-0 z-[var(--z-content)] flex h-11 shrink-0 items-center gap-1 border-b border-line/50 bg-surface px-2">
        {onBack ? (
          <ToolButton label="返回产物列表" onClick={onBack}>
            <path d="M15 18l-6-6 6-6" />
          </ToolButton>
        ) : (
          <span className="w-2" />
        )}
        <span className="text-xs font-medium text-fg-muted">产物</span>
        <div className="ml-auto flex items-center gap-0.5">
          {hasText && (
            <ToolButton
              label={copied ? "已复制" : "复制正文"}
              onClick={copy}
            >
              {copied ? (
                <path d="M20 6L9 17l-5-5" />
              ) : (
                <path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              )}
            </ToolButton>
          )}
          {onSaveToKb && hasText && (
            <ToolButton label="保存到知识库" onClick={onSaveToKb}>
              <path d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z" />
            </ToolButton>
          )}
          {menuItems.length > 0 && (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                title="更多操作"
                aria-label="更多操作"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className={
                  "grid h-8 w-8 cursor-pointer place-content-center rounded-md transition " +
                  (menuOpen
                    ? "bg-sunken text-fg"
                    : "text-fg-muted hover:bg-[var(--tone-bg-hover)] hover:text-fg")
                }
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                >
                  <path
                    strokeLinecap="round"
                    d="M6 12h.01M12 12h.01M18 12h.01"
                  />
                </svg>
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] w-40 overflow-hidden rounded-card border border-line bg-surface p-1 shadow-[var(--tone-shadow-popover)]"
                >
                  {menuItems.map((item, i) => (
                    <button
                      key={`${item.label}-${i}`}
                      type="button"
                      role="menuitem"
                      disabled={item.disabled}
                      onClick={() => {
                        setMenuOpen(false);
                        item.onSelect();
                      }}
                      className={
                        "flex w-full cursor-pointer items-center rounded-control px-2.5 py-1.5 text-left text-meta transition disabled:cursor-default disabled:opacity-40 " +
                        (item.danger
                          ? "text-danger hover:bg-danger/10"
                          : "text-fg hover:bg-[var(--tone-bg-hover)]")
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      <div
        className={
          view === "web" && artifact.kind === "web" && embedUrl
            ? "flex-1 px-3 pb-5 pt-4"
            : "kimo-artifact mx-auto w-full max-w-[70ch] flex-1 px-4 pb-10 pt-5 sm:px-6"
        }
      >
        {/* 标题与元信息：类型只出现一次，正文保持自然的阅读层级 */}
        <header className="mb-4">
          <h1 className="break-words text-title-sm font-semibold leading-[1.45] tracking-[-0.01em] text-fg">
            {artifact.title || "未命名产物"}
          </h1>
          <p className="mt-1.5 text-xs text-fg-muted">{meta}</p>

          {/* 网页产物：阅读 / 原网页（纯文字切换，不再套卡片；仅有可沙箱内嵌的地址时才提供预览切换） */}
          {artifact.kind === "web" && (embedUrl || openUrl) && (
            <div className="mt-3 flex items-center gap-3 text-xs">
              {embedUrl &&
                (
                  [
                    ["read", "阅读"],
                    ["web", "原网页"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setView(k)}
                    className={
                      "cursor-pointer pb-0.5 transition " +
                      (view === k
                        ? "border-b border-fg font-medium text-fg"
                        : "text-fg-muted hover:text-fg")
                    }
                  >
                    {label}
                  </button>
                ))}
              <span className="min-w-0 flex-1 truncate text-right text-xs text-fg-muted">
                {hostOf(pageUrl)}
              </span>
            </div>
          )}
        </header>

        {view === "web" && artifact.kind === "web" && embedUrl ? (
          <div className="flex flex-col gap-1.5">
            {/*
              安全约束（改动前请先读）：
              1. sandbox 绝不授予 allow-same-origin —— 与 allow-scripts 同时开启时，
                 同源内容可摘掉自身 sandbox 并直读父页 localStorage（模型 Key / Notion Token）。
                 去掉后跨源页面是不透明来源：拿不到 Cookie / localStorage / parent.document。
              2. 不授予 allow-popups / allow-top-navigation，避免预览页劫持宿主窗口。
              3. allow 显式关掉强能力（摄像头 / 麦克风 / 定位 / 支付 / USB 等）。
              4. src 由 previewEmbedUrl 兜底：只放行跨源公网 http(s)，同源与内网一律不内嵌。
            */}
            <iframe
              src={embedUrl}
              title={artifact.title || "网页预览"}
              sandbox="allow-scripts allow-forms"
              allow="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; usb 'none'; display-capture 'none'; serial 'none'; midi 'none'; hid 'none'; bluetooth 'none'"
              referrerPolicy="no-referrer"
              loading="lazy"
              className="h-[62vh] min-h-[360px] w-full rounded-control border border-line bg-surface"
            />
            <p className="px-0.5 text-xs leading-relaxed text-fg-muted">
              预览在独立沙箱中运行：不共享本站登录态与存储，站点若禁止被嵌入会显示空白。
              需要完整功能请从右上角 ⋯ 菜单打开原网页。
            </p>
          </div>
        ) : artifact.kind === "image" && images.length > 0 ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {images.map((src) => (
              <a
                key={src}
                href={src}
                target="_blank"
                rel="noreferrer"
                className="group overflow-hidden rounded-control bg-sunken"
              >
                <img
                  src={src}
                  alt={artifact.title}
                  loading="lazy"
                  className="aspect-[4/3] w-full object-cover transition duration-[var(--dur-base)] group-hover:scale-[1.02]"
                />
              </a>
            ))}
          </div>
        ) : hasText ? (
          <PanelMarkdown content={artifact.content} />
        ) : (
          <p className="py-10 text-center text-xs text-fg-muted">
            这个产物还没有正文
          </p>
        )}

        {/* 参考来源：放在正文之后，轻量列表而非卡片堆叠 */}
        {sources.length > 0 && (
          <section className="mt-8 border-t border-line/50 pt-4">
            <h2 className="text-xs font-medium text-fg-muted">
              参考来源 · {sources.length}
            </h2>
            <ul className="mt-1 divide-y divide-line/40">
              {sources.map((s, i) => (
                <li key={`${s.url}-${i}`}>
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex items-baseline gap-2 py-2"
                  >
                    <span className="min-w-0 flex-1 truncate text-meta text-fg group-hover:underline">
                      {s.title || s.url}
                    </span>
                    <span className="shrink-0 text-xs text-fg-muted">
                      {hostOf(s.url)}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </article>
  );
});
