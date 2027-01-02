// 上書き表示の状態機械（overlay.ts）。表示の開始・塗り替え・解除・逐次の窓口・失敗の経路を確かめる。
// viewer との実際の接続（別プロセスの iframe）・Top Layer・画素は、E2E（e2e/extension.mjs・animation.mjs・security.mjs）が確かめる。
// ここでは、接続（viewerChannel）を模擬に、Web Animations を、終わりを手で決められる模擬に差し替える。
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONCEAL_MS, REVEAL_MS, TRUNCATED_NOTICE_TEXT } from "../shared/constants";
import {
  VIEWER_PLAY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  type ViewerMessage,
} from "../shared/messages";
import { endStream, hideOverlay, isOverlayShown, pushStreamChunk, showOverlay, startStreamOverlay } from "./overlay";
import { docRoot } from "./dom";
import { buildOverlayElements } from "./overlayDom";
import { enterTopLayer } from "./topLayer";
import { connectViewer, postToViewer } from "./viewerChannel";

vi.mock("./viewerChannel", () => ({
  createToken: () => "0123456789abcdef0123456789abcdef",
  connectViewer: vi.fn(),
  postToViewer: vi.fn(),
}));

// ページの表示先の要素（docRoot）が見つからない場合を作れるよう、呼び出しを包む。
// （dom.ts は、プロトタイプの getter を読み込み時に保持するので、後からの差し替えでは、再現できない）
vi.mock("./dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dom")>();
  return { ...actual, docRoot: vi.fn(actual.docRoot) };
});

// Top Layer に載せる間に、ページのコードが割り込む状況を作れるよう、呼び出しを包む（#106）。
vi.mock("./topLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./topLayer")>();
  return { ...actual, enterTopLayer: vi.fn(actual.enterTopLayer) };
});

// 組み立てた要素（closed な Shadow DOM の中の要素）を、テストから取り出せるよう、結果を記録する。
vi.mock("./overlayDom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./overlayDom")>();
  return { ...actual, buildOverlayElements: vi.fn(actual.buildOverlayElements) };
});

interface FakeAnimation {
  finished: Promise<void>;
  playState: string;
  cancel: ReturnType<typeof vi.fn>;
  reverse: ReturnType<typeof vi.fn>;
  /** アニメーションを終える（finished を解決する） */
  end: () => void;
}

function makeFakeAnimation(): FakeAnimation {
  let resolve: () => void = () => undefined;
  const finished = new Promise<void>((done) => {
    resolve = done;
  });
  return {
    finished,
    playState: "running",
    cancel: vi.fn(),
    reverse: vi.fn(),
    end: () => resolve(),
  };
}

