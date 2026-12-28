import { beforeEach, describe, expect, it } from "vitest";
import { type CollectContext, type Step, collect, collectChildren, stepRole } from "./drawCollect";

const SVG_NS = "http://www.w3.org/2000/svg";

// 収集した単位（根と、順に出す要素）を記録する文脈。computed は、本物の getComputedStyle（jsdom）を使う。
function createContext(computed?: (el: Element) => CSSStyleDeclaration) {
  const units: { root: Element; steps: Step[] }[] = [];
  const calls: Element[] = [];
  const context: CollectContext = {
    computed: (el) => {
      calls.push(el);
      return computed ? computed(el) : window.getComputedStyle(el);
    },
    known: new Set<Element>(),
    complete: new WeakSet<Element>(),
    addUnit(root, steps) {
      context.known.add(root);
      if (steps.length > 0) units.push({ root, steps });
    },
  };
  return { context, units, calls };
}

const kinds = (unit: { steps: Step[] } | undefined) => unit?.steps.map((step) => step.kind);

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("網点の面（#206）", () => {
  it("棒グラフの棒ではない塗り（円・扇形・面・太い円弧・塗った箱）は、点がふくらんで現れる", () => {
    document.body.innerHTML = `<svg><circle class="viz-bar" r="40"/><path class="viz-bar viz-tone-1" d="M0 0H9V9Z"/>
      <circle class="viz-ring" r="90" pathLength="100" stroke-dasharray="40 60"/><rect class="viz-node viz-fill" width="9" height="9"/>
      <circle class="viz-point" r="5"/><text class="viz-label">x</text></svg>`;
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(kinds(units[0])).toEqual(["swell", "swell", "swell", "swell", "sweep", "sweep"]);
  });
});

