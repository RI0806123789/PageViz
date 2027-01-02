// 描画アニメーションの状態機械（合図の前後・観測・片付け・保険のタイマー）。
// jsdom では window が globalThis と同じなので、フェイクタイマーと IntersectionObserver の差し替えが、そのまま効く。
// 本物のブラウザでの見た目・アニメーションは e2e/draw.mjs が確かめる。ここでは、状態の遷移と「必ず完成形が見える」ことを確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAW_TOTAL_MAX_MS, VIEWER_PLAY_WAIT_MS } from "../shared/constants";
import { type Drawing, startDrawing } from "./draw";
import { SETTLE_MARGIN_MS, STEP_DURATIONS_MS } from "./drawPlan";

// 要素の画面上の位置。jsdom は、配置をしない（すべて 0）ので、テストごとに差し替えられるようにする。
const { rects, VIEWPORT_HEIGHT } = vi.hoisted(() => ({
  rects: new Map<Element, { top: number; bottom: number }>(),
  VIEWPORT_HEIGHT: 800,
}));
vi.mock("./natives", async (importOriginal) => {
  const original = await importOriginal<typeof import("./natives")>();
  return {
    ...original,
    // jsdom は、配置をしないので、画面の高さを固定する。
    clientHeightOf: (el: Element) => (el === document.documentElement ? VIEWPORT_HEIGHT : original.clientHeightOf(el)),
    rectOf: (el: Element) => {
      const rect = rects.get(el);
      return rect ? ({ ...rect, height: rect.bottom - rect.top } as DOMRect) : original.rectOf(el);
    },
  };
});