// マイクロタスク（then の続き・MutationObserver の通知）を流す
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("overlay（上書き表示）", () => {
  const STREAM_ID = "1-stream-a";
  let reduceMotion: boolean;
  let animations: FakeAnimation[];
  let channels: MessageChannel[];
  /** viewer の準備完了（connection.ready）の作り方。テストごとに差し替える。 */
  let makeReady: () => Promise<void>;
  let onClosed: Mock<(streamId?: string) => void>;
  let animateMock: Mock<(frames: unknown, timing: unknown) => FakeAnimation>;

  const sent = (): ViewerMessage[] => vi.mocked(postToViewer).mock.calls.map((call) => call[1]);
  const built = (): ReturnType<typeof buildOverlayElements> => {
    const results = vi.mocked(buildOverlayElements).mock.results;
    const last = results[results.length - 1];
    if (!last || last.type !== "return") throw new Error("オーバーレイの要素が組み立てられていません");
    return last.value;
  };

  beforeEach(() => {
    reduceMotion = true; // 既定は、アニメーションなし（即表示）。アニメーションを確かめるテストが、切り替える。
    animations = [];
    channels = [];
    makeReady = () => Promise.resolve();
    onClosed = vi.fn();
    vi.mocked(postToViewer).mockClear();
    vi.mocked(buildOverlayElements).mockClear();
    vi.mocked(connectViewer).mockReset();
    vi.mocked(connectViewer).mockImplementation(() => {
      const channel = new MessageChannel();
      channels.push(channel);
      const ready = makeReady();
      ready.catch(() => undefined); // 拒否の通知を、呼び出し側で扱う前に、未処理にしない
      return { port: channel.port1, ready };
    });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => `chrome-extension://abc/${path}` } });
    window.matchMedia = ((query: string) =>
      ({ matches: reduceMotion, media: query }) as MediaQueryList) as typeof window.matchMedia;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
    animateMock = vi.fn(() => {
      const animation = makeFakeAnimation();
      animations.push(animation);
      return animation;
    });
    Object.defineProperty(HTMLElement.prototype, "animate", {
      value: animateMock,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    hideOverlay();
    for (const channel of channels) channel.port2.close();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("style");
    document.getElementById("pageviz-root")?.remove();
  });

  describe("一括の表示（アニメーションなし）", () => {
    it("ページにホストを付け、viewer へ HTML を送り、すぐ表示し終える", async () => {
      await showOverlay("<main>結果</main>", onClosed);
      expect(document.getElementById("pageviz-root")).not.toBeNull();
      expect(isOverlayShown()).toBe(true);
      expect(sent()).toEqual([{ type: VIEWER_RENDER, html: "<main>結果</main>", animate: false }]);

      const { frame, controls } = built();
      expect(frame.style.clipPath).toBe("none"); // クリップなしの通常の表示
      expect(controls.hidden).toBe(false);
      expect(sent().some((message) => message.type === VIEWER_PLAY)).toBe(false); // 動かさないので、描画の合図は送らない
    });

    it("殻（shell.html）を、拡張機能の URL で読み込む", async () => {
      await showOverlay("<p>x</p>", onClosed);
      expect(built().frame.getAttribute("src")).toBe("chrome-extension://abc/shell.html#0123456789abcdef0123456789abcdef");
    });

    it("表示している間は、ページのスクロールを固定し、解除すると元に戻す", async () => {
      const root = document.documentElement;
      root.style.setProperty("overflow-y", "scroll");
      await showOverlay("<p>x</p>", onClosed);
      expect(root.style.getPropertyValue("overflow")).toBe("hidden");

      hideOverlay();
      expect(root.style.getPropertyValue("overflow-y")).toBe("scroll");
      expect(root.style.getPropertyValue("overflow-x")).toBe("");
    });

    it("streamId を渡したときだけ、その処理の表示かを、isOverlayShown で確かめられる", async () => {
      expect(isOverlayShown()).toBe(false);
      await showOverlay("<p>x</p>", onClosed, "7-abc");
      expect(isOverlayShown()).toBe(true);
      expect(isOverlayShown("7-abc")).toBe(true);
      expect(isOverlayShown("7-other")).toBe(false);
    });
  });

  describe("フォーカス（#314）", () => {
    const pageLink = (id: string): HTMLAnchorElement => {
      const link = document.createElement("a");
      link.href = "#x";
      link.id = id;
      document.body.appendChild(link);
      return link;
    };
    const focusedInOverlay = (): Element | null => (document.activeElement === built().host ? built().shadow.activeElement : null);

    afterEach(() => {
      document.body.replaceChildren();
    });

    it("表示が終わったら閉じるボタンへ移し、閉じたら元の要素へ戻す", async () => {
      const first = pageLink("first");
      first.focus();
      await showOverlay("<p>x</p>", onClosed);
      expect(focusedInOverlay()).toBe(built().closeButton);

      built().closeButton.click();
      expect(document.activeElement).toBe(first);
    });

    it("塗り替えの途中は移さず、終わってから移す", async () => {
      reduceMotion = false;
      const first = pageLink("first");
      first.focus();
      await showOverlay("<p>x</p>", onClosed);
      expect(document.activeElement).toBe(first);

      animations[0]!.end();
      await flush();
      expect(focusedInOverlay()).toBe(built().closeButton);
    });

    it("表示中に覆われたページの要素へフォーカスが来たら、図解へ移す。図解の先頭より前は、閉じるボタンへ回す", async () => {
      await showOverlay("<p>x</p>", onClosed);
      const { frame, edge, closeButton } = built();

      pageLink("second").focus();
      expect(focusedInOverlay()).toBe(frame);

      expect(edge.hidden).toBe(false);
      edge.focus();
      expect(focusedInOverlay()).toBe(closeButton);
    });

    it("引き戻しの間に利用者が別の要素へ移したら、元の要素へ戻さない", async () => {
      reduceMotion = false;
      const first = pageLink("first");
      const other = pageLink("other");
      first.focus();
      await showOverlay("<p>x</p>", onClosed);
      animations[0]!.end();
      await flush();

      hideOverlay(true);
      other.focus();
      expect(document.activeElement).toBe(other);
      animations.at(-2)!.end();
      await flush();

      expect(isOverlayShown()).toBe(false);
      expect(document.activeElement).toBe(other);
    });

    it("表示が終わる前に取り除いたら、フォーカスに触れない", async () => {
      reduceMotion = false;
      const first = pageLink("first");
      const other = pageLink("other");
      first.focus();
      await showOverlay("<p>x</p>", onClosed);
      other.focus();

      hideOverlay();

      expect(document.activeElement).toBe(other);
    });
  });

  describe("即時の除去（hideOverlay()）", () => {
    it("ホストを取り除き、viewer とのポートを閉じ、状態を空にする", async () => {
      await showOverlay("<p>x</p>", onClosed);
      const { host } = built();
      hideOverlay();
      expect(host.isConnected).toBe(false);
      expect(isOverlayShown()).toBe(false);
    });

    it("何度呼んでも安全。表示がなければ、何もしない", async () => {
      expect(() => hideOverlay()).not.toThrow();
      await showOverlay("<p>x</p>", onClosed);
      hideOverlay();
      expect(() => hideOverlay()).not.toThrow();
      expect(() => hideOverlay(true)).not.toThrow();
    });

    it("別の結果で置き換えるときは、前の表示を、演出なしで取り除く", async () => {
      await showOverlay("<p>1</p>", onClosed, "1-a");
      const first = built().host;
      await showOverlay("<p>2</p>", onClosed, "2-b");
      expect(first.isConnected).toBe(false);
      expect(isOverlayShown("1-a")).toBe(false);
      expect(isOverlayShown("2-b")).toBe(true);
      expect(document.querySelectorAll("#pageviz-root")).toHaveLength(1);
    });
  });

  describe("閉じるボタン", () => {
    it("押すと、解除して、処理の識別子つきで 1 回だけ知らせる（2 度押しても、重ねて知らせない）", async () => {
      await showOverlay("<p>x</p>", onClosed, STREAM_ID);
      const { closeButton, host } = built();
      closeButton.click();
      closeButton.click();
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(onClosed).toHaveBeenCalledWith(STREAM_ID);
      expect(host.isConnected).toBe(false); // アニメーションなしなので、すぐ取り除かれる
    });

    it("結果が届くまで（loading）は、押しても、何も起きない", async () => {
      // 準備完了を待つ間（loading）は、まだボタンが隠れている。
      let resolveReady: () => void = () => undefined;
      makeReady = () =>
        new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
      const pending = showOverlay("<p>x</p>", onClosed, STREAM_ID);
      built().closeButton.click();
      expect(onClosed).not.toHaveBeenCalled();
      resolveReady();
      await pending;
    });

    it("別の表示に置き換わった後の、古いボタンは、何もしない（新しい表示を壊さない）", async () => {
      await showOverlay("<p>1</p>", onClosed, "1-a");
      const oldButton = built().closeButton;
      await showOverlay("<p>2</p>", onClosed, "2-b");
      oldButton.click();
      expect(onClosed).not.toHaveBeenCalled();
      expect(isOverlayShown("2-b")).toBe(true);
    });
  });

  describe("失敗・置き換え", () => {
    it("viewer の準備ができなければ（CSP で拒否・タイムアウト）、ホストを取り除いて、エラーを返す", async () => {
      makeReady = () => Promise.reject(new Error("表示用ページの読み込みがタイムアウトしました。"));
      await expect(showOverlay("<p>x</p>", onClosed)).rejects.toThrow(/タイムアウト/);
      expect(document.getElementById("pageviz-root")).toBeNull();
      expect(isOverlayShown()).toBe(false);
      expect(document.documentElement.style.getPropertyValue("overflow")).toBe("");
    });

    it("準備を待つ間に、別の処理に置き換えられたら、自分の表示だけ取り除き、エラーを返す", async () => {
      let resolveReady: () => void = () => undefined;
      makeReady = () =>
        new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
      const pending = showOverlay("<p>1</p>", onClosed, "1-a");
      const rejection = expect(pending).rejects.toThrow(/置き換えられました/);
      hideOverlay(); // 待っている間に、取り除かれた（再実行・解除）
      resolveReady();
      await rejection;
      expect(document.getElementById("pageviz-root")).toBeNull();
      expect(sent()).toEqual([]); // 何も送らない
    });

    it("ページにホストを付けられる要素がなければ、エラー", async () => {
      vi.mocked(docRoot).mockReturnValueOnce(null);
      await expect(showOverlay("<p>x</p>", onClosed)).rejects.toThrow(/表示先の要素/);
      expect(document.getElementById("pageviz-root")).toBeNull();
      expect(isOverlayShown()).toBe(false);
    });

    it("Top Layer に載せる間に、ページがホストの属性を書き換えても、元の属性に戻す（#106）", async () => {
      vi.mocked(enterTopLayer).mockImplementationOnce(() => {
        const host = document.getElementById("pageviz-root")!;
        host.style.setProperty("opacity", "0", "important");
        host.setAttribute("inert", "");
        return true;
      });
      await showOverlay("<p>x</p>", onClosed);
      const { host } = built();
      expect(host.hasAttribute("inert")).toBe(false);
      expect(host.style.opacity).toBe("1");
    });

    it("popover にするのは、closed の Shadow DOM の中の要素。ページから触れるホストは、popover にしない（#106）", async () => {
      await showOverlay("<p>x</p>", onClosed);
      const { host, layer } = built();
      expect(vi.mocked(enterTopLayer)).toHaveBeenLastCalledWith(layer);
      expect(layer.getRootNode()).not.toBe(document);
      expect(host.hasAttribute("popover")).toBe(false);
    });

    it("準備中にホストが外れたら表示に失敗し、終了通知は送らない", async () => {
      let resolveReady!: () => void;
      makeReady = () => new Promise<void>((resolve) => { resolveReady = resolve; });
      const pending = showOverlay("<p>x</p>", onClosed, STREAM_ID);
      built().host.remove();
      await flush();
      resolveReady();
      await expect(pending).rejects.toThrow(/置き換えられました/);
      expect(onClosed).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    it("ページがホストを取り外したら、表示を終わりにして、1 回だけ知らせる（#46）", async () => {
      await showOverlay("<p>x</p>", onClosed, STREAM_ID);
      built().host.remove();
      await flush();
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(onClosed).toHaveBeenCalledWith(STREAM_ID);
      expect(isOverlayShown()).toBe(false);
    });
  });

  describe("塗り替えのアニメーション", () => {
    beforeEach(() => {
      reduceMotion = false;
    });

    it("結果の iframe と筆を、同じ長さ・同じ緩急で動かし、描画アニメーションを使うと伝える", async () => {
      await showOverlay("<p>x</p>", onClosed);
      expect(sent()).toEqual([{ type: VIEWER_RENDER, html: "<p>x</p>", animate: true }]);
      expect(animations).toHaveLength(2);
      const animate = animateMock;
      const timings = animate.mock.calls.map((call) => call[1]);
      for (const timing of timings) expect(timing).toMatchObject({ duration: REVEAL_MS, fill: "both" });
      expect(new Set(timings.map((timing) => (timing as KeyframeAnimationOptions).easing)).size).toBe(1);
    });

    it("塗り替え中の即時解除後に描画を開始しない", async () => {
      await showOverlay("<p>x</p>", onClosed);
      const { frame } = built();
      hideOverlay(false);
      animations[0]!.end();
      await flush();
      expect(frame.style.clipPath).not.toBe("none");
      expect(sent().some((message) => message.type === VIEWER_PLAY)).toBe(false);
      expect(isOverlayShown()).toBe(false);
    });

    it("ルートの style と append が隠れていても解除できる", async () => {
      const form = document.createElement("form");
      document.body.append(form);
      Object.defineProperties(form, { style: { value: {} }, append: { value: {} } });
      await vi.mocked(docRoot).withImplementation(() => form, async () => {
        await showOverlay("<p>x</p>", onClosed);
        expect(form.contains(built().host)).toBe(true);
        hideOverlay(false);
      });
      form.remove();
      expect(isOverlayShown()).toBe(false);
    });

    it("塗り替えの間は、クリップが残り、終わると、描画の合図（VIEWER_PLAY）を送って、通常の表示にする", async () => {
      await showOverlay("<p>x</p>", onClosed);
      const { frame } = built();
      expect(frame.style.clipPath).not.toBe("none");
      expect(sent().some((message) => message.type === VIEWER_PLAY)).toBe(false);

      animations[0]!.end();
      await flush();
      expect(frame.style.clipPath).toBe("none");
      expect(sent().at(-1)).toEqual({ type: VIEWER_PLAY });
      expect(animations[0]!.cancel).toHaveBeenCalled();
    });

    it("showOverlay は、アニメーションの完了を待たずに終わる（タブが裏でも、処理を止めない）", async () => {
      let done = false;
      void showOverlay("<p>x</p>", onClosed).then(() => {
        done = true;
      });
      await flush();
      expect(done).toBe(true);
      expect(animations[0]!.playState).toBe("running");
    });

    it("表示の途中の解除は、その位置から逆再生する（新しいアニメーションを作らない）。描画の合図は送らない", async () => {
      await showOverlay("<p>x</p>", onClosed, STREAM_ID);
      const animate = animateMock;
      const [wipe, brush] = animations;
      hideOverlay(true);
      expect(wipe!.reverse).toHaveBeenCalledTimes(1);
      expect(brush!.reverse).toHaveBeenCalledTimes(1);
      expect(animate).toHaveBeenCalledTimes(2); // 新しく作っていない

      wipe!.end();
      await flush();
      expect(document.getElementById("pageviz-root")).toBeNull();
      expect(sent().some((message) => message.type === VIEWER_PLAY)).toBe(false);
    });

    it("表示し終えた後の解除は、逆向きのアニメーションを新しく作り、終わったら取り除く", async () => {
      await showOverlay("<p>x</p>", onClosed);
      animations[0]!.end();
      await flush(); // 表示し終えた（shown）
      const animate = animateMock;
      expect(animate).toHaveBeenCalledTimes(2);

      hideOverlay(true);
      expect(animate).toHaveBeenCalledTimes(4);
      expect(animate.mock.calls[2]![1]).toMatchObject({ duration: CONCEAL_MS });
      const host = document.getElementById("pageviz-root");
      expect(host).not.toBeNull(); // まだ取り除かれていない（引き戻している）
      expect(isOverlayShown()).toBe(true);

      animations[2]!.end(); // 引き戻しの先頭（結果の iframe）が終わる
      await flush();
      expect(document.getElementById("pageviz-root")).toBeNull();
      expect(isOverlayShown()).toBe(false);
    });

    it("引き戻しの間は、注意書き・閉じるボタン・打ち切りの通知を隠す（宙に浮いて残らない。#50）", async () => {
      await showOverlay("<p>x</p>", onClosed, STREAM_ID);
      const { controls, notice } = built();
      animations[0]!.end();
      await flush();
      notice.hidden = false;
      hideOverlay(true);
      expect(controls.hidden).toBe(true);
      expect(notice.hidden).toBe(true);
    });

    it("引き戻しの間に、即時の除去を求められたら、演出を打ち切って取り除く。演出なしの解除は、無視する", async () => {
      await showOverlay("<p>x</p>", onClosed);
      animations[0]!.end();
      await flush();
      hideOverlay(true);
      hideOverlay(true); // 引き戻し中の、2 度目のアニメーションつきの解除は、何もしない
      expect(document.getElementById("pageviz-root")).not.toBeNull();
      hideOverlay(); // 即時の除去
      expect(document.getElementById("pageviz-root")).toBeNull();
    });

    it("アニメーションが進まなくても（タブが裏）、保険のタイマーで、いずれ取り除く", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await showOverlay("<p>x</p>", onClosed);
      hideOverlay(true); // 表示の途中の解除
      vi.advanceTimersByTime(REVEAL_MS + 499);
      expect(document.getElementById("pageviz-root")).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(document.getElementById("pageviz-root")).toBeNull();
    });

    it("表示し終えた後の引き戻しの保険は、引き戻しの長さ + 0.5 秒", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await showOverlay("<p>x</p>", onClosed);
      animations[0]!.end();
      await vi.advanceTimersByTimeAsync(0);
      hideOverlay(true);
      vi.advanceTimersByTime(CONCEAL_MS + 499);
      expect(document.getElementById("pageviz-root")).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(document.getElementById("pageviz-root")).toBeNull();
    });

    it("結果が届く前（loading）の解除は、演出なしで、すぐ取り除く", async () => {
      let resolveReady: () => void = () => undefined;
      makeReady = () =>
        new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
      const pending = showOverlay("<p>x</p>", onClosed);
      const rejection = expect(pending).rejects.toThrow();
      hideOverlay(true);
      expect(document.getElementById("pageviz-root")).toBeNull();
      resolveReady();
      await rejection;
    });
  });

  describe("逐次の表示", () => {
    it("最初の単位で開始し、続きの単位を追記し、終わりで閉じさせる（送る順序のとおり）", async () => {
      await startStreamOverlay(STREAM_ID, "<main><section>1</section>", onClosed);
      expect(pushStreamChunk(STREAM_ID, "<section>2</section>")).toBe(true);
      expect(endStream(STREAM_ID, "</main>", false)).toBe(true);
      expect(sent()).toEqual([
        { type: VIEWER_STREAM_START, html: "<main><section>1</section>", animate: false },
        { type: VIEWER_STREAM_CHUNK, html: "<section>2</section>" },
        { type: VIEWER_STREAM_END, html: "</main>" },
      ]);
    });

    it("処理の識別子が違う（古い処理の遅れた送信）なら、追記も終了も、受け付けない", async () => {
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      expect(pushStreamChunk("9-old", "<section>x</section>")).toBe(false);
      expect(endStream("9-old", "", false)).toBe(false);
      expect(sent()).toHaveLength(1);
    });

    it("終わった後・取り除かれた後は、追記も終了も、受け付けない", async () => {
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      expect(endStream(STREAM_ID, "</main>", false)).toBe(true);
      expect(pushStreamChunk(STREAM_ID, "<section>late</section>")).toBe(false);
      expect(endStream(STREAM_ID, "", false)).toBe(false);

      hideOverlay();
      expect(pushStreamChunk(STREAM_ID, "<section>x</section>")).toBe(false);
    });

    it("引き戻している間は、追記を受け付けない", async () => {
      reduceMotion = false;
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      hideOverlay(true);
      expect(pushStreamChunk(STREAM_ID, "<section>x</section>")).toBe(false);
    });

    it("打ち切られたときは、オーバーレイの通知を出す。viewer（生成物）には、伝えない", async () => {
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      const { notice } = built();
      expect(notice.hidden).toBe(true);
      endStream(STREAM_ID, "", true);
      expect(notice.hidden).toBe(false);
      expect(notice.textContent).toContain(TRUNCATED_NOTICE_TEXT);
      expect(sent().at(-1)).toEqual({ type: VIEWER_STREAM_END, html: "" }); // truncated を載せない
    });

    it("打ち切られていなければ、通知は出さない", async () => {
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      endStream(STREAM_ID, "", false);
      expect(built().notice.hidden).toBe(true);
    });

    it("引き戻しの間に打ち切りが届いても、通知を出し直さない", async () => {
      reduceMotion = false;
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      const { notice } = built();
      hideOverlay(true); // 引き戻しが始まる
      expect(isOverlayShown()).toBe(true);
      expect(endStream(STREAM_ID, "", true)).toBe(false);
      expect(notice.hidden).toBe(true);
    });

    it("開始のとき、アニメーションを使うかを伝える", async () => {
      reduceMotion = false;
      await startStreamOverlay(STREAM_ID, "<main>", onClosed);
      expect(sent()[0]).toEqual({ type: VIEWER_STREAM_START, html: "<main>", animate: true });
    });
  });
});
