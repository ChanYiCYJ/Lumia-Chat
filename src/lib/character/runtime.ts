/**
 * 角色 → Live2D Runtime 的宿主桥。
 * ------------------------------------------------------------------
 * 只在「真实角色切换成功」后被调用：
 * 1. 解析角色默认模型（Character Engine appearance）；
 * 2. 同步全局选择（会话选择已由 switch_character 写入）；
 * 3. 写旧 `kimo_live2d_model` 并加载模型（关闭 Live2D 时只同步状态，不加载）；
 * 4. 广播切换事件，让所有已挂载的 Gallery / Stage 重新读取真实数据。
 *
 * 不在这里改角色名字、不伪造切换结果；模型失败原样返回 live2dCore 的错误。
 */

import { saveLive2dModel } from "../live2d";
import { getState, loadModel } from "../live2dCore";
import {
  characterModelName,
  findCharacterByModel,
  resolveCharacterModel,
} from "./gallery";
import {
  loadCharacterCollection,
  loadCharacterState,
  saveGlobalCharacterSelection,
} from "./store";
import { loadCharacterSessionState } from "./session";
import type { CharacterModelRef, CharacterRecord } from "./types";

export interface CharacterRuntimeSelection {
  readonly character: CharacterRecord;
  readonly model: CharacterModelRef | null;
  readonly modelName: string;
}

export interface CharacterRuntimeOutcome extends CharacterRuntimeSelection {
  /** 模型加载失败时的真实错误；成功或未加载为 undefined。 */
  readonly loadError?: string;
}

export interface CharacterChangedEvent {
  readonly characterId: string;
  readonly modelName: string;
}

const listeners = new Set<(event: CharacterChangedEvent) => void>();

export function onCharacterChanged(
  listener: (event: CharacterChangedEvent) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitCharacterChanged(event: CharacterChangedEvent): void {
  listeners.forEach((listener) => listener(event));
}

/**
 * 当前角色解析（全部以统一角色库校验）：
 * 1. 会话角色若为「无 Live2D 模型」的纯文字角色 → 会话优先；
 * 2. 当前实际加载的模型能反查到角色 → 以模型为准（auto / 模型切换后不会显示旧角色）；
 * 3. 会话角色 → 全局角色 → 空。
 */
export function resolveActiveCharacterId(
  characters: readonly CharacterRecord[],
  sessionId: string,
  currentModel: string,
): string {
  const find = (id: string): CharacterRecord | undefined =>
    id ? characters.find((character) => character.identity.characterId === id) : undefined;
  const session = find(loadCharacterSessionState(sessionId)?.activeCharacterId || "");
  if (session && !characterModelName(session)) return session.identity.characterId;
  const byModel = findCharacterByModel(characters, currentModel);
  if (byModel) return byModel.identity.characterId;
  if (session) return session.identity.characterId;
  const global = find(loadCharacterState()?.activeCharacterId || "");
  return global?.identity.characterId || "";
}

export function resolveCharacterRuntimeSelection(
  characterId: string,
  characters?: readonly CharacterRecord[],
): CharacterRuntimeSelection | null {
  const list = characters ?? loadCharacterCollection()?.characters ?? [];
  const character = list.find((item) => item.identity.characterId === characterId);
  if (!character) return null;
  return {
    character,
    model: resolveCharacterModel(character),
    modelName: characterModelName(character),
  };
}

/**
 * 应用角色到运行时。
 *
 * @param options.loadModel false 时只同步全局选择与模型 key（Live2D 关闭场景）。
 */
export async function applyCharacterRuntime(
  characterId: string,
  options: { readonly loadModel?: boolean; readonly characters?: readonly CharacterRecord[] } = {},
): Promise<CharacterRuntimeOutcome | null> {
  const selection = resolveCharacterRuntimeSelection(characterId, options.characters);
  if (!selection) return null;

  saveGlobalCharacterSelection({
    characterId: selection.character.identity.characterId,
    modelId: selection.model?.modelId ?? "",
  });

  if (selection.modelName) saveLive2dModel(selection.modelName);

  let loadError: string | undefined;
  if (options.loadModel !== false && selection.modelName) {
    try {
      await loadModel(selection.modelName);
    } catch (error) {
      loadError =
        getState().error ||
        (error instanceof Error ? error.message : String(error)) ||
        "模型加载失败";
    }
    // loadModel 在部分失败路径会 resolve，以 live2dCore 的最终状态为准，避免误报成功
    const state = getState();
    if (
      !loadError &&
      state.status === "error" &&
      state.modelName === selection.modelName
    ) {
      loadError = state.error || "模型加载失败";
    }
  }

  emitCharacterChanged({
    characterId: selection.character.identity.characterId,
    modelName: selection.modelName,
  });
  return { ...selection, ...(loadError ? { loadError } : {}) };
}
