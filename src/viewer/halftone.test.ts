import { beforeEach, describe, expect, it, vi } from "vitest";
import { DOT_PITCH_PX } from "../shared/constants";
import { dotPitchFor, fitDots, installArrowHeads } from "./halftone";
import * as natives from "./natives";
import { withReplaced } from "./replaceForTest";

// 図の大きさ（rectOf）だけを差し替える。natives.ts は、読み込み時に取り出した関数を使うので、プロトタイプの差し替えは効かない。
vi.mock("./natives", async (original) => ({ ...(await original<typeof natives>()), rectOf: vi.fn() }));

beforeEach(() => {
  document.documentElement.innerHTML = "<head></head><body></body>";
});

describe("dotPitchFor（図の座標での、点の間隔）", () => {
  it("等倍なら、画面上の間隔と同じ", () => {
    expect(dotPitchFor("0 0 480 240", 480, 240)).toBe(DOT_PITCH_PX);
  });

  it("2 倍に拡大された図では半分に、半分に縮んだ図では 2 倍になる（画面上の間隔は変わらない）", () => {
    expect(dotPitchFor("0 0 480 240", 960, 480)).toBe(DOT_PITCH_PX / 2);
    expect(dotPitchFor("0 0 480 240", 240, 120)).toBe(DOT_PITCH_PX * 2);
  });

  it("比率の違う枠では、小さいほうの倍率で求める（図は、比率を保って枠に収まる）", () => {
    expect(dotPitchFor("0 0 480 240", 960, 240)).toBe(DOT_PITCH_PX);
    expect(dotPitchFor("0,0,480,240", 480, 960)).toBe(DOT_PITCH_PX);
  });

  it.each([null, "", "0 0", "0 0 0 0", "a b c d", "0 0 -1 5"])("viewBox が %s なら null（既定の間隔のまま）", (viewBox) => {
    expect(dotPitchFor(viewBox, 480, 240)).toBeNull();
  });

  it("前後の空白・改行・空白つきのコンマの区切りも読む", () => {
    expect(dotPitchFor(" 0 , 0,\n480\t240 ", 480, 240)).toBe(DOT_PITCH_PX);
  });

  it("String.prototype の trim・split、グローバルの Number を差し替えても、変わらない（#265）", () => {
    const pitch = withReplaced(String.prototype, "trim", { value: () => "" }, () =>
      withReplaced(String.prototype, "split", { value: () => [] }, () =>
        withReplaced(globalThis, "Number", { value: () => 1, writable: true }, () => dotPitchFor("0 0 480 240", 960, 480)),
      ),
    );
    expect(pitch).toBe(DOT_PITCH_PX / 2);
  });

  it("表示されていない図（大きさ 0）は null", () => {
    expect(dotPitchFor("0 0 480 240", 0, 0)).toBeNull();
  });
});

describe("fitDots", () => {
  it("部品集の図（svg.viz-fig）にだけ、点の間隔の変数を入れる", () => {
    document.body.innerHTML = `<svg class="viz-fig" viewBox="0 0 480 240"></svg><svg viewBox="0 0 480 240"></svg>`;
    vi.mocked(natives.rectOf).mockReturnValue({ width: 960, height: 480 } as DOMRect);
    fitDots(document);
    const [fig, other] = Array.from(document.querySelectorAll("svg"));
    expect(fig?.style.getPropertyValue("--viz-cell")).toBe(`${DOT_PITCH_PX / 2}px`);
    expect(other?.getAttribute("style")).toBeNull();
  });

  it("すべての図の大きさを読んでから、まとめて書く。幅の違う図には、それぞれの間隔を入れる（#330）", () => {
    const figure = '<svg class="viz-fig" viewBox="0 0 480 240"></svg>';
    // 後ろの 2 つは、大きさ 0 の図と、viewBox のない図（間隔を入れない）
    document.body.innerHTML = `${figure.repeat(4)}<svg class="viz-fig"></svg>`;
    const widths = [480, 960, 240, 0, 480];
    const writtenAtRead: number[] = [];
    vi.mocked(natives.rectOf).mockImplementation(() => {
      const width = widths[writtenAtRead.length]!;
      writtenAtRead.push(document.querySelectorAll("svg[style]").length);
      return { width, height: width / 2 } as DOMRect;
    });
    fitDots(document);
    expect(writtenAtRead).toEqual([0, 0, 0, 0, 0]);
    const cells = Array.from(document.querySelectorAll<SVGElement>("svg"), (el) => el.style.getPropertyValue("--viz-cell"));
    expect(cells).toEqual([`${DOT_PITCH_PX}px`, `${DOT_PITCH_PX / 2}px`, `${DOT_PITCH_PX * 2}px`, "", ""]);
  });
});

describe("installArrowHeads", () => {
  it("矢じりを、<body> の外に 1 組だけ置く（生成物の構造を変えない。何度呼んでも増えない）", () => {
    document.body.innerHTML = "<main><section>x</section></main>";
    const before = document.body.innerHTML;
    installArrowHeads(document);
    installArrowHeads(document);
    expect(document.body.innerHTML).toBe(before);
    const heads = Array.from(document.querySelectorAll("marker"));
    expect(heads.map((el) => el.id)).toEqual(["viz-head", "viz-head-s"]);
    // 線の太さによらない大きさで、線と同じ色になる
    for (const head of heads) {
      expect(head.getAttribute("markerUnits")).toBe("userSpaceOnUse");
      expect(head.querySelector("path")?.getAttribute("fill")).toBe("context-stroke");
      expect(head.closest("[aria-hidden='true']")).not.toBeNull();
    }
  });

  it("生成物が、ほかの要素に id=\"viz-head\" を付けていても、両方の矢じりを 1 組だけ置く（#265）", () => {
    document.body.innerHTML = `<section id="viz-head">x</section>`;
    installArrowHeads(document);
    installArrowHeads(document);
    expect(Array.from(document.querySelectorAll("marker"), (el) => el.id)).toEqual(["viz-head", "viz-head-s"]);
  });

  it("生成物が、自分の <marker id=\"viz-head\"> を持っていれば、足りない矢じりだけを置く（#265）", () => {
    document.body.innerHTML = `<svg><defs><marker id="viz-head"></marker></defs></svg>`;
    installArrowHeads(document);
    const heads = Array.from(document.querySelectorAll("marker"));
    expect(heads.map((el) => el.id)).toEqual(["viz-head", "viz-head-s"]);
    expect(document.body.contains(heads[0]!)).toBe(true);
    expect(document.body.contains(heads[1]!)).toBe(false);
  });

  it("Element.prototype の setAttribute・append を差し替えても、矢じりを置く（#265）", () => {
    withReplaced(Element.prototype, "setAttribute", { value: () => undefined }, () =>
      withReplaced(Element.prototype, "append", { value: () => undefined }, () => installArrowHeads(document)),
    );
    const heads = Array.from(document.querySelectorAll("marker"));
    expect(heads.map((el) => el.getAttribute("markerWidth"))).toEqual(["22", "10"]);
    expect(heads[0]?.closest("div")?.style.getPropertyValue("overflow")).toBe("hidden");
  });
});
