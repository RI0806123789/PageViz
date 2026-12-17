// Top Layer への載せ直し（topLayer.ts。#38）。jsdom には popover・IntersectionObserver v2 がないので、
// 必要な部分を、模擬に差し替えて確かめる。実際の重なり（画素）は、E2E（e2e/security.mjs の E）が確かめる。
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PROMOTIONS_PER_WINDOW, PROMOTION_WINDOW_MS } from "./promotion";
import { COVERED_RETRY_MS, enterTopLayer, keepOnTopLayer, preparePopover, supportsPopover } from "./topLayer";

type FakePopoverHost = HTMLElement & {
  showPopover: Mock<() => void>;
  hidePopover: Mock<() => void>;
  /** ホストが Top Layer に載っているか（:popover-open の模擬） */
  open: boolean;
};

/** popover に対応したホストの模擬。showPopover・hidePopover が open を切り替える。 */
function makePopoverHost(): FakePopoverHost {
  const host = document.createElement("div") as unknown as FakePopoverHost;
  host.open = false;
  host.showPopover = vi.fn(() => {
    host.open = true;
  });
  host.hidePopover = vi.fn(() => {
    host.open = false;
  });
  Object.defineProperty(host, "popover", { value: "manual", writable: true, configurable: true });
  const matches = host.matches.bind(host);
  host.matches = ((selector: string): boolean =>
    selector === ":popover-open" ? host.open : matches(selector)) as HTMLElement["matches"];
  document.body.append(host);
  return host;
}

describe("supportsPopover・preparePopover・enterTopLayer", () => {
  it("popover に対応していない要素（jsdom の既定）では、何もしない", () => {
    const host = document.createElement("div");
    expect(supportsPopover(host)).toBe(false);
    preparePopover(host);
    expect(host.hasAttribute("popover")).toBe(false);
    expect(enterTopLayer(host)).toBe(false);
  });

  it("対応していれば、popover を manual にして、Top Layer に載せる", () => {
    const host = makePopoverHost();
    Object.defineProperty(host, "popover", { value: "", writable: true, configurable: true });
    expect(supportsPopover(host)).toBe(true);
    preparePopover(host);
    expect(host.popover).toBe("manual");
    expect(enterTopLayer(host)).toBe(true);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
    host.remove();
  });

  it("載せるときに例外になっても（文書から外れている等）、false を返す", () => {
    const host = makePopoverHost();
    host.showPopover.mockImplementation(() => {
      throw new DOMException("not connected", "InvalidStateError");
    });
    expect(enterTopLayer(host)).toBe(false);
    host.remove();
  });
});

