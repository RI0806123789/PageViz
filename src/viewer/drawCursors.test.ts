// 図表に重ねるカーソル。jsdom には Web Animations API がないので、getAnimations を差し替えて、
// カーソルの更新の流れ（失敗したカーソルだけを外す）を確かめる。位置の正しさは e2e/draw.mjs が確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Step } from "./drawCollect";
import { createDrawCursors } from "./drawCursors";

// 開始の遅れ（delay）を過ぎた、途中（progress 0.5）のアニメーション
const running = { animationName: "pv-sweep", effect: { getComputedTiming: () => ({ localTime: 100, delay: 0, progress: 0.5 }) } };

let frames: FrameRequestCallback[] = [];
const runFrame = (): void => {
  const pending = frames;
  frames = [];
  pending.forEach((callback) => callback(0));
};

beforeEach(() => {
  document.body.innerHTML = "";
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [running] });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).getAnimations;
});

const cursorShapes = (): SVGElement[] => {
  const layer = document.documentElement.querySelector(":scope > div[aria-hidden]");
  return [...(layer?.shadowRoot?.querySelectorAll(".pv-cursor") ?? [])] as SVGElement[];
};

describe("カーソルの更新", () => {
  it("1 本のカーソルの位置の計算が失敗しても、ほかの図表のカーソルは動き続ける", () => {
    const good = document.createElement("tr");
    const bad = document.createElement("tr");
    document.body.append(good, bad);
    vi.spyOn(bad, "getBoundingClientRect").mockImplementation(() => {
      throw new Error("位置を測れない");
    });
    vi.spyOn(good, "getBoundingClientRect").mockReturnValue({ left: 10, top: 20, width: 100, height: 40 } as DOMRect);
    const cursors = createDrawCursors(document, window, () => true);

    cursors.track([{ el: bad, kind: "sweep" } as Step]);
    cursors.track([{ el: good, kind: "sweep" } as Step]);
    runFrame();

    const shapes = cursorShapes();
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.getAttribute("transform")).toBe("translate(60 40) scale(1 1)");
    expect(shapes[0]!.hasAttribute("display")).toBe(false);
    // 次のフレームも、残ったカーソルの更新が続く
    expect(frames).toHaveLength(1);

    cursors.clear();
  });
});