class FakeObserver {
  static instances: FakeObserver[] = [];
  observed = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeObserver.instances.push(this);
  }
  observe(el: Element): void {
    this.observed.add(el);
  }
  unobserve(el: Element): void {
    this.observed.delete(el);
  }
  disconnect(): void {
    this.observed.clear();
  }
  /** 画面に入った、と通知する（引数の順に渡す。観測していない要素は無視される）。 */
  enter(...els: Element[]): void {
    const entries = els.map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

const doc = document;
const armed = (): boolean => doc.documentElement.classList.contains("pv-armed");
const hasDrawStyle = (): boolean => [...doc.querySelectorAll("style")].some((s) => s.textContent?.includes("pv-pop"));
const pvClasses = (el: Element): string[] => [...el.classList].filter((c) => c.startsWith("pv-"));
const finishAnimation = (el: Element): void => void el.dispatchEvent(new Event("animationend", { bubbles: true }));

function setup(bodyHtml: string): Element[] {
  doc.body.innerHTML = bodyHtml;
  return [...doc.body.querySelectorAll("p")];
}

function observer(): FakeObserver {
  const instance = FakeObserver.instances.at(-1);
  if (!instance) throw new Error("IntersectionObserver が作られていない");
  return instance;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  FakeObserver.instances = [];
  rects.clear();
  doc.head.innerHTML = "";
  doc.documentElement.className = "";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startDrawing（一括）", () => {
  it("対象がなければ null を返し、何も変えない", () => {
    setup("<div></div>");
    expect(startDrawing(doc)).toBeNull();
    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("描画前の状態を作る（html.pv-armed・各要素の pv-pop・style）。合図の前は、まだ描き始めない", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc);

    expect(drawing).not.toBeNull();
    expect(armed()).toBe(true);
    expect(hasDrawStyle()).toBe(true);
    expect(pvClasses(a)).toEqual(["pv-pop"]);
    expect(pvClasses(b)).toEqual(["pv-pop"]);
    expect(FakeObserver.instances).toHaveLength(0); // 合図の前は、観測も始めない
    drawing?.settle();
  });

  it("合図（play）の後、画面に入った単位から、pv-on を付けて描き始める。入っていないものは待つ", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc)!;

    drawing.play();
    expect(pvClasses(a)).toEqual(["pv-pop"]);
    observer().enter(a);

    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);
    expect(pvClasses(b)).toEqual(["pv-pop"]); // 画面に入っていない
    expect(observer().observed.has(a)).toBe(false); // 描き始めたものは、観測をやめる
    expect(observer().observed.has(b)).toBe(true);
    drawing.settle();
  });

  it("同時に画面に入った単位は、通知の順ではなく、文書の並び順に、直列に始める（開始の遅れが増えていく）", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc)!;

    drawing.play();
    observer().enter(b, a); // 逆順で通知

    const delay = (el: Element): number => parseFloat((el as HTMLElement).style.getPropertyValue("--pv-d"));
    expect(delay(a)).toBeLessThan(delay(b));
    drawing.settle();
  });

  it("すべての要素のアニメーションが終わると、印・style・pv-armed をすべて外して、完成形に戻す", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    observer().enter(a, b);

    finishAnimation(a);
    expect(pvClasses(a)).toEqual([]); // 終わったものから、作者の指定どおりに戻す
    expect(armed()).toBe(true); // まだ b が残っている

    finishAnimation(b);
    expect(pvClasses(b)).toEqual([]);
    expect((b as HTMLElement).style.getPropertyValue("--pv-d")).toBe("");
    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("非表示の SVG グループや表の行は描画待ちにしない", () => {
    setup('<svg><g style="display:none"><rect/></g></svg><table><tr style="display:none"><td>A</td></tr></table>');
    const drawing = startDrawing(doc);
    try {
      expect(pvClasses(doc.querySelector("rect")!)).toEqual([]);
      expect(pvClasses(doc.querySelector("tr")!)).toEqual([]);
    } finally {
      drawing?.settle();
    }
  });

  it("display:none のメディア要素（img・canvas）があっても観測対象にせず、他の可視要素の完了で pv-armed が外れる（#115）", () => {
    const [p] = setup(
      '<img id="hidden-img" style="display:none" alt="非表示"><canvas id="hidden-canvas" style="display:none"></canvas><p>本文</p>',
    ) as [Element];
    const hiddenImg = doc.getElementById("hidden-img")!;
    const hiddenCanvas = doc.getElementById("hidden-canvas")!;
    const drawing = startDrawing(doc)!;

    expect(pvClasses(hiddenImg)).toEqual([]);
    expect(pvClasses(hiddenCanvas)).toEqual([]);
    expect(pvClasses(p)).toEqual(["pv-pop"]);

    drawing.play();
    expect(observer().observed.has(hiddenImg)).toBe(false);
    expect(observer().observed.has(hiddenCanvas)).toBe(false);
    expect(observer().observed.has(p)).toBe(true);

    observer().enter(p);
    finishAnimation(p);

    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("display: contents は観測せず、可視要素の完了で描画を解除する（#231）", () => {
    const [p] = setup('<div style="display:contents">本文</div><p>段落</p>') as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    expect([...observer().observed]).toEqual([p]);

    observer().enter(p);
    finishAnimation(p);

    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("display:none のメディア要素だけの文書は、対象なしとして null を返す（#115）", () => {
    setup('<img style="display:none" alt="非表示"><canvas style="display:none"></canvas>');

    expect(startDrawing(doc)).toBeNull();
    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("擬似要素のアニメーションや、生成物独自の CSS アニメーション（pv-* 以外）の終了では早期解除しない", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    observer().enter(a);

    a.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "pulse", pseudoElement: "" }));
    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);
    a.dispatchEvent(
      Object.assign(new Event("animationend", { bubbles: true }), { animationName: "pv-pop", pseudoElement: "::before" }),
    );
    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);

    a.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "pv-pop", pseudoElement: "" }));
    expect(pvClasses(a)).toEqual([]);
    expect(armed()).toBe(false);
  });

  it("合図が来なければ、VIEWER_PLAY_WAIT_MS の後に、隠した状態をすべて解く（必ず完成形が見える）", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    startDrawing(doc);

    vi.advanceTimersByTime(VIEWER_PLAY_WAIT_MS - 1);
    expect(armed()).toBe(true);
    vi.advanceTimersByTime(1);

    expect(armed()).toBe(false);
    expect(pvClasses(a)).toEqual([]);
    expect(pvClasses(b)).toEqual([]);
    expect(hasDrawStyle()).toBe(false);
  });

  it("合図の後に、アニメーションの終了が来なくても（タブが裏など）、単位ごとの保険のタイマーで完成形にする", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    observer().enter(a);

    vi.advanceTimersByTime(STEP_DURATIONS_MS.pop + SETTLE_MARGIN_MS - 1);
    expect(armed()).toBe(true);
    vi.advanceTimersByTime(1);

    expect(armed()).toBe(false);
    expect(pvClasses(a)).toEqual([]);
  });

  it("合図から時間がたった後に、スクロールして画面に入った単位も、即表示にせず描く", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    observer().enter(a);
    finishAnimation(a);

    // 以前は、合図から DRAW_TOTAL_MAX_MS を過ぎると、全体の期限で片付けて、後から入った単位は即表示だった
    vi.advanceTimersByTime(DRAW_TOTAL_MAX_MS * 3);
    expect(armed()).toBe(true); // 画面の外の b は、まだ待っている
    expect(pvClasses(b)).toEqual(["pv-pop"]);

    observer().enter(b);
    expect(pvClasses(b)).toEqual(["pv-pop", "pv-on"]);
    finishAnimation(b);
    expect(armed()).toBe(false);
  });

  it("画面に少しだけ入った単位は、十分に見えるまで描き始めず、スクロールで見えたら描く", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();

    // 高さ 400 の図が、画面の下端から 20 px だけ見えている
    rects.set(a, { top: VIEWPORT_HEIGHT - 20, bottom: VIEWPORT_HEIGHT + 380 });
    observer().enter(a);
    expect(pvClasses(a)).toEqual(["pv-pop"]);

    // スクロールして、半分見えた
    rects.set(a, { top: VIEWPORT_HEIGHT - 200, bottom: VIEWPORT_HEIGHT + 200 });
    doc.dispatchEvent(new Event("scroll"));
    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);
    drawing.settle();
  });

  it("画面の大きさが変わったら、待っている単位を確かめ直し、描いた単位と画面外の単位はそのまま（#324）", () => {
    const [a, b] = setup("<p>一つ目</p><p>二つ目</p>") as [Element, Element];
    const drawing = startDrawing(doc)!;
    drawing.recheck(); // 合図の前は、何もしない
    expect(pvClasses(a)).toEqual(["pv-pop"]);
    drawing.play();
    rects.set(a, { top: VIEWPORT_HEIGHT - 25, bottom: VIEWPORT_HEIGHT + 1775 });
    rects.set(b, { top: VIEWPORT_HEIGHT + 2000, bottom: VIEWPORT_HEIGHT + 2400 });
    observer().enter(a);
    expect(pvClasses(a)).toEqual(["pv-pop"]);

    // 高さを広げたのと同じく、画面に入る量が増える。観測は、割合の段階をまたがないので知らせない
    rects.set(a, { top: VIEWPORT_HEIGHT - 375, bottom: VIEWPORT_HEIGHT + 1425 });
    drawing.recheck();
    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);
    expect(pvClasses(b)).toEqual(["pv-pop"]);

    finishAnimation(a);
    drawing.recheck();
    expect(pvClasses(a)).toEqual([]); // 描いた単位は、やり直さない
    drawing.settle();
    drawing.recheck(); // 片付けた後は、何もしない
    expect(armed()).toBe(false);
  });

  it("画面から出た単位は、スクロールしても描き始めない", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    rects.set(a, { top: VIEWPORT_HEIGHT - 20, bottom: VIEWPORT_HEIGHT + 380 });
    observer().enter(a);
    // 観測から「画面の外に出た」と通知された後は、スクロールで確かめ直さない
    (observer() as unknown as { callback: IntersectionObserverCallback }).callback(
      [{ target: a, isIntersecting: false } as IntersectionObserverEntry],
      observer() as unknown as IntersectionObserver,
    );
    rects.set(a, { top: 0, bottom: 400 });
    doc.dispatchEvent(new Event("scroll"));
    expect(pvClasses(a)).toEqual(["pv-pop"]);
    drawing.settle();
  });

  it("IntersectionObserver がない環境では、観測せず、すぐ描き始める", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;

    drawing.play();

    expect(pvClasses(a)).toEqual(["pv-pop", "pv-on"]);
    drawing.settle();
  });

  it("settle は何度呼んでも安全。呼んだ後の play・extend は何もしない", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;

    drawing.settle();
    drawing.settle();
    drawing.play();
    drawing.extend();

    expect(armed()).toBe(false);
    expect(pvClasses(a)).toEqual([]);
    expect(FakeObserver.instances).toHaveLength(0);
  });

  it("準備の途中で例外が起きたら、何も残さず null を返す（完成形が見える）", () => {
    setup("<p>一つ目</p>");
    vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
      throw new Error("失敗");
    });

    expect(startDrawing(doc)).toBeNull();
    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });
});

