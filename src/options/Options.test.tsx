import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Notice } from "./modelSelection";
import { Options } from "./Options";

let notice: Notice | null = null;
vi.mock("./useOptionsController", () => ({
  useOptionsController: () => ({ models: null, keyInput: "", selectedModel: "", savedModel: null, notice }),
}));

it("設定画面は空の通知領域を維持し、エラーだけを alert で通知する", () => {
  const panel = document.createElement("div");
  const root = createRoot(panel);
  function render(next: Notice | null) {
    notice = next;
    flushSync(() => root.render(<Options />));
  }

  try {
    render(null);
    const status = panel.querySelector('.live-notice[role="status"]')!;
    const alert = panel.querySelector('.live-notice[role="alert"]')!;
    expect(status.textContent).toBe("");
    expect(alert.textContent).toBe("");

    render({ kind: "error", text: "認証に失敗しました。" });
    expect(alert.textContent).toBe("認証に失敗しました。");
    expect(status.textContent).toBe("");

    render({ kind: "warn", text: "キーを入力してください。" });
    expect(status.textContent).toBe("キーを入力してください。");
    expect(alert.textContent).toBe("");

    render({ kind: "ok", text: "保存しました。" });
    expect(status.textContent).toBe("保存しました。");
    expect(alert.textContent).toBe("");
  } finally {
    root.unmount();
  }
});
