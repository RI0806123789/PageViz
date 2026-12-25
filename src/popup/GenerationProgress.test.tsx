import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GenerationProgress } from "./GenerationProgress";

it("段階だけを通知し、経過秒数は読み上げない", () => {
  const panel = document.createElement("div");
  const now = Date.now();
  panel.innerHTML = renderToStaticMarkup(
    <GenerationProgress
      job={{ status: "loading", stage: "generate", startedAt: now - 5000, stageStartedAt: now }}
      onCancel={() => undefined}
    />,
  );
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("図解の生成（Gemini）…");
  const seconds = panel.querySelector(".ring-seconds")!;
  expect(seconds.closest('[role="status"]')).toBeNull();
  expect(seconds.closest('[aria-hidden="true"]')).not.toBeNull();
});