// 失敗しても、必ず完成形が見える（#22）。生成物が、名前つきの要素で、フォームの classList・style を
// 覆い隠したり、描画の途中で例外が起きたりしても、外へ例外を出さず、隠れた状態を残さない。
describe("startDrawing（失敗しても完成形が見える）", () => {
  // フォームの classList・style・children などを、名前つきの要素のように、覆い隠す
  function clobberedForm(): HTMLFormElement {
    // フォーム自身が、文章のブロック（描画の対象）になるよう、直接の文字だけを持たせる
    doc.body.innerHTML = `<form id="f">フォームの中の文章</form><p>つぎ</p>`;
    const form = doc.getElementById("f") as HTMLFormElement;
    for (const name of ["classList", "style", "children", "localName", "textContent", "nextElementSibling"]) {
      Object.defineProperty(form, name, { value: doc.createElement("input"), configurable: true });
    }
    return form;
  }

  it("フォームの classList・style が覆い隠されていても、印を付けて、外して、元に戻せる", () => {
    const form = clobberedForm();

    const drawing = startDrawing(doc);
    expect(drawing).not.toBeNull();
    expect(armed()).toBe(true);
    expect(Element.prototype.getAttribute.call(form, "class")).toContain("pv-pop"); // 隠す印が付いた

    drawing?.play();
    drawing?.settle();

    expect(armed()).toBe(false);
    expect(Element.prototype.getAttribute.call(form, "class") ?? "").not.toContain("pv-");
  });

  it("extend の途中で例外が起きても、外へ出さず、完成形にする（隠れたまま残さない）", () => {
    doc.body.innerHTML = "<p>一つ目</p>";
    const drawing = startDrawing(doc, { streaming: true })!;
    const first = doc.body.querySelector("p")!;
    expect(pvClasses(first)).toEqual(["pv-pop"]);
    doc.body.insertAdjacentHTML("beforeend", "<p>二つ目</p>");
    vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
      throw new Error("失敗");
    });

    expect(() => drawing.extend()).not.toThrow();

    expect(armed()).toBe(false);
    expect(pvClasses(first)).toEqual([]);
  });

  it("play の途中（観測の開始）で例外が起きても、外へ出さず、完成形にする", () => {
    setup("<p>一つ目</p>");
    const drawing = startDrawing(doc)!;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor() {
          throw new Error("失敗");
        }
      },
    );

    expect(() => drawing.play()).not.toThrow();

    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("画面に入った通知の処理で例外が起きても、外へ出さず、完成形にする", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    drawing.play();
    vi.spyOn(window.performance, "now").mockImplementation(() => {
      throw new Error("失敗");
    });

    expect(() => observer().enter(a)).not.toThrow();

    expect(armed()).toBe(false);
    expect(pvClasses(a)).toEqual([]);
  });

  it("finish の途中で例外が起きても、外へ出さない", () => {
    doc.body.innerHTML = "<p>一つ目</p>";
    const drawing = startDrawing(doc, { streaming: true })!;
    drawing.play();
    const a = doc.body.querySelector("p")!;
    observer().enter(a);
    finishAnimation(a); // 描き終えた（finish で片付ける）
    vi.spyOn(window, "clearTimeout").mockImplementation(() => {
      throw new Error("失敗");
    });

    expect(() => drawing.finish()).not.toThrow();
    expect(armed()).toBe(false); // タイマーの片付けが失敗しても、隠しは外れる
  });

  it("settle は、片付けの 1 段が失敗しても、隠しを先に外し、残りも続ける", () => {
    const [a] = setup("<p>一つ目</p>") as [Element];
    const drawing = startDrawing(doc)!;
    vi.spyOn(window, "clearTimeout").mockImplementation(() => {
      throw new Error("失敗");
    });

    expect(() => drawing.settle()).not.toThrow();

    expect(armed()).toBe(false);
    expect(pvClasses(a)).toEqual([]);
    expect(hasDrawStyle()).toBe(false); // タイマーの後の段（style の除去）まで、進んでいる
  });
});

