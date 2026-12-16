/**
 * 字幕同步：按句切分 / 按播放进度取当前片段。
 */

import type { SubtitleSegment } from "./types";

export function estimateSpeechDuration(
  text: string,
  msPerChar = 180,
  minMs = 500,
): number {
  const length = (text || "").replace(/\s+/g, "").length;
  return Math.max(minMs, length * Math.max(20, msPerChar));
}

/** 按中文/英文句末标点切句；没有标点时整段一句。 */
export function splitTextIntoSegments(
  text: string,
  durationMs: number,
  idPrefix = "seg",
): SubtitleSegment[] {
  const value = (text || "").trim();
  if (!value || durationMs <= 0) return [];
  const sentences =
    value.match(/[^。！？!?；;\n]+[。！？!?；;]?/g)?.map((item) => item.trim()).filter(Boolean) ??
    [];
  const parts = sentences.length > 0 ? sentences : [value];
  const totalChars = parts.reduce((sum, part) => sum + Math.max(1, part.length), 0);
  let cursor = 0;
  return parts.map((part, index) => {
    const weight = Math.max(1, part.length) / totalChars;
    const start = Math.round(cursor);
    cursor += weight * durationMs;
    const end = index === parts.length - 1 ? Math.round(durationMs) : Math.round(cursor);
    return {
      id: `${idPrefix}-${index}`,
      text: part,
      startMs: start,
      endMs: Math.max(start + 1, end),
    };
  });
}

export function subtitleAt(
  segments: readonly SubtitleSegment[],
  positionMs: number,
): SubtitleSegment | null {
  if (segments.length === 0) return null;
  if (positionMs < segments[0].startMs) return null;
  const found = segments.find(
    (segment) => positionMs >= segment.startMs && positionMs < segment.endMs,
  );
  return found ?? null;
}

export function mergeSubtitleSegment(
  segments: readonly SubtitleSegment[],
  incoming: SubtitleSegment,
): SubtitleSegment[] {
  const next = segments.filter((segment) => segment.id !== incoming.id);
  next.push(incoming);
  next.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  return next;
}