describe("keepOnTopLayer", () => {
  let host: FakePopoverHost;
  let sentinel: HTMLElement;
  let controller: AbortController;
  let active: boolean;

  const start = (): ReturnType<typeof keepOnTopLayer> =>
    keepOnTopLayer({ host, sentinel, signal: controller.signal, isActive: () => active });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    host = makePopoverHost();
    host.open = true;
    sentinel = document.createElement("div");
    controller = new AbortController();
    active = true;
  });

  afterEach(() => {
    controller.abort();
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.querySelectorAll("dialog, [popover]").forEach((el) => el.remove());
  });

  /** ページが、自分の popover・dialog を Top Layer に載せた（toggle が届く）。 */
  function pageOpensPopover(): void {
    const popover = document.createElement("div");
    popover.setAttribute("popover", "");
    document.body.append(popover);
    popover.dispatchEvent(new Event("toggle", { bubbles: false }));
  }

  it("ページの popover の toggle で、hide → show の順に載せ直す（同じ処理の中）", () => {
    start();
    pageOpensPopover();
    expect(host.showPopover).not.toHaveBeenCalled(); // タイマーで、処理を分ける
    vi.advanceTimersByTime(0);
    expect(host.hidePopover).toHaveBeenCalledTimes(1);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
    expect(host.hidePopover.mock.invocationCallOrder[0]).toBeLessThan(host.showPopover.mock.invocationCallOrder[0]!);
  });

  it("ページの popover のフォームが matches を覆い隠しても、toggle で載せ直す（#92）", () => {
    start();
    const form = document.createElement("form");
    form.setAttribute("popover", "");
    form.innerHTML = `<input name="matches">`;
    // jsdom は、フォームの名前つきの要素による覆い隠しを再現しないので、Chromium と同じ形に、手で覆い隠す。
    Object.defineProperty(form, "matches", { value: form.querySelector("input"), configurable: true });
    document.body.append(form);
    form.dispatchEvent(new Event("toggle", { bubbles: false }));
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
  });

  it("<dialog> の open 属性・fullscreenchange でも、載せ直す", async () => {
    start();
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.setAttribute("open", "");
    await vi.advanceTimersByTimeAsync(0); // MutationObserver の通知（マイクロタスク）を流す
    expect(host.showPopover).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event("fullscreenchange"));
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(2);
  });

  it("ホスト自身の toggle では、載せ直さない（自分の hide → show で、繰り返さない）", () => {
    start();
    host.dispatchEvent(new Event("toggle", { bubbles: true }));
    vi.advanceTimersByTime(0);
    // ホストが開いたまま（:popover-open）の toggle は、無視する
    expect(host.showPopover).not.toHaveBeenCalled();
  });

  it("ホストが、ページに閉じられた（hidePopover）ときは、載せ直す", () => {
    start();
    host.open = false;
    host.dispatchEvent(new Event("toggle"));
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
  });

  it("hide が失敗しても（すでにページが閉じた）、show へ進む（#46）", () => {
    start();
    host.hidePopover.mockImplementation(() => {
      throw new DOMException("not open", "InvalidStateError");
    });
    pageOpensPopover();
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
  });

  it("ページが popover 属性を外していても、付け直して載せる", () => {
    start();
    Object.defineProperty(host, "popover", { value: "", writable: true, configurable: true });
    pageOpensPopover();
    vi.advanceTimersByTime(0);
    expect(host.popover).toBe("manual");
    expect(host.showPopover).toHaveBeenCalledTimes(1);
  });

  it("載せ直しは、窓の中の上限（時間あたり）まで。超えた分は、捨てずに、窓が空くまで遅らせる", () => {
    start();
    for (let i = 0; i < MAX_PROMOTIONS_PER_WINDOW; i += 1) {
      pageOpensPopover();
      vi.advanceTimersByTime(0);
    }
    expect(host.showPopover).toHaveBeenCalledTimes(MAX_PROMOTIONS_PER_WINDOW);

    pageOpensPopover(); // 6 回目: 上限を超えた
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(MAX_PROMOTIONS_PER_WINDOW);

    vi.advanceTimersByTime(PROMOTION_WINDOW_MS); // 窓が空いたら、載せ直す
    expect(host.showPopover).toHaveBeenCalledTimes(MAX_PROMOTIONS_PER_WINDOW + 1);
  });

  it("promoteNow は、すぐ（タイマーで）載せ直す", () => {
    const handle = start();
    handle.promoteNow();
    vi.advanceTimersByTime(0);
    expect(host.showPopover).toHaveBeenCalledTimes(1);
  });

  it("載せ直してよい状態でなければ（引き戻し中・置き換え済み）、何もしない", () => {
    start();
    active = false;
    pageOpensPopover();
    vi.advanceTimersByTime(PROMOTION_WINDOW_MS);
    expect(host.showPopover).not.toHaveBeenCalled();
  });

  it("予約した後に状態が変わった場合も、載せ直さない", () => {
    start();
    pageOpensPopover();
    active = false;
    vi.advanceTimersByTime(0);
    expect(host.showPopover).not.toHaveBeenCalled();
  });

  it("見張りが終わった（abort）後は、予約も、新しい要因も、無視する", () => {
    start();
    pageOpensPopover();
    controller.abort();
    vi.advanceTimersByTime(PROMOTION_WINDOW_MS);
    pageOpensPopover();
    vi.advanceTimersByTime(PROMOTION_WINDOW_MS);
    expect(host.showPopover).not.toHaveBeenCalled();
  });

  describe("覆われたこと（IntersectionObserver v2）", () => {
    let report: (entries: Array<{ isVisible: boolean }>) => void;
    let observer: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };

    beforeEach(() => {
      class FakeEntry {}
      Object.defineProperty(FakeEntry.prototype, "isVisible", { value: true, configurable: true });
      observer = { observe: vi.fn(), disconnect: vi.fn() };
      vi.stubGlobal("IntersectionObserverEntry", FakeEntry);
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(callback: (entries: Array<{ isVisible: boolean }>) => void) {
            report = callback;
          }
          observe = observer.observe;
          disconnect = observer.disconnect;
        },
      );
    });

    it("見張り（sentinel）を観測する。abort で、観測をやめる", () => {
      start();
      expect(observer.observe).toHaveBeenCalledWith(sentinel);
      controller.abort();
      expect(observer.disconnect).toHaveBeenCalled();
    });

    it("覆われたら載せ直し、覆われたままなら、間を置いて試し直す", () => {
      start();
      report([{ isVisible: false }]);
      vi.advanceTimersByTime(0);
      expect(host.showPopover).toHaveBeenCalledTimes(1);

      // まだ覆われている。試し直しのタイマーの中で予約した載せ直しは、tick の中の 0ms なので、fake timer では 1ms 後になる。
      vi.advanceTimersByTime(COVERED_RETRY_MS + 1);
      expect(host.showPopover).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(COVERED_RETRY_MS);
      expect(host.showPopover).toHaveBeenCalledTimes(3);
    });

    it("覆いが外れたら、試し直しをやめる", () => {
      start();
      report([{ isVisible: false }]);
      vi.advanceTimersByTime(0);
      report([{ isVisible: true }]);
      const count = host.showPopover.mock.calls.length;
      vi.advanceTimersByTime(COVERED_RETRY_MS * 4);
      expect(host.showPopover).toHaveBeenCalledTimes(count);
    });

    it("見えている（覆われていない）通知では、載せ直さない", () => {
      start();
      report([{ isVisible: true }]);
      vi.advanceTimersByTime(COVERED_RETRY_MS * 2);
      expect(host.showPopover).not.toHaveBeenCalled();
    });

    it("複数の通知が溜まったときは、最後の 1 件で判断する", () => {
      start();
      report([{ isVisible: false }, { isVisible: true }]);
      vi.advanceTimersByTime(COVERED_RETRY_MS * 2);
      expect(host.showPopover).not.toHaveBeenCalled();
    });
  });
});
