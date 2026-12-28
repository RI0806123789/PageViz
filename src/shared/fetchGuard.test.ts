import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFetchGuard } from "./fetchGuard";

type Kind = "first" | "idle" | "total";

describe("createFetchGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("タイマーが切れると、通信を打ち切り、その種類を timedOut に残す", () => {
    const guard = createFetchGuard<Kind>();
    guard.setTimer("first", 1000);
    expect(guard.signal.aborted).toBe(false);
    expect(guard.timedOut).toBeNull();

    vi.advanceTimersByTime(1000);
    expect(guard.signal.aborted).toBe(true);
    expect(guard.timedOut).toBe("first");
    guard.dispose();
  });

  it("同じ種類のタイマーを張り直すと、数え直す（古い期限では切れない）", () => {
    const guard = createFetchGuard<Kind>();
    guard.setTimer("idle", 1000);
    vi.advanceTimersByTime(900);
    guard.setTimer("idle", 1000);
    vi.advanceTimersByTime(900);
    expect(guard.signal.aborted).toBe(false);

    vi.advanceTimersByTime(100);
    expect(guard.timedOut).toBe("idle");
    guard.dispose();
  });

  it("clearTimer で止めたタイマーは切れない。止めていないものは切れる", () => {
    const guard = createFetchGuard<Kind>();
    guard.setTimer("first", 500);
    guard.setTimer("total", 2000);
    guard.clearTimer("first");
    vi.advanceTimersByTime(1000);
    expect(guard.signal.aborted).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(guard.timedOut).toBe("total");
    guard.dispose();
  });

  it("最初に効いた時間切れの種類を残す", () => {
    const guard = createFetchGuard<Kind>();
    guard.setTimer("idle", 100);
    guard.setTimer("total", 100);
    vi.advanceTimersByTime(100);
    // 同じ時刻に両方が切れても、先に効いた方（idle）が残る
    expect(guard.timedOut).toBe("idle");
    guard.dispose();
  });

  it("外からの中止の信号で打ち切る。このときは時間切れではない", () => {
    const external = new AbortController();
    const guard = createFetchGuard<Kind>(external.signal);
    guard.setTimer("total", 1000);
    external.abort();

    guard.setTimer("idle", 100);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(guard.signal.aborted).toBe(true);
    expect(guard.timedOut).toBeNull();
    guard.dispose();
  });

  it("すでに中止された信号を渡すと、最初から打ち切られている", () => {
    const external = new AbortController();
    external.abort();
    const guard = createFetchGuard<Kind>(external.signal);
    expect(guard.signal.aborted).toBe(true);
    guard.dispose();
  });

  it("dispose で、タイマーを止め、通信を打ち切り、外の信号への購読を外す。何度呼んでも安全", () => {
    const external = new AbortController();
    const removeSpy = vi.spyOn(external.signal, "removeEventListener");
    const guard = createFetchGuard<Kind>(external.signal);
    guard.setTimer("total", 1000);

    guard.dispose();
    guard.dispose();
    guard.setTimer("idle", 100);
    expect(vi.getTimerCount()).toBe(0);
    expect(guard.signal.aborted).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));

    // dispose の後に時間が過ぎても、時間切れとして記録しない
    vi.advanceTimersByTime(5000);
    expect(guard.timedOut).toBeNull();
  });
});
