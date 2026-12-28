// 図表に重ねるカーソル。jsdom には Web Animations API がないので、getAnimations を差し替えて、
// カーソルの更新の流れ（失敗したカーソルだけを外す）を確かめる。位置の正しさは e2e/draw.mjs が確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Step } from "./drawCollect";
import { createDrawCursors } from "./drawCursors";

// カーソルは、位置と画面の大きさを natives.ts の、読み込み時に保持した関数で測る（要素の getBoundingClientRect・
// window.innerWidth を、生成物が差し替えられるため。#117）。jsdom は大きさを測れないので、その関数を差し替える。
const measure = vi.hoisted(() => ({
  rect: new Map<Element, () => DOMRect>(),
  width: 1024,
  height: 768,
}));
vi.mock("./natives", async (importOriginal) => {
  const original = await importOriginal<typeof import("./natives")>();
  return {
    ...original,
    rectOf: (el: Element): DOMRect => (measure.rect.get(el) ?? (() => original.rectOf(el)))(),
    clientWidthOf: (el: Element): number => (el === document.documentElement ? measure.width : original.clientWidthOf(el)),
    clientHeightOf: (el: Element): number => (el === document.documentElement ? measure.height : original.clientHeightOf(el)),
  };
});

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
  measure.rect.clear();
  measure.width = 1024;
  measure.height = 768;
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
  it.each(["finished", "idle"])("表の外枠が %s になると、終了通知を待たずに行へ進む（#230）", (state) => {
    const table = document.createElement("table");
    const row = table.insertRow();
    document.body.append(table);
    measure.rect.set(table, () => new DOMRect(10, 20, 100, 40));
    measure.rect.set(row, () => new DOMRect(10, 20, 100, 20));
    const animation = {
      animationName: "pv-frame",
      playState: "running",
      effect: { getComputedTiming: () => ({ localTime: 100, progress: animation.playState === "running" ? 0.5 : null }) },
    };
    Object.defineProperty(table, "getAnimations", { value: () => [animation] });
    const cursors = createDrawCursors(document, window, () => true);
    cursors.track([{ el: table, kind: "frame" }, { el: row, kind: "sweep" }]);
    runFrame();
    const shape = cursorShapes()[0]!;
    expect(shape.getAttribute("transform")).toBe("translate(110 60) scale(1 1)");

    animation.playState = state;
    runFrame();
    expect(shape.getAttribute("transform")).toBe("translate(60 30) scale(1 1)");
    expect(shape.hasAttribute("display")).toBe(false);
    expect(shape.parentElement!.querySelector(".pv-table-outline")!.hasAttribute("display")).toBe(false);
    cursors.clear();
  });

  it("1 本のカーソルの位置の計算が失敗しても、ほかの図表のカーソルは動き続ける", () => {
    const good = document.createElement("tr");
    const bad = document.createElement("tr");
    document.body.append(good, bad);
    measure.rect.set(bad, () => {
      throw new Error("位置を測れない");
    });
    measure.rect.set(good, () => ({ left: 10, top: 20, width: 100, height: 40 }) as DOMRect);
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

  it("表の外枠は、表の場所の補足の色（--muted）で描く", () => {
    const table = document.createElement("table");
    table.style.setProperty("--muted", "#dfe6ff");
    document.body.append(table);
    measure.rect.set(table, () => ({ left: 10, top: 20, right: 110, bottom: 60, width: 100, height: 40 }) as DOMRect);
    const cursors = createDrawCursors(document, window, () => true);

    cursors.track([{ el: table, kind: "frame" } as Step]);

    const layer = document.documentElement.querySelector(":scope > div[aria-hidden]");
    expect(layer?.shadowRoot?.querySelector(".pv-table-outline")?.getAttribute("stroke")).toBe("#dfe6ff");
    cursors.clear();
  });

  it("画面の端では、カーソルの向きを反転する。画面の大きさは、文書のルートの内側で測る（window.innerWidth を使わない。#117）", () => {
    const cell = document.createElement("tr");
    document.body.append(cell);
    measure.rect.set(cell, () => ({ left: 10, top: 20, width: 100, height: 40 }) as DOMRect);
    // 生成物が window.innerWidth・innerHeight を差し替えても、向きの判定は変わらない
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(10_000);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(10_000);
    measure.width = 70; // 先端 x=60 + 18 > 70
    measure.height = 50; // 先端 y=40 + 21 > 50
    const cursors = createDrawCursors(document, window, () => true);

    cursors.track([{ el: cell, kind: "sweep" } as Step]);
    runFrame();

    expect(cursorShapes()[0]!.getAttribute("transform")).toBe("translate(60 40) scale(-1 -1)");
    cursors.clear();
  });
});