describe("文章・入れ物・表・メディア", () => {
  it("display: contents を通してブロック子を判定し、段落内の文字はまとめて描く（#231）", () => {
    document.body.innerHTML =
      '<main><div style="display:contents"><p><span style="display:contents">強調</span>本文</p></div></main>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((unit) => unit.root.localName)).toEqual(["p"]);
  });

  it("文字のある段落は、それ自身が 1 つの単位（現れる）になる。空の箱は対象にしない", () => {
    document.body.innerHTML = "<p>本文</p><div></div><p>  </p>";
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.localName)).toEqual(["p"]);
    expect(kinds(units[0])).toEqual(["pop"]);
  });

  it("子に別の単位を持つ入れ物は、中身を順にたどる。背景のある入れ物（カード）は、先に現れる", () => {
    document.body.innerHTML =
      '<main><section style="background-color: rgb(238, 238, 238)"><h2>見出し</h2><p>本文</p></section></main>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.localName)).toEqual(["section", "h2", "p"]);
  });

  it("数値タイル（viz-tile）は、枠や背景がなくても先に現れる（ラベルだけが描画前から見えない。#202）", () => {
    document.body.innerHTML = '<div class="viz-tile"><b style="display:block">8.2</b>平均待ち時間</div>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.localName)).toEqual(["div", "b"]);
  });

  it("MathML の table は通常の入れ物として子をたどる（#246）", () => {
    const table = document.createElementNS("http://www.w3.org/1998/Math/MathML", "table");
    const paragraph = document.createElement("p");
    paragraph.textContent = "本文";
    table.append(paragraph);
    document.body.append(table);
    const { context, units } = createContext();

    collect(table, context);

    expect(units.map((unit) => unit.root)).toEqual([paragraph]);
  });

  it("表は、外枠・caption・行の順に描く", () => {
    document.body.innerHTML = "<table><caption>題</caption><tr><td>a</td></tr><tr><td>b</td></tr></table>";
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units).toHaveLength(1);
    expect(units[0]!.steps.map((s) => s.el.localName)).toEqual(["table", "caption", "tr", "tr"]);
    expect(kinds(units[0])).toEqual(["frame", "sweep", "sweep", "sweep"]);

    document.body.innerHTML =
      '<table style="background-color: rgb(245, 245, 245)"><tr><td>a</td></tr><tr><td>b</td></tr></table>';
    const boxed = createContext();
    collectChildren(document.body, boxed.context);
    expect(boxed.units[0]!.steps.map((s) => s.el.localName)).toEqual(["table", "tr", "tr"]);
  });

  it(".viz-steps > li のように中に display:block の <b> があっても、分割せず <li> 単位で出す（番号丸や本文が先に露出しない）", () => {
    document.body.innerHTML =
      '<ol class="viz-steps"><li><b style="display:block">手順1</b>説明文1</li><li><b style="display:block">手順2</b>説明文2</li></ol>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.localName)).toEqual(["li", "li"]);
    expect(units.every((u) => u.steps.length === 1 && u.steps[0]!.el === u.root)).toBe(true);
  });

  it("画像などのメディアは、それ自身が 1 つの単位になる", () => {
    document.body.innerHTML = '<img alt="図" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.localName)).toEqual(["img"]);
  });

  it("script・style・display:none は対象にしない", () => {
    document.body.innerHTML = '<script>1</script><style>p{}</style><p style="display:none">隠れた本文</p>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units).toEqual([]);
  });

  it("display:none のメディア要素（img・canvas・video・picture・iframe）は対象にしない（#115）", () => {
    document.body.innerHTML =
      '<img id="hidden-img" style="display:none" alt="非表示画像">'
      + '<canvas id="hidden-canvas" style="display:none"></canvas>'
      + '<video id="hidden-video" style="display:none"></video>'
      + '<picture id="hidden-picture" style="display:none"></picture>'
      + '<iframe id="hidden-iframe" style="display:none"></iframe>'
      + '<img id="visible-img" alt="表示画像">'
      + '<canvas id="visible-canvas"></canvas>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.id)).toEqual(["visible-img", "visible-canvas"]);
    expect(context.known.has(document.getElementById("hidden-img")!)).toBe(false);
    expect(context.known.has(document.getElementById("hidden-canvas")!)).toBe(false);
  });

  it("文章のブロックの中に display:none のメディアや図があっても、そのブロックを文章の単位として収集する（#115）", () => {
    document.body.innerHTML =
      '<p id="with-hidden-img">本文A<img style="display:none" alt="非表示"></p>'
      + '<div id="with-hidden-svg">本文B<svg style="display:none"><text>x</text></svg></div>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.id)).toEqual(["with-hidden-img", "with-hidden-svg"]);
    expect(units.every((u) => u.steps.length === 1 && u.steps[0]!.el === u.root)).toBe(true);
  });
});

