/**
 * Character Expression Engine · 表现层适配器
 * ------------------------------------------------------------------
 * 本文件不 import Live2D 组件 / vendored runtime，只定义可注入端口：
 * - 默认 no-op：无模型时纯空实现；
 * - Live2D adapter：把 expression/motion 映射转给宿主注入的 setExpression / playMotion。
 */

import type {
  CharacterExpressionBinding,
  CharacterExpressionMap,
  CharacterExpressionRuntime,
} from "./types";

export function createNoopExpressionRuntime(): CharacterExpressionRuntime {
  return {
    bindModel: () => {},
    apply: () => {},
    reset: () => {},
  };
}

export interface Live2DExpressionPort {
  bindModel?(input: {
    readonly modelId: string;
    readonly map: CharacterExpressionMap;
  }): Promise<void> | void;
  setExpression?(name: string): Promise<void> | void;
  playMotion?(
    group: string,
    name: string,
    priority?: number,
  ): Promise<void> | void;
  resetExpression?(): Promise<void> | void;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 纯适配器：不持有 Pixi / Live2D 实例，宿主在挂载/换模后把回调注入即可。
 * motion 与 expression 分别执行；一个失败不影响另一个，最终把首个错误抛给引擎记录。
 */
export function createLive2DExpressionRuntimeAdapter(
  port: Live2DExpressionPort,
): CharacterExpressionRuntime {
  let modelId = "";
  let map: CharacterExpressionMap = {};

  return {
    bindModel: async (input) => {
      modelId = input.modelId;
      map = input.map;
      if (port.bindModel) {
        await port.bindModel({ modelId, map });
      }
    },
    apply: async (input) => {
      const binding: CharacterExpressionBinding = input.binding;
      let firstError: unknown = null;
      if (binding.motion && port.playMotion) {
        try {
          await port.playMotion(
            binding.motionGroup || "0",
            binding.motion,
            binding.motionPriority,
          );
        } catch (error) {
          firstError = error;
        }
      }
      if (binding.expression && port.setExpression) {
        try {
          await port.setExpression(binding.expression);
        } catch (error) {
          if (firstError === null) firstError = error;
        }
      }
      if (firstError !== null) {
        throw new Error(toErrorMessage(firstError));
      }
    },
    reset: async () => {
      if (port.resetExpression) await port.resetExpression();
    },
  };
}
