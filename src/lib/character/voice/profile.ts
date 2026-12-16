/**
 * Character Voice Engine · 角色 voice 配置归一化。
 * 无 voiceId / ttsVoice / enabled=false → null（纯文字，不强制音频）。
 */

import type { CharacterRecord, CharacterVoice } from "../types";
import type { CharacterVoiceProfile } from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const VOLUME_BY_LEVEL = { low: 0.5, medium: 0.8, high: 1 } as const;

export function normalizeVoiceProfile(
  input: Partial<CharacterVoiceProfile> | null | undefined,
): CharacterVoiceProfile | null {
  if (!input) return null;
  const voiceId = (input.voiceId || "").trim();
  if (!voiceId) return null;
  const timbreMap: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.timbreMap ?? {})) {
    if (typeof value === "string" && value.trim()) timbreMap[key] = value.trim();
  }
  return {
    voiceId,
    rate: clamp(finite(input.rate) ?? 1, 0.5, 2),
    pitch: clamp(finite(input.pitch) ?? 0, -12, 12),
    volume: clamp(finite(input.volume) ?? 1, 0, 1),
    ...(Object.keys(timbreMap).length > 0 ? { timbreMap } : {}),
  };
}

export function voiceProfileFromCharacterVoice(
  voice: CharacterVoice | null | undefined,
): CharacterVoiceProfile | null {
  if (!voice || voice.enabled === false) return null;
  const voiceId = (voice.voiceId || voice.ttsVoice || "").trim();
  if (!voiceId) return null;
  const volume =
    finite(voice.volumeLevel) ??
    (voice.volume ? VOLUME_BY_LEVEL[voice.volume] : 1);
  return normalizeVoiceProfile({
    voiceId,
    rate: finite(voice.rate) ?? finite(voice.speed) ?? 1,
    pitch: finite(voice.pitch) ?? 0,
    volume,
    ...(voice.timbreMap ? { timbreMap: voice.timbreMap } : {}),
  });
}

export function voiceProfileFromCharacter(
  character: CharacterRecord | null | undefined,
): CharacterVoiceProfile | null {
  return voiceProfileFromCharacterVoice(character?.voice);
}

export function resolveVoiceId(
  profile: CharacterVoiceProfile,
  emotionOrStyle?: string,
): string {
  const key = (emotionOrStyle || "").trim();
  if (key && profile.timbreMap?.[key]) return profile.timbreMap[key];
  return profile.voiceId;
}
