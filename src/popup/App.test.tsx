import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { JobState } from "../shared/messages";
import { App } from "./App";

let view: { job: JobState; cancelled: boolean; cancelFailed: boolean };
vi.mock("./usePopupJob", () => ({
  usePopupJob: () => ({ tabId: 7, ready: true, showConsent: false, needsApiKey: false, submitting: false, accepting: false, ...view }),
}));

it("中止できたときだけ成功と伝え、できなければ「中止」を残して alert で知らせる（#303）", () => {
  const panel = document.createElement("div");
  const root = createRoot(panel);
  const render = (next: typeof view) => {
    view = next;
    flushSync(() => root.render(<App />));
  };
  const buttons = () => [...panel.querySelectorAll("button")].map((button) => button.textContent);
  const status = () => panel.querySelector('.live-notice[role="status"]')!.textContent;
  const alert = () => panel.querySelector('.live-notice[role="alert"]')!.textContent;

  try {
    const loading: JobState = { status: "loading", stage: "generate", startedAt: 1, stageStartedAt: 2 };
    render({ job: loading, cancelled: false, cancelFailed: false });
    expect(alert()).toBe("");

    render({ job: loading, cancelled: false, cancelFailed: true });
    expect(status()).toBe("");
    expect(alert()).toContain("中止できませんでした");
    expect(buttons()).toContain("中止");
    expect(buttons()).not.toContain("ページを図解する");

    render({ job: { status: "idle" }, cancelled: true, cancelFailed: false });
    expect(status()).toContain("生成を中止しました");
    expect(alert()).toBe("");
    expect(buttons()).toContain("ページを図解する");
  } finally {
    root.unmount();
  }
});