describe("SVG の図", () => {
  // jsdom には getBBox・getTotalLength がないので、要素ごとに足す。
  function rect(x: number, y: number, width: number, height: number): SVGRectElement {
    const el = document.createElementNS(SVG_NS, "rect");
    Object.defineProperty(el, "getBBox", { value: () => ({ x, y, width, height }) });
    return el;
  }
  const style = (values: Record<string, string>): CSSStyleDeclaration => values as unknown as CSSStyleDeclaration;
  // 図自身（<svg>）の計算済みスタイル: 表示され、背景も枠線もない
  const PLAIN_SVG = {
    display: "inline",
    backgroundImage: "none",
    backgroundColor: "rgba(0, 0, 0, 0)",
    getPropertyValue: (name: string) => (name.endsWith("-style") ? "none" : "0px"),
  } as unknown as CSSStyleDeclaration;

  it("幅と下端がそろい、高さが違う 3 本以上の rect は、下から伸びる棒になる。text は現れる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.append(rect(0, 80, 20, 20), rect(30, 60, 20, 40), rect(60, 20, 20, 80));
    const label = document.createElementNS(SVG_NS, "text");
    label.textContent = "A";
    svg.append(label);
    document.body.append(svg);
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(kinds(units[0])).toEqual(["grow-y", "grow-y", "grow-y", "sweep"]);
  });

  it("表示されない図（display:none）は、対象にしない。背景・枠線のある図は、図自身が先頭に入る（#50）", () => {
    document.body.innerHTML = '<svg id="hidden" style="display:none"><text>x</text></svg>'
      + '<svg id="boxed" style="background-color: rgb(238, 238, 238)"><text>y</text></svg>'
      + '<svg id="plain"><text>z</text></svg>';
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units.map((u) => u.root.id)).toEqual(["boxed", "plain"]);
    expect(units[0]!.steps.map((s) => s.el.localName)).toEqual(["svg", "text"]);
    expect(units[1]!.steps.map((s) => s.el.localName)).toEqual(["text"]);
  });

  it("同じ大きさの rect が並ぶだけ（フローチャートの箱）は、棒にしない", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.append(rect(0, 0, 50, 30), rect(70, 0, 50, 30), rect(140, 0, 50, 30));
    document.body.append(svg);
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(kinds(units[0])).toEqual(["sweep", "sweep", "sweep"]);
  });

  it("塗りなしで線だけの path は実際の長さを持つ。塗りのあるものは左から現れる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const line = document.createElementNS(SVG_NS, "path");
    Object.defineProperty(line, "getTotalLength", { value: () => 120.2 });
    const filled = document.createElementNS(SVG_NS, "path");
    Object.defineProperty(filled, "getTotalLength", { value: () => 50 });
    svg.append(line, filled);
    document.body.append(svg);
    const { context, units } = createContext((el) =>
      el.localName === "svg"
        ? PLAIN_SVG
        : el === line
        ? style({ stroke: "rgb(0, 0, 0)", strokeWidth: "2px", fill: "none" })
        : style({ stroke: "rgb(0, 0, 0)", strokeWidth: "2px", fill: "rgb(10, 10, 10)" }),
    );

    collectChildren(document.body, context);

    expect(units[0]!.steps).toEqual([{ el: line, kind: "draw", length: 120.2 }, { el: filled, kind: "sweep" }]);
  });

  it("line は、fill を指定していなくても（計算値は黒）、線が引かれるように描く。fill のある polyline は現れる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const line = document.createElementNS(SVG_NS, "line");
    Object.defineProperty(line, "getTotalLength", { value: () => 90 });
    const polyline = document.createElementNS(SVG_NS, "polyline");
    Object.defineProperty(polyline, "getTotalLength", { value: () => 60 });
    svg.append(line, polyline);
    document.body.append(svg);
    const { context, units } = createContext((el) =>
      el.localName === "svg" ? PLAIN_SVG : style({ stroke: "rgb(0, 0, 0)", strokeWidth: "2px", fill: "rgb(0, 0, 0)" }),
    );

    collectChildren(document.body, context);

    expect(units[0]!.steps).toEqual([{ el: line, kind: "draw", length: 90 }, { el: polyline, kind: "sweep" }]);
  });

  it("棒でない rect は、塗りのない枠線だけなら線が引かれるように描き、塗りのある箱は現れる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const frame = rect(0, 0, 200, 100);
    Object.defineProperty(frame, "getTotalLength", { value: () => 600 });
    const box = rect(20, 20, 50, 30);
    Object.defineProperty(box, "getTotalLength", { value: () => 160 });
    svg.append(frame, box);
    document.body.append(svg);
    const { context, units } = createContext((el) =>
      el.localName === "svg"
        ? PLAIN_SVG
        : el === frame
        ? style({ stroke: "rgb(0, 0, 0)", strokeWidth: "1.5px", fill: "none" })
        : style({ stroke: "rgb(0, 0, 0)", strokeWidth: "1.5px", fill: "rgb(250, 250, 250)" }),
    );

    collectChildren(document.body, context);

    expect(units[0]!.steps).toEqual([{ el: frame, kind: "draw", length: 600 }, { el: box, kind: "sweep" }]);
  });

  it("棒になる rect は、塗りがなくても基線から伸びる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const bars = [rect(0, 80, 20, 20), rect(30, 60, 20, 40), rect(60, 20, 20, 80)];
    bars.forEach((bar) => Object.defineProperty(bar, "getTotalLength", { value: () => 100 }));
    svg.append(...bars);
    document.body.append(svg);
    const { context, units } = createContext((el) =>
      el.localName === "svg" ? PLAIN_SVG : style({ stroke: "rgb(0, 0, 0)", strokeWidth: "1px", fill: "none" }),
    );

    collectChildren(document.body, context);

    expect(kinds(units[0])).toEqual(["grow-y", "grow-y", "grow-y"]);
  });

  it("marker・defs の中の図形は、描かれないので対象にしない", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const defs = document.createElementNS(SVG_NS, "defs");
    const marker = document.createElementNS(SVG_NS, "marker");
    marker.append(document.createElementNS(SVG_NS, "path"));
    defs.append(marker);
    svg.append(defs, document.createElementNS(SVG_NS, "circle"));
    document.body.append(svg);
    const { context, units } = createContext();

    collectChildren(document.body, context);

    expect(units[0]!.steps.map((s) => s.el.localName)).toEqual(["circle"]);
  });

  it("ドーナツグラフの部分円弧（circle/ellipse + stroke-dasharray または pathLength）や use・foreignObject は左から現れる", () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    const donutArc = document.createElementNS(SVG_NS, "circle");
    donutArc.setAttribute("stroke-dasharray", "226 377");
    Object.defineProperty(donutArc, "getTotalLength", { value: () => 377 });
    const pathLenArc = document.createElementNS(SVG_NS, "path");
    pathLenArc.setAttribute("pathLength", "100");
    Object.defineProperty(pathLenArc, "getTotalLength", { value: () => 300 });
    const dashedArrow = document.createElementNS(SVG_NS, "path");
    Object.defineProperty(dashedArrow, "getTotalLength", { value: () => 80 });
    const useEl = document.createElementNS(SVG_NS, "use");
    const foEl = document.createElementNS(SVG_NS, "foreignObject");
    svg.append(donutArc, pathLenArc, dashedArrow, useEl, foEl);
    document.body.append(svg);

    const { context, units } = createContext((el) =>
      el.localName === "svg"
        ? PLAIN_SVG
        : el === donutArc || el === dashedArrow || el === pathLenArc
        ? style({ stroke: "rgb(0, 0, 0)", strokeWidth: "12px", fill: "none", strokeDasharray: "6 4", strokeDashoffset: "0px" })
        : style({ stroke: "none", strokeWidth: "0px", fill: "none" }),
    );
    collectChildren(document.body, context);

    expect(kinds(units[0])).toEqual(["sweep", "sweep", "draw", "sweep", "sweep"]);
  });
});

