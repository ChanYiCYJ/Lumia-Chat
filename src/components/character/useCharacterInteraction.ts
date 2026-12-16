/**
 * Live2D 对话页交互控制器
 * ------------------------------------------------------------------
 * - 状态：CharacterInteractionMachine（真实 Agent 事件驱动，见 character/interaction）
 * - 表现：Phase 5 Expression Engine（事件 → 每模型 expression 映射 → Live2D runtime）
 *
 * 降级策略：
 * - 每模型只把「真实可用」的情绪写进映射（getModelCapabilities，按现有参数/动作裁剪）；
 * - 映射缺失的情绪由 Phase 5 引擎降级到 neutral，neutral 也缺失则 reset；
 * - 具体动作/参数由 live2dCore.setEmotion 执行：优先播模型自带 motion，缺失时用
 *   参数预设平滑过渡（差值补间），不会再造一套动作表。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createCharacterInteractionMachine,
  type CharacterEvent,
  type CharacterInteractionMachine,
  type CharacterInteractionSnapshot,
  type CharacterInteractionState,
  type CharacterInteractionTransition,
} from "../../lib/character/interaction";
import {
  CHARACTER_EMOTIONS,
  createCharacterExpressionEngine,
  createLive2DExpressionRuntimeAdapter,
  type CharacterEmotion,
  type CharacterExpressionEngine,
  type CharacterExpressionMap,
} from "../../lib/character/expression";
import {
  getModelCapabilities,
  getState,
  setEmotion,
  subscribe,
} from "../../lib/live2dCore";
import type { Emotion } from "../../lib/live2d";

export interface CharacterInteractionController {
  readonly state: CharacterInteractionState;
  readonly snapshot: CharacterInteractionSnapshot;
  /** 当前任务展示文案（搜索词 / 工具名），用于思考胶囊副标题 */
  readonly detail: string | null;
  dispatch: (event: CharacterEvent) => CharacterInteractionTransition;
}

function buildModelExpressionMap(): CharacterExpressionMap {
  const capabilities = getModelCapabilities();
  const usable = new Set<Emotion>(capabilities?.emotions ?? []);
  const map: CharacterExpressionMap = {};
  for (const emotion of CHARACTER_EMOTIONS) {
    // 模型没有该情绪的可用参数或动作时不写映射 → 引擎自动降级 neutral
    if (capabilities && !usable.has(emotion as Emotion)) continue;
    map[emotion as CharacterEmotion] = { expression: emotion };
  }
  return map;
}

export function useCharacterInteraction(
  enabled: boolean,
): CharacterInteractionController {
  const engineRef = useRef<CharacterExpressionEngine | null>(null);
  const machineRef = useRef<CharacterInteractionMachine | null>(null);
  const boundModelRef = useRef("");

  if (!engineRef.current) {
    engineRef.current = createCharacterExpressionEngine({
      runtime: createLive2DExpressionRuntimeAdapter({
        // 复用核心的模型资源映射：动作优先、参数平滑过渡兜底
        setExpression: (name) => setEmotion(name as Emotion),
        resetExpression: () => setEmotion("neutral"),
      }),
      autoIdle: true,
    });
  }
  if (!machineRef.current) {
    machineRef.current = createCharacterInteractionMachine({
      onExpression: (event) => {
        engineRef.current?.handle(event);
      },
      // 开发/验收构建保留真实事件轨迹（用于取证），生产构建会被 tree-shake
      onLog: (entry) => {
        if (import.meta.env.MODE !== "development" || typeof window === "undefined") return;
        const w = window as unknown as { __kimoL2dInteraction?: unknown[] };
        const logs = Array.isArray(w.__kimoL2dInteraction)
          ? w.__kimoL2dInteraction
          : [];
        w.__kimoL2dInteraction = [...logs.slice(-199), { ...entry }];
      },
    });
  }

  const engine = engineRef.current;
  const machine = machineRef.current;
  const [snapshot, setSnapshot] = useState<CharacterInteractionSnapshot>(() =>
    machine.getSnapshot(),
  );

  /** 只在 revision 变化时更新 React，同一事件重复/被忽略不触发渲染 */
  const commit = useCallback((next: CharacterInteractionSnapshot) => {
    setSnapshot((prev) => (prev.revision === next.revision ? prev : next));
  }, []);

  const dispatch = useCallback(
    (event: CharacterEvent): CharacterInteractionTransition => {
      const transition = machine.handle(event);
      if (transition.accepted) commit(transition.snapshot);
      return transition;
    },
    [commit, machine],
  );

  // 模型就绪/切换后重新绑定 Phase 5 映射（每模型一份）
  useEffect(() => {
    if (!enabled) return;
    const sync = () => {
      const core = getState();
      if (core.status !== "ready" || !core.modelName) return;
      if (core.modelName === boundModelRef.current) return;
      boundModelRef.current = core.modelName;
      engine.bindModel(core.modelName, buildModelExpressionMap());
    };
    sync();
    const unsubscribe = subscribe(sync);
    return () => {
      unsubscribe();
      boundModelRef.current = "";
    };
  }, [enabled, engine]);

  // 低频 tick：success 展示结束、任务/思考超时清理；无活动时不挂定时器
  const active = snapshot.state !== "idle" && snapshot.state !== "error";
  useEffect(() => {
    if (!enabled || !active) return;
    const timer = window.setInterval(() => {
      const transition = machine.tick();
      if (transition) commit(transition.snapshot);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active, commit, enabled, machine]);

  const detail = useMemo(() => {
    const last = snapshot.active[snapshot.active.length - 1];
    return last?.label ?? null;
  }, [snapshot.active]);

  return { state: snapshot.state, snapshot, detail, dispatch };
}
