/**
 * Character Profile「开始交流」的宿主适配层。
 * ------------------------------------------------------------------
 * 唯一入口是 Phase 4 的 `runCharacterSwitchTransaction`：
 * - resolve / validate / persona / commit 全部由事务完成；
 * - 模型只在事务 COMMIT 成功后的 UPDATE_LIVE2D 阶段真正切换；
 * - 任一步失败，事务恢复会话 runtime state，本层回滚到切换前的 Live2D 模型；
 * - 本文件是「事务 → Live2D 运行时」的端口实现，不是 UI 直接改状态的旁路。
 */

import {
  LIVE2D_MODEL_AUTO,
  loadLive2dModel,
  randomLive2dModel,
  saveLive2dModel,
} from "./live2d";
import { getState, loadModel } from "./live2dCore";
import { characterModelName, resolveCharacterModel } from "./character/modelRef";
import { createDefaultCharacterRuntimePorts } from "./character/runtime/defaultPorts";
import { runCharacterSwitchTransaction } from "./character/runtime/transaction";
import {
  CharacterRuntimePortError,
  type CharacterModelPrepareResult,
  type CharacterSwitchResult,
} from "./character/runtime/types";
import { ensureCharacterGalleryStore } from "./character/store";
import type { CharacterRecord } from "./character/types";

export interface SwitchCharacterForUiInput {
  readonly sessionId: string;
  readonly characterId: string;
  /** 画廊卡片的模型（加载名或 modelId）；缺省使用角色默认模型。 */
  readonly modelId?: string;
  readonly requestId?: string;
}

function prepareModel(
  character: CharacterRecord,
  preferredModelId?: string,
): CharacterModelPrepareResult {
  const model = resolveCharacterModel(character, preferredModelId);
  if (!model) return { status: "missing", reason: "no-model" };
  if (!characterModelName(model)) {
    return { status: "failed", reason: "invalid-model-source" };
  }
  return { status: "ready", modelId: model.modelId };
}

function resolvePreparedModel(
  character: CharacterRecord,
  modelId: string | undefined,
) {
  if (!modelId) return null;
  return resolveCharacterModel(character, modelId);
}

/**
 * 走 Phase 4 事务切换角色，并在成功后更新 Live2D 运行时。
 * 返回事务原始结果，调用方只负责展示错误与决定是否关闭面板。
 */
export async function switchCharacterForUi(
  input: SwitchCharacterForUiInput,
): Promise<CharacterSwitchResult> {
  // 保证官方名册 / 自定义模型已在 CharacterStore 中，事务才能按 characterId 解析。
  ensureCharacterGalleryStore();

  const beforeSavedModel = loadLive2dModel();
  const beforeDisplayedModel = getState().modelName;
  const preferredModelId = input.modelId;

  const basePorts = createDefaultCharacterRuntimePorts({
    // COMMIT 成功后才执行：此时 runtime state 已落库，失败会由事务回滚。
    live2dUpdater: async ({ character, model }) => {
      if (model.status === "missing") return;
      if (model.status !== "ready") {
        throw new CharacterRuntimePortError(
          "MODEL_LOAD_FAILED",
          "角色模型准备失败。",
        );
      }
      const ref = resolvePreparedModel(character, model.modelId);
      const name = ref ? characterModelName(ref) : "";
      if (!name) {
        throw new CharacterRuntimePortError(
          "MODEL_LOAD_FAILED",
          "角色模型地址为空。",
        );
      }
      saveLive2dModel(name);
      try {
        await loadModel(name);
      } catch (error) {
        throw new CharacterRuntimePortError(
          "MODEL_LOAD_FAILED",
          error instanceof Error && error.message
            ? error.message
            : "Live2D 模型加载失败。",
        );
      }
    },
    rollbackModel: async () => {
      // 还原到切换前的保存值 + 当前显示模型；失败会让事务标记 modelRolledBack=false。
      saveLive2dModel(beforeSavedModel);
      const restore =
        beforeDisplayedModel ||
        (beforeSavedModel && beforeSavedModel !== LIVE2D_MODEL_AUTO
          ? beforeSavedModel
          : "");
      if (restore) {
        await loadModel(restore);
      } else if (beforeSavedModel === LIVE2D_MODEL_AUTO) {
        await loadModel(randomLive2dModel());
      }
    },
  });

  const ports = {
    ...basePorts,
    prepareModel: (character: CharacterRecord) =>
      prepareModel(character, preferredModelId),
  };

  return runCharacterSwitchTransaction(
    {
      sessionId: input.sessionId,
      characterId: input.characterId,
      ...(input.requestId ? { requestId: input.requestId } : {}),
    },
    { ports },
  );
}