describe("逐次の追記での、やり直しの省略", () => {
  it("すでに対象にした単位は、もう一度収集しても、重ねて登録しない", () => {
    document.body.innerHTML = "<p>本文</p>";
    const { context, units } = createContext();

    collectChildren(document.body, context);
    collectChildren(document.body, context);

    expect(units).toHaveLength(1);
  });

  it("後ろに別の要素が続く（閉じた）要素は、次の追記から、スタイルの計算も走査もやり直さない", () => {
    document.body.innerHTML = "<main><section><p>一</p></section><section><p>二</p></section></main>";
    const { context, units, calls } = createContext();
    const main = document.body.querySelector("main")!;
    const [first, second] = Array.from(main.children) as [Element, Element];
    // その要素の内側（子孫）に対して、スタイルを計算した回数。親が子を見る 1 回（hasBlockChild）は、数えない。
    const insideCalls = (root: Element): number => calls.filter((el) => root.contains(el) && el !== root).length;

    collectChildren(document.body, context); // 1 回目: 2 つの section を走査
    expect(insideCalls(first)).toBeGreaterThan(0);
    calls.length = 0;
    main.insertAdjacentHTML("beforeend", "<section><p>三</p></section>");
    collectChildren(document.body, context); // 2 回目: 1 つ目は、閉じた要素として、内側を見ない

    expect(insideCalls(first)).toBe(0);
    // 2 つ目は、1 回目の時点では最後の要素（まだ子が増えるかもしれない）だったので、もう一度、内側を見る
    expect(insideCalls(second)).toBeGreaterThan(0);
    expect(units.map((u) => u.root.textContent)).toEqual(["一", "二", "三"]);

    calls.length = 0;
    main.insertAdjacentHTML("beforeend", "<section><p>四</p></section>");
    collectChildren(document.body, context); // 3 回目: 2 つ目も、閉じた要素として、内側を見ない

    expect(insideCalls(first)).toBe(0);
    expect(insideCalls(second)).toBe(0);
    expect(units.map((u) => u.root.textContent)).toEqual(["一", "二", "三", "四"]);
  });

  it("最後の要素（まだ子が増えるかもしれない）は、閉じた要素にしない", () => {
    document.body.innerHTML = "<main><section><p>一</p></section></main>";
    const { context } = createContext();
    const main = document.body.querySelector("main")!;

    collectChildren(document.body, context);

    expect(context.complete.has(main)).toBe(false);
    expect(context.complete.has(main.firstElementChild!)).toBe(false);
  });

  it("collect を直接呼んでも、閉じた要素は何もしない", () => {
    document.body.innerHTML = "<p>本文</p>";
    const { context, units } = createContext();
    const p = document.body.firstElementChild!;
    context.complete.add(p);

    collect(p, context);

    expect(units).toEqual([]);
  });
});

