// viewer の組み立て（index.ts）のうち、画面の大きさが変わったときの結線（#304）。jsdom は、画面の幅の変化も @media も扱わない
// ので、背景の変化はインラインのスタイルで作る。実際の @media・描画は、e2e/helpers/contrastGuard.mjs が、実 Chromium で確かめる。
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { VIEWER_INIT, VIEWER_RENDER } from "../shared/messages";

const TOKEN = "0f8fad5b-d9cb-469f-a165-70867728950e";
const textEl = (): HTMLElement => document.getElementById("p")!;
// Vitest の window は、jsdom の Window そのものではない（保持した addEventListener のブランド検査に通らない）ので、本物を使う。
const view = (globalThis as unknown as { jsdom: { window: Window & typeof globalThis } }).jsdom.window;
const resize = (): boolean => view.dispatchEvent(new Event("resize"));

beforeAll(async () => {
  vi.useFakeTimers();
  // 本物の window のタイマーも、偽の時計で動かす
  Object.assign(view, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  vi.stubGlobal("window", view);
  view.location.hash = TOKEN;
  await import("./index");
  const { port1 } = new MessageChannel();
  view.dispatchEvent(new MessageEvent("message", { data: { type: VIEWER_INIT, token: TOKEN }, source: view.parent, ports: [port1] }));
  const html = '<main><p id="p" style="color: rgb(0, 0, 0); -webkit-text-fill-color: rgb(0, 0, 0); background-color: rgb(255, 255, 255)">文字</p></main>';
  port1.onmessage!(new MessageEvent("message", { data: { type: VIEWER_RENDER, html, animate: false } }));
  await vi.advanceTimersByTimeAsync(1_000); // 読み込み後（load）の調整まで、済ませる
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("画面の大きさが変わった後の、文字の色の確かめ直し", () => {
  it("幅の変化が止まってから、地に溶けた文字を直し、読める背景に戻れば、元の色に戻す", () => {
    expect(textEl().style.getPropertyPriority("color")).toBe("");

    textEl().style.setProperty("background-color", "rgb(0, 0, 0)");
    for (let i = 0; i < 5; i += 1) {
      resize();
      vi.advanceTimersByTime(100);
      expect(textEl().style.getPropertyPriority("color")).toBe(""); // 続いている間は、確かめない
    }
    vi.advanceTimersByTime(100);
    expect(textEl().style.getPropertyPriority("color")).toBe("important");

    textEl().style.setProperty("background-color", "rgb(255, 255, 255)");
    resize();
    vi.advanceTimersByTime(200);
    expect(textEl().style.getPropertyPriority("color")).toBe("");
    expect(textEl().style.getPropertyValue("color")).toBe("rgb(0, 0, 0)");
  });
});
