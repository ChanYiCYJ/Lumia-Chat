import { beforeEach, describe, expect, it, vi } from "vitest";

import { LIVE2D_CUSTOM_KEY, LIVE2D_MODEL_KEY } from "../live2d";
import { loadCharacterRuntimeState } from "../character/runtime/state";
import { switchCharacterForUi } from "../live2dCharacterSwitch";

const coreMock = vi.hoisted(() => ({
  loadModel: vi.fn(),
  modelName: "",
}));

vi.mock("../live2dCore", () => ({
  loadModel: coreMock.loadModel,
  getState: () => ({
    status: "ready",
    emotion: "neutral",
    modelName: coreMock.modelName,
  }),
}));

beforeEach(() => {
  localStorage.clear();
  coreMock.modelName = "";
  coreMock.loadModel.mockReset();
  coreMock.loadModel.mockResolvedValue(undefined);
});

describe("switchCharacterForUi", () => {
  it("成功后提交 runtime state 并更新 Live2D 模型", async () => {
    const result = await switchCharacterForUi({
      sessionId: "session-1",
      characterId: "official-001",
      modelId: "001_casual",
    });

    expect(result.ok).toBe(true);
    expect(coreMock.loadModel).toHaveBeenCalledWith("001_casual");
    expect(localStorage.getItem(LIVE2D_MODEL_KEY)).toBe("001_casual");

    const state = loadCharacterRuntimeState("session-1");
    expect(state?.activeCharacterId).toBe("official-001");
    expect(state?.activeModelId).toBe("001_casual");
    expect(state?.runtimeStatus).toBe("ready");
  });

  it("Live2D 更新失败时回滚 state 与切换前模型", async () => {
    localStorage.setItem(LIVE2D_MODEL_KEY, "021_casual");
    coreMock.modelName = "021_casual";
    coreMock.loadModel.mockImplementation(async (name: string) => {
      if (name === "001_casual") throw new Error("network down");
    });

    const result = await switchCharacterForUi({
      sessionId: "session-1",
      characterId: "official-001",
      modelId: "001_casual",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("MODEL_LOAD_FAILED");
      expect(result.stage).toBe("UPDATE_LIVE2D");
      expect(result.rollback.stateRestored).toBe(true);
      expect(result.rollback.modelRolledBack).toBe(true);
      expect(result.message).toContain("network down");
    }
    expect(localStorage.getItem(LIVE2D_MODEL_KEY)).toBe("021_casual");
    expect(coreMock.loadModel).toHaveBeenCalledWith("021_casual");
    expect(loadCharacterRuntimeState("session-1")).toBeNull();
  });

  it("自定义模型也能通过事务切换", async () => {
    localStorage.setItem(
      LIVE2D_CUSTOM_KEY,
      JSON.stringify([{ model: "026_casual", name: "自定义角色" }]),
    );

    const result = await switchCharacterForUi({
      sessionId: "session-2",
      characterId: "custom-026",
      modelId: "026_casual",
    });

    expect(result.ok).toBe(true);
    expect(coreMock.loadModel).toHaveBeenCalledWith("026_casual");
    expect(loadCharacterRuntimeState("session-2")?.activeCharacterId).toBe(
      "custom-026",
    );
    expect(loadCharacterRuntimeState("session-2")?.activeModelId).toBe(
      "026_casual",
    );
  });

  it("不存在的 characterId 不会触发模型更新", async () => {
    const result = await switchCharacterForUi({
      sessionId: "session-1",
      characterId: "official-999",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("NOT_FOUND");
    expect(coreMock.loadModel).not.toHaveBeenCalled();
  });
});
