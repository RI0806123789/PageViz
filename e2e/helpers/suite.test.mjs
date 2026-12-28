// @vitest-environment node
import { expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { launchExtension } from "./suite.mjs";

vi.mock("playwright", () => ({ chromium: { launchPersistentContext: vi.fn() } }));

it("サービスワーカーの待機に失敗したら Chromium を閉じ、元のエラーを返す", async () => {
  const failure = new Error("worker timeout");
  const close = vi.fn().mockResolvedValue(undefined);
  chromium.launchPersistentContext.mockResolvedValueOnce({
    serviceWorkers: () => [],
    waitForEvent: vi.fn().mockRejectedValue(failure),
    close,
  });
  await expect(launchExtension({ extPath: "dist", profileDir: "profile" })).rejects.toBe(failure);
  expect(close).toHaveBeenCalledTimes(1);
});
