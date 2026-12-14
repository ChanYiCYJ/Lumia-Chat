import { describe, it, expect, vi } from "vitest";
import { emitAvatarEvent, subscribeAvatarEvents } from "../avatarEvents";

describe("角色反馈事件总线", () => {
  it("广播给所有订阅者，退订后不再收到", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeAvatarEvents(a);
    const offB = subscribeAvatarEvents(b);

    emitAvatarEvent("review-good");
    expect(a).toHaveBeenCalledWith("review-good");
    expect(b).toHaveBeenCalledWith("review-good");

    offA();
    emitAvatarEvent("review-again");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenLastCalledWith("review-again");
    offB();
  });

  it("单个订阅者抛错不影响其它订阅者", () => {
    const bad = vi.fn(() => {
      throw new Error("boom");
    });
    const good = vi.fn();
    const offBad = subscribeAvatarEvents(bad);
    const offGood = subscribeAvatarEvents(good);
    emitAvatarEvent("review-done");
    expect(good).toHaveBeenCalledWith("review-done");
    offBad();
    offGood();
  });
});
