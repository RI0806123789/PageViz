// タブごとの処理の記録・世代番号・直列キュー（tabStateStore.ts。#120 で jobCoordinator.ts から分けた）。
// 流れ全体の競合は jobCoordinator.test.ts が確かめる。ここは、部品の約束だけ。
import { describe, expect, it, vi } from "vitest";
import type { JobState } from "../shared/messages";
import { createTabLifecycle } from "./tabLifecycle";
import { type RunningJob, createTabStateStore } from "./tabStateStore";

const TAB = 1;
const job = (revision: number): RunningJob => ({
  cancelled: false,
  controller: new AbortController(),
  revision,
  streamId: `s${revision}`,
  render: "none",
  enteredStage: false,
  injected: false,
});

describe("createTabStateStore", () => {
  it("生成中にタブを閉じると、処理を打ち切り、打ち切りの印も消す", async () => {
    const setJobState = vi.fn(async () => undefined);
    const store = createTabStateStore(setJobState);
    const lifecycle = createTabLifecycle(store, {
      setJobState,
      getJobState: vi.fn(),
      loadPageUrl: vi.fn(),
      removePageUrl: vi.fn(),
      sendToTab: vi.fn(),
    });
    const running = job(store.nextRevision(TAB));
    store.register(TAB, running);

    await lifecycle.handleTabRemoved(TAB);
    expect(running.controller.signal.aborted).toBe(true);
    expect(store.isRemoved(TAB)).toBe(true);
    expect(store.takeAborted(TAB)).toBe(false);
  });

  it("interruptJob は、実行中の処理を打ち切り、世代を進める。resetIfCurrent は、その世代のままのときだけ待機を書く", async () => {
    const setJobState = vi.fn(async (_tabId: number, _state: JobState) => undefined);
    const store = createTabStateStore(setJobState);
    const running = job(store.nextRevision(TAB));
    store.register(TAB, running);
    expect(store.isCurrentJob(TAB, running)).toBe(true);

    const rev = store.interruptJob(TAB);
    expect(running.cancelled).toBe(true);
    expect(running.controller.signal.aborted).toBe(true);
    expect(store.isCurrentJob(TAB, running)).toBe(false);
    expect(store.takeAborted(TAB)).toBe(true);
    expect(store.takeAborted(TAB)).toBe(false); // 印は 1 回で外れる

    store.nextRevision(TAB); // 後から、別の処理が始まった
    await store.resetIfCurrent(TAB, rev);
    expect(setJobState).not.toHaveBeenCalled();
    await store.resetIfCurrent(TAB, store.revision(TAB)!);
    expect(setJobState).toHaveBeenCalledWith(TAB, { status: "idle" });
  });

  it("writeStateIfCurrent は、現行の処理のときだけ書く。閉じたタブには書かない", async () => {
    const setJobState = vi.fn(async (_tabId: number, _state: JobState) => undefined);
    const store = createTabStateStore(setJobState);
    const running = job(store.nextRevision(TAB));
    store.register(TAB, running);
    await store.writeStateIfCurrent(TAB, running, { status: "done" });
    expect(setJobState).toHaveBeenCalledTimes(1);

    store.rememberRemovedTab(TAB);
    expect(store.isRemoved(TAB)).toBe(true);
    expect(store.revision(TAB)).toBeUndefined();
    expect(store.isUnchanged(TAB, store.revision(TAB))).toBe(false);
    await store.writeStateIfCurrent(TAB, running, { status: "done" });
    expect(setJobState).toHaveBeenCalledTimes(1);

    store.reopen(TAB);
    expect(store.isRemoved(TAB)).toBe(false);
  });

  it("unregister は、自分のときだけ消す（中止の後に始まった別の処理を消さない）", () => {
    const store = createTabStateStore(async () => undefined);
    const first = job(1);
    const second = job(2);
    store.register(TAB, first);
    store.register(TAB, second);
    store.unregister(TAB, first);
    expect(store.running(TAB)).toBe(second);
    expect(store.latest(TAB)).toBe(second);
    store.unregister(TAB, second);
    expect(store.running(TAB)).toBeUndefined();
  });

  it("enqueue は、タブごとに直列にする（前の処理が失敗しても、次へ進む）", async () => {
    const store = createTabStateStore(async () => undefined);
    const order: string[] = [];
    const first = store.enqueue(TAB, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("first");
      throw new Error("失敗");
    });
    const second = store.enqueue(TAB, async () => {
      order.push("second");
      return 2;
    });
    await expect(first).rejects.toThrow("失敗");
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(["first", "second"]);
  });
});