describe("startDrawing（逐次）", () => {
  function begin(initialHtml: string): { drawing: Drawing; append: (html: string) => void } {
    doc.body.innerHTML = initialHtml;
    const drawing = startDrawing(doc, { streaming: true })!;
    return { drawing, append: (html) => doc.body.insertAdjacentHTML("beforeend", html) };
  }

  it("最初は対象がなくても始める（後から単位が届く）", () => {
    const { drawing } = begin("");
    expect(drawing).not.toBeNull();
    expect(armed()).toBe(true);
    drawing.settle();
  });

  it("extend で、追加された部分だけを対象にする。合図の前に届いた単位は、合図まで観測を始めない", () => {
    const { drawing, append } = begin("<p>一つ目</p>");
    append("<p>二つ目</p>");

    drawing.extend();
    const [a, b] = doc.body.querySelectorAll("p") as unknown as [Element, Element];
    expect(pvClasses(a)).toEqual(["pv-pop"]);
    expect(pvClasses(b)).toEqual(["pv-pop"]);
    expect(FakeObserver.instances).toHaveLength(0);

    drawing.play();
    expect(observer().observed.has(a)).toBe(true);
    expect(observer().observed.has(b)).toBe(true);
    drawing.settle();
  });

  it("合図の後に追記された単位は、すぐ観測する。描き終えた単位も、やり直さない", () => {
    const { drawing, append } = begin("<p>一つ目</p>");
    drawing.play();
    const a = doc.body.querySelector("p")!;
    observer().enter(a);
    finishAnimation(a); // 描画が済んで、印が外れる
    expect(pvClasses(a)).toEqual([]);

    append("<p>二つ目</p>");
    drawing.extend();

    const b = doc.body.querySelectorAll("p")[1]!;
    expect(observer().observed.has(b)).toBe(true);
    expect(pvClasses(a)).toEqual([]); // 描き終えた単位に、また印を付けない
    drawing.settle();
  });

  it("finish までは、描画がすべて済んでも、片付けない（後から単位が届くため）。finish で片付ける", () => {
    const { drawing } = begin("<p>一つ目</p>");
    drawing.play();
    const a = doc.body.querySelector("p")!;
    observer().enter(a);
    finishAnimation(a);

    expect(armed()).toBe(true);
    drawing.finish();
    expect(armed()).toBe(false);
    expect(hasDrawStyle()).toBe(false);
  });

  it("finish のとき、まだ描いているものがあれば、描き終えるのを待って片付ける", () => {
    const { drawing } = begin("<p>一つ目</p>");
    drawing.play();
    const a = doc.body.querySelector("p")!;
    observer().enter(a);

    drawing.finish();
    expect(armed()).toBe(true);
    finishAnimation(a);

    expect(armed()).toBe(false);
  });

  it("追記が終わらないまま、合図も来なければ、VIEWER_PLAY_WAIT_MS の後に完成形にする", () => {
    const { drawing, append } = begin("<p>一つ目</p>");
    append("<p>二つ目</p>");
    drawing.extend();

    vi.advanceTimersByTime(VIEWER_PLAY_WAIT_MS);

    expect(armed()).toBe(false);
    expect([...doc.body.querySelectorAll("p")].flatMap(pvClasses)).toEqual([]);
  });

  it("finish から時間がたった後に、スクロールして画面に入った単位も、打ち切らずに描く", () => {
    const { drawing, append } = begin("<p>一つ目</p>");
    drawing.play();
    // 生成に 20 秒かかった後に第 2・第 3 の単位が届いて finish する
    vi.advanceTimersByTime(DRAW_TOTAL_MAX_MS * 2);
    append("<p>二つ目</p><p>三つ目</p>");
    drawing.extend();
    drawing.finish();

    const [a, b, c] = doc.body.querySelectorAll("p") as unknown as [Element, Element, Element];
    observer().enter(a, b);
    expect(pvClasses(b)).toEqual(["pv-pop", "pv-on"]);
    finishAnimation(a);
    finishAnimation(b);

    // finish から DRAW_TOTAL_MAX_MS を過ぎてスクロールインした c も、描く
    vi.advanceTimersByTime(DRAW_TOTAL_MAX_MS + 100);
    expect(armed()).toBe(true);
    observer().enter(c);
    expect(pvClasses(c)).toEqual(["pv-pop", "pv-on"]);
    finishAnimation(c);
    expect(armed()).toBe(false);
  });
});
