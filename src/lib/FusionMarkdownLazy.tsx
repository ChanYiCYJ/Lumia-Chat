// FusionMarkdown 的按需入口：空会话不请求 Markdown 解析管线。
// 降级内容用纯文本，加载完成后自动切换为完整 Markdown 渲染。
import { lazy, Suspense } from "react";

let markdownLoaded = false;
let markdownModule: typeof import("./FusionMarkdown") | null = null;
let markdownPromise: Promise<typeof import("./FusionMarkdown")> | null = null;

function loadMarkdown() {
  if (!markdownPromise) {
    markdownPromise = import("./FusionMarkdown").then((mod) => {
      markdownModule = mod;
      markdownLoaded = true;
      return mod;
    });
  }
  return markdownPromise;
}

const LazyFusionMarkdown = lazy(() =>
  loadMarkdown().then((m) => ({ default: m.FusionMarkdown })),
);

/** 预取 Markdown chunk（已有消息/开始流式时调用，避免先渲染纯文本再二次挂载） */
export function preloadFusionMarkdown(): Promise<void> {
  return loadMarkdown().then(() => {});
}

export function isFusionMarkdownLoaded(): boolean {
  return markdownLoaded;
}

export function FusionMarkdownLazy({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  // 模块已就绪时直接渲染，避免每条消息都套一层 lazy + Suspense（长列表下开销明显）
  if (markdownModule) {
    const Markdown = markdownModule.FusionMarkdown;
    return <Markdown content={content} />;
  }
  return (
    <Suspense
      fallback={
        <span data-md-pending="1" className={`whitespace-pre-wrap ${className || ""}`}>
          {content}
        </span>
      }
    >
      <LazyFusionMarkdown content={content} />
    </Suspense>
  );
}
