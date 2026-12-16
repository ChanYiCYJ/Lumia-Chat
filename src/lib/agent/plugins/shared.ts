/**
 * 插件共用的小工具（工具结果构造 / 失败 / 产物写入 / 网页标题推导）。
 * 只放与具体功能无关的通用逻辑，避免各插件重复实现。
 */
import { upsertArtifact } from "../../artifacts";
import type { Artifact, ArtifactKind } from "../../artifacts";
import type { ToolContext } from "./types";

export type ToolResult = {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
};

export const ok = (
  text: string,
  details: Record<string, unknown> = {},
): ToolResult => ({
  content: [{ type: "text", text }],
  details,
});

/** 失败一律 throw：pi 会转成 isError 的工具结果给模型重试 */
export const fail: (message: string) => never = (message) => {
  throw new Error(message);
};

/** 写产物并通知 UI（新增/更新同一入口） */
export function saveArtifact(
  ctx: ToolContext,
  input: {
    kind: ArtifactKind;
    title: string;
    content: string;
    topic?: string;
    url?: string;
    sources?: { title: string; url: string }[];
    id?: string;
  },
): Artifact {
  const artifact = upsertArtifact(ctx.pageId, {
    sessionId: ctx.sessionId,
    msgIdx: ctx.msgIdx,
    ...input,
  });
  ctx.onArtifact?.(artifact);
  return artifact;
}

/** 无 policy（关闭编排开关）时的默认工具策略：允许联网、浅联网、允许自建插件 */
const DEFAULT_TOOL_POLICY = {
  webEnabled: true,
  webDepth: "shallow" as const,
  forge: true,
  write: true,
};

/** 是否允许联网：P4 起只读 policy，缺省按允许 */
export function webAllowed(ctx: ToolContext): boolean {
  return (ctx.policy ?? DEFAULT_TOOL_POLICY).webEnabled;
}

/** 联网深度：默认来源数 or 加量（替代插件里 `ctx.mode === "deep"`） */
export function webDepthOf(ctx: ToolContext): "shallow" | "deep" {
  return (ctx.policy ?? DEFAULT_TOOL_POLICY).webDepth;
}

/** 是否允许自建插件（替代插件里 `ctx.mode === "fast"`） */
export function forgeAllowed(ctx: ToolContext): boolean {
  return (ctx.policy ?? DEFAULT_TOOL_POLICY).forge;
}

/** 联网类工具的统一守卫（插件内部调用，保证 execute 单独调用时也安全） */
export function requireWeb(ctx: ToolContext, tool: string): void {
  if (!webAllowed(ctx)) {
    fail(`${tool} 不可用：当前执行策略不允许联网`);
  }
}

/** 破坏性操作（删除/清空）必须带 confirm:true；缺省拒绝，让模型先向用户确认 */
export function requireConfirm(
  confirm: unknown,
  action: string,
): void {
  if (confirm !== true) {
    fail(
      `需要用户确认：请先说明将${action}，取得同意后带 confirm:true 重新调用。`,
    );
  }
}

/** 从抓取到的正文推导网页标题（首行有效文本，失败则用域名） */
export function derivePageTitle(text: string, url: string): string {
  const first = text
    .split("\n")
    .map((s) => s.trim())
    .find(
      (s) =>
        s.length >= 2 &&
        s.length <= 80 &&
        !/^https?:\/\//i.test(s) &&
        !/^[#>*\-\s]+$/.test(s),
    );
  if (first) return first.slice(0, 80);
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

/** 搜索结果 → 给模型看的简短列表 */
export const searchResultsBrief = (
  results: {
    title?: string;
    url?: string;
    snippet?: string;
    description?: string;
  }[],
  max = 8,
): string =>
  results
    .slice(0, max)
    .map(
      (r, i) =>
        `${i + 1}. ${r.title || "(无标题)"} — ${r.url || ""}${
          r.snippet || r.description
            ? `\n   ${String(r.snippet || r.description).slice(0, 220)}`
            : ""
        }`,
    )
    .join("\n");
