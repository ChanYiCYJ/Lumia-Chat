/**
 * 主对话的角色身份绑定
 * ------------------------------------------------------------------
 * 问题背景：角色引擎（character/runtime、switch_character 工具）维护的是「会话 → 角色」状态，
 * 而 Chat 的人格来自 Live2D 当前显示的模型。两套来源不一致时，会出现
 * 「AI 说自己是 B、界面还是 A、发给模型的是 A 的设定」以及暴露 previous/角色 ID 的情况。
 *
 * 这里提供单一入口：
 * - `resolveChatCharacter`：按会话读取绑定角色（含真实 characterId/名称/版本/模型）；
 * - `bindChatCharacter`：新会话/未绑定时，把当前界面角色写入会话绑定。
 * 两者都只做数据读写，不加载模型、不涉及 UI。
 */

import { characterNameOf } from "../live2d";
import { loadCharacterCollection } from "./store";
import {
  loadCharacterSessionState,
  saveCharacterSessionState,
  type CharacterSessionState,
} from "./session";
import { characterModelName, resolveCharacterModel } from "./modelRef";
import type { CharacterRecord } from "./types";

export interface ChatCharacterBinding {
  /** 真实角色 id（角色库 identity.characterId）；兜底时为 Live2D 模型名 */
  characterId: string;
  name: string;
  /** 该角色对应的 Live2D 加载名 */
  model: string;
  personaVersion: string;
  /** 角色库记录里是否有可用模型（degraded 角色没有，不能套用界面上其他角色的设定） */
  hasModel: boolean;
  /** 是否来自会话绑定（false = 用当前界面角色兜底，尚未落库） */
  bound: boolean;
}

function findRecord(characterId: string): CharacterRecord | null {
  const characters = loadCharacterCollection()?.characters ?? [];
  return (
    characters.find((item) => item.identity.characterId === characterId) ?? null
  );
}

function findByModel(model: string): CharacterRecord | null {
  if (!model) return null;
  const characters = loadCharacterCollection()?.characters ?? [];
  return (
    characters.find((item) => {
      const ref = resolveCharacterModel(item);
      return !!ref && characterModelName(ref) === model;
    }) ?? null
  );
}

function toBinding(
  record: CharacterRecord,
  state: { personaVersion?: string } | null,
  fallbackModel: string,
): ChatCharacterBinding {
  const ref = resolveCharacterModel(record);
  const model = (ref && characterModelName(ref)) || fallbackModel;
  return {
    characterId: record.identity.characterId,
    name: record.identity.name || characterNameOf(model),
    model,
    personaVersion:
      (state?.personaVersion || "").trim() || record.identity.version || "",
    hasModel: !!ref,
    bound: true,
  };
}

/** 读取会话绑定角色；会话没有绑定或角色库缺记录时，用当前界面角色兜底 */
export function resolveChatCharacter(
  sessionId: string,
  fallbackModel: string,
): ChatCharacterBinding | null {
  const model = (fallbackModel || "").trim();
  const state = loadCharacterSessionState(sessionId);
  if (state) {
    const record = findRecord(state.activeCharacterId);
    if (record) return toBinding(record, state, model);
  }
  if (!model) return null;
  return {
    characterId: model,
    name: characterNameOf(model),
    model,
    personaVersion: "",
    hasModel: true,
    bound: false,
  };
}

/** 把当前界面角色写入会话绑定（已有绑定则不动，避免覆盖用户在别处的切换） */
export function bindChatCharacter(
  sessionId: string,
  model: string,
): ChatCharacterBinding | null {
  const existing = resolveChatCharacter(sessionId, model);
  if (!sessionId || existing?.bound) return existing;
  return rebindChatCharacter(sessionId, model);
}

/**
 * 把会话绑定强制改为当前界面角色（用户主动切换角色 / 设置变更 / AI 自动选角）。
 * 与 bindChatCharacter 的区别：已有绑定时也会覆盖，并保留 previousCharacterId 供回溯。
 */
export function rebindChatCharacter(
  sessionId: string,
  model: string,
): ChatCharacterBinding | null {
  const existing = resolveChatCharacter(sessionId, model);
  if (!sessionId || !model) return existing;
  if (existing?.bound && existing.model === model) return existing;
  const record = findByModel(model);
  const state: CharacterSessionState = {
    schemaVersion: 1,
    sessionId,
    activeCharacterId: record?.identity.characterId || model,
    previousCharacterId: existing?.bound ? existing.characterId : "",
    personaVersion: record?.identity.version || "",
    updatedAt: new Date().toISOString(),
    updatedBy: "user",
  };
  saveCharacterSessionState(state);
  return resolveChatCharacter(sessionId, model) ?? existing;
}