describe("図の中での要素の役割（stepRole。#82）", () => {
  const make = (tag: string, attrs: Record<string, string> = {}) => {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
    return el;
  };

  it("文字・目盛りの点線・点の印は、補助（カーソルで追わない）", () => {
    expect(stepRole({ el: make("text"), kind: "sweep" }, true)).toBe("aux");
    const grid = make("line", { class: "viz-grid" }) as SVGGeometryElement;
    expect(stepRole({ el: grid, kind: "draw", length: 600 }, true)).toBe("aux");
    expect(stepRole({ el: make("circle", { r: "4" }), kind: "sweep" }, true)).toBe("aux");
    expect(stepRole({ el: make("ellipse", { rx: "5", ry: "3" }), kind: "sweep" }, true)).toBe("aux");
  });

  it("塗りのない折れ線・曲線は主役の線。直線（軸など）・大きな丸・箱は、形", () => {
    const polyline = make("polyline", { class: "viz-line" }) as SVGGeometryElement;
    const path = make("path") as SVGGeometryElement;
    const axis = make("line", { class: "viz-line" }) as SVGGeometryElement;
    expect(stepRole({ el: polyline, kind: "draw", length: 300 }, true)).toBe("lead");
    expect(stepRole({ el: path, kind: "draw", length: 300 }, true)).toBe("lead");
    expect(stepRole({ el: axis, kind: "draw", length: 300 }, true)).toBe("shape");
    expect(stepRole({ el: make("circle", { r: "40" }), kind: "sweep" }, true)).toBe("shape");
    expect(stepRole({ el: make("rect"), kind: "grow-y" }, true)).toBe("shape");
    // 図の地（svg 自身）は、子を隠す clip-path で現すので、形として先に現し終える（補助にすると、子の線と重なる）
    expect(stepRole({ el: make("svg"), kind: "sweep" }, true)).toBe("shape");
    // 塗りのある折れ線（面）は、線を引かないので、主役の線ではない
    expect(stepRole({ el: make("polyline"), kind: "sweep" }, true)).toBe("shape");
  });

  it("図でない単位（表・文章のブロック）の要素は、すべて形", () => {
    const row = document.createElement("tr");
    expect(stepRole({ el: row, kind: "sweep" }, false)).toBe("shape");
    expect(stepRole({ el: make("text"), kind: "sweep" }, false)).toBe("shape");
  });
});

it("非表示の図形・グループ・表題・行・行グループは収集しない", () => {
  document.body.innerHTML = `
    <svg><g style="display:none"><rect/></g><circle style="display:none"/><text>表示</text></svg>
    <table><caption style="display:none">題</caption><thead style="display:none"><tr><th>A</th></tr></thead>
    <tbody><tr style="display:none"><td>B</td></tr><tr><td>C</td></tr></tbody></table>`;
  const { context, units } = createContext();
  collectChildren(document.body, context);
  expect(units.flatMap((unit) => unit.steps.map((step) => step.el.localName))).toEqual(["text", "table", "tr"]);
});
