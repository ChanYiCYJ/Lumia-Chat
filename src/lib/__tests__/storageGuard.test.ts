import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  notifyStorageError,
  onStorageError,
  STORAGE_ERROR_EVENT,
} from "../storageGuard";

// 模块级节流时间戳跨用例共享，每次把系统时间往前推，避免用例间互相吞事件
let clock = 1_700_000_000_000;

describe("storageGuard", () => {
  beforeEach(() => {
    clock += 10_000;
    vi.useFakeTimers();
    vi.setSystemTime(clock);
  });

  it("notifies subscribers with the failing key", () => {
    const seen: Array<string | undefined> = [];
    const off = onStorageError((key) => seen.push(key));

    notifyStorageError("kimo_chat_sessions_1");
    off();

    expect(seen).toEqual(["kimo_chat_sessions_1"]);
  });

  it("stops notifying after unsubscribe", () => {
    const seen: string[] = [];
    const off = onStorageError((key) => seen.push(key ?? "?"));
    off();

    notifyStorageError("kimo_todos_v1");

    expect(seen).toEqual([]);
  });

  it("merges bursts within one second and reports again after it", () => {
    const seen: string[] = [];
    const off = onStorageError((key) => seen.push(key ?? "?"));

    notifyStorageError("a");
    notifyStorageError("b");
    vi.advanceTimersByTime(1001);
    notifyStorageError("c");
    off();

    expect(seen).toEqual(["a", "c"]);
  });

  it("exposes the event name used by the banner", () => {
    expect(STORAGE_ERROR_EVENT).toBe("lumia:storage-error");
  });
});
