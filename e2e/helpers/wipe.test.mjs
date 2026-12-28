import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { holdWipe } from "./wipe.mjs";

it("表示・解除とも応答を待たずに 2 件目の開始時に一度だけ停止する", async () => {
  const cdp = new EventEmitter();
  cdp.send = vi.fn().mockResolvedValue({});
  const start = (id) => cdp.emit("Animation.animationStarted", { animation: { id } });

  for (const ids of [["a", "b"], ["c", "d"]]) {
    cdp.send.mockClear();
    const wipe = holdWipe({}, cdp);
    start(ids[0]);
    expect(cdp.send).not.toHaveBeenCalled();
    start(ids[1]);
    expect(cdp.send).toHaveBeenCalledWith("Animation.setPaused", { animations: ids, paused: true });
    expect(await wipe.pause()).toBe(2);
    expect(cdp.send).toHaveBeenCalledTimes(1);
    expect(cdp.listenerCount("Animation.animationStarted")).toBe(0);
  }
});

it("即時停止の失敗を呼び出し側に伝え、監視を終了する", async () => {
  const cdp = new EventEmitter();
  cdp.send = vi.fn().mockRejectedValue(new Error("pause failed"));
  const wipe = holdWipe({}, cdp);
  for (const id of ["a", "b"]) cdp.emit("Animation.animationStarted", { animation: { id } });
  await expect(wipe.pause()).rejects.toThrow("pause failed");
  expect(cdp.listenerCount("Animation.animationStarted")).toBe(0);
});
