// 描画後の配色の補正（#286）。jsdom は、var() を解決せず、継承も計算しないので、部品集の効き方を小さく写した
// 「計算済みのスタイルの模型」を渡して確かめる。実際のカスケードと描画は、e2e/theme.mjs が、実 Chromium で確かめる。
// lint の例外: unbound-method。組み込みの差し替えを確かめるため、差し替える前の組み込みを、退避して呼ぶ。
/* oxlint-disable typescript/unbound-method */
import { beforeEach, describe, expect, it } from "vitest";
import { ARTIFACT_PALETTE } from "../shared/constants";
import { type Rgb, WCAG_AA, contrastOf, hexToRgb } from "../shared/contrast";
import { type StyleReader, fixContrast } from "./contrast";
import { withReplaced } from "./replaceForTest";

type Scheme = "light" | "dark";

const toRgbText = (hex: string): string => `rgb(${hexToRgb(hex).join(", ")})`;

// 値の順: インラインの style（このテストの「生成物の指定」と、補正した指定）→ 部品集（body の地と文字・ルートの svg の
// 塗り・図の文字の台。fill・stroke 属性より強い）→ 属性 → 継承 → 初期値。var(--名前) は、そのモードの値に解決する。
const INHERITED = new Set(["color", "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "paint-order"]);
const INITIAL: Record<string, string> = {
  "background-color": "rgba(0, 0, 0, 0)",
  "background-image": "none",
  "background-size": "auto",
  fill: "rgb(0, 0, 0)",
  "fill-opacity": "1",
  stroke: "none",
  "stroke-width": "1px",
  "stroke-opacity": "1",
  "paint-order": "normal",
};

function model(scheme: Scheme): StyleReader {
  const palette: Record<string, string> = ARTIFACT_PALETTE[scheme];
  const inline = (el: Element, name: string): string => (el as HTMLElement).style?.getPropertyValue(name) ?? "";
  const kit = (el: Element, name: string): string => {
    if (el.localName === "body") return { "background-color": "var(--bg)", color: "var(--text)" }[name] ?? "";
    if (el.localName === "svg" && name === "fill" && !el.hasAttribute("fill")) return "var(--text)";
    if (el.localName === "text" && el.getAttribute("fill") !== "none") {
      return { stroke: "var(--bg)", "stroke-width": "7px", "paint-order": "stroke" }[name] ?? "";
    }
    return "";
  };
  const value = (el: Element, name: string): string => {
    const own = inline(el, name) || kit(el, name) || (name === "fill" || name === "stroke" ? (el.getAttribute(name) ?? "") : "");
    if (name.startsWith("--")) return own || (el.parentElement ? value(el.parentElement, name) : (palette[name.slice(2)] ?? ""));
    if (name === "-webkit-text-fill-color") {
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (inline(node, name)) return resolve(el, inline(node, name));
      }
      return value(el, "color");
    }
    if (own) return resolve(el, own);
    if (INHERITED.has(name) && el.parentElement) return value(el.parentElement, name);
    return INITIAL[name] ?? (name === "color" ? toRgbText(palette.text!) : "");
  };
  const resolve = (el: Element, raw: string): string => {
    const variable = /^var\((--[a-z]+)\)$/.exec(raw);
    if (variable) return resolve(el, value(el, variable[1]!));
    return /^#[0-9a-f]{6}$/i.test(raw) ? toRgbText(raw) : raw;
  };
  return (el) => (name) => value(el, name);
}

const rgbOf = (text: string): Rgb => (text.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number) as Rgb;
const colorOf = (selector: string, name: string, scheme: Scheme): Rgb =>
  rgbOf(model(scheme)(document.querySelector(selector)!)(name));
const inlineOf = (selector: string, name: string): string =>
  (document.querySelector(selector) as HTMLElement).style.getPropertyValue(name);
const run = (body: string, scheme: Scheme = "light"): number => {
  document.body.innerHTML = body;
  return fixContrast(document, scheme === "dark", model(scheme));
};
const bgOf = (scheme: Scheme): Rgb => hexToRgb(ARTIFACT_PALETTE[scheme].bg);
const svg = (content: string): string => `<svg class="viz-fig" viewBox="0 0 480 200">${content}</svg>`;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("HTML の文字", () => {
  it("白い地の白い文字は、--text に直す", () => {
    expect(run('<p id="p" style="color: rgb(255, 255, 255)">白い文字</p>')).toBe(1);
    expect(inlineOf("#p", "color")).toBe("var(--text)");
    expect(inlineOf("#p", "-webkit-text-fill-color")).toBe("var(--text)");
    expect((document.getElementById("p") as HTMLElement).style.getPropertyPriority("color")).toBe("important");
    expect(contrastOf(colorOf("#p", "color", "light"), bgOf("light"))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("ダークの地の黒い文字は、読める色に直す", () => {
    expect(run('<p id="p" style="color: rgb(0, 0, 0)">黒い文字</p>', "dark")).toBe(1);
    expect(contrastOf(colorOf("#p", "color", "dark"), bgOf("dark"))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("読める文字は、変えない（色を書いていても、読めれば残す）", () => {
    const body = '<h1>題名</h1><p id="p" style="color: rgb(31, 41, 55)">濃い灰の文字</p><p class="viz-note">注記</p>';
    expect(run(body)).toBe(0);
    expect(document.body.innerHTML).toBe(body);
  });

  it("注目点（viz-accent）の中の文字は、赤に直す", () => {
    run('<p class="viz-accent"><span id="s" style="color: rgb(255, 255, 255)">注目</span></p>');
    expect(inlineOf("#s", "color")).toBe("var(--accent)");
  });

  it("半透明の薄い文字は、背景に重ねた色で判定する", () => {
    expect(run('<p id="p" style="color: rgba(0, 0, 0, 0.3)">薄い文字</p>')).toBe(1);
  });

  it("未定義の変数の背景（透明になる）の上の白い文字も直す", () => {
    expect(run('<p id="p" style="background-color: rgba(0, 0, 0, 0); color: rgb(255, 255, 255)">白</p>')).toBe(1);
  });

  it("濃い背景の上の白い文字は、そのまま。同じ色の濃い背景の上の黒い文字は直す", () => {
    expect(run('<div style="background-color: rgb(17, 24, 39)"><p style="color: rgb(255, 255, 255)">白</p></div>')).toBe(0);
    expect(run('<div style="background-color: rgb(17, 24, 39)"><p id="p">黒</p></div>')).toBe(1);
    expect(contrastOf(colorOf("#p", "color", "light"), [17, 24, 39])).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("どの色でも読めない中間の背景は、文字の下に地の色を敷く", () => {
    run('<p id="p" style="background-color: rgb(119, 119, 119); color: rgb(120, 120, 120)">中間の灰</p>', "dark");
    expect(inlineOf("#p", "background-color")).toBe("var(--bg)");
    expect(contrastOf(colorOf("#p", "color", "dark"), bgOf("dark"))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("親を直すと子が読めなくなる場合（子の背景が濃い）も、子まで読めるようにする", () => {
    run('<p id="p" style="color: rgb(255, 255, 255)"><span id="s" style="background-color: rgb(0, 0, 0)">子</span>親の文字</p>');
    expect(contrastOf(colorOf("#p", "color", "light"), bgOf("light"))).toBeGreaterThanOrEqual(WCAG_AA);
    expect(contrastOf(colorOf("#s", "color", "light"), [0, 0, 0])).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("2 回目も、同じ結果になる（補正が積み重ならない）", () => {
    expect(run('<p style="color: rgb(255, 255, 255)">白</p>')).toBe(1);
    const once = document.body.innerHTML;
    expect(fixContrast(document, false, model("light"))).toBe(1);
    expect(document.body.innerHTML).toBe(once);
  });

  it.each(["light", "dark"] as const)("赤い地の上の赤い文字は、地の色に直す（%s）", (scheme) => {
    const red = toRgbText(ARTIFACT_PALETTE[scheme].accent);
    expect(run(`<p id="p" class="viz-accent" style="background-color: ${red}; color: ${red}">赤</p>`, scheme)).toBe(1);
    expect(inlineOf("#p", "color")).toBe("var(--bg)");
    expect(contrastOf(colorOf("#p", "color", scheme), hexToRgb(ARTIFACT_PALETTE[scheme].accent))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("部品集の変数が上書きされていれば、var() ではなく、パレットの値で直す", () => {
    run('<div style="--text: #ffffff"><p id="p" style="color: rgb(255, 255, 255)">白</p></div>');
    expect(inlineOf("#p", "color")).toBe("rgb(0, 0, 0)");
  });
});

// 画面の幅で背景が変わる図解（@media）。模型は @media を扱わないので、親の背景を書き換えて、同じ状況を作る。
describe("背景が変わった後の確かめ直し（#304）", () => {
  const WHITE = "rgb(255, 255, 255)";
  const BLACK = "rgb(0, 0, 0)";
  const GRAY = "rgb(119, 119, 119)";
  const card = (bg: string, content: string): string => `<div id="card" style="background-color: ${bg};">${content}</div>`;
  const setCard = (bg: string): void => (document.getElementById("card") as HTMLElement).style.setProperty("background-color", bg);
  const again = (scheme: Scheme = "light"): number => fixContrast(document, scheme === "dark", model(scheme));
  const ratioOn = (bg: string, selector = "#p", scheme: Scheme = "light"): number =>
    contrastOf(colorOf(selector, "-webkit-text-fill-color", scheme), rgbOf(bg));

  it("白 → 黒 → 白の往復で、いつも読める。元の色で読める幅では、補正を残さない", () => {
    expect(run(card(WHITE, `<p id="p" style="color: ${BLACK};">黒い文字</p>`))).toBe(0);
    const original = document.body.innerHTML;
    for (let i = 0; i < 3; i += 1) {
      setCard(BLACK);
      expect(again()).toBe(1);
      expect(ratioOn(BLACK)).toBeGreaterThanOrEqual(WCAG_AA);
      setCard(WHITE);
      expect(again()).toBe(0);
      expect(document.body.innerHTML).toBe(original);
    }
  });

  it("生成物の色（青）は、読める背景に戻れば、元の指定（優先度を含む）に戻る", () => {
    run(card(BLACK, '<p id="p" style="color: rgb(0, 0, 160) !important">青</p>'));
    expect(inlineOf("#p", "color")).toBe("var(--bg)");
    setCard(WHITE);
    expect(again()).toBe(0);
    expect(document.getElementById("p")!.getAttribute("style")).toBe("color: rgb(0, 0, 160) !important;");
  });

  it("文字の下に敷いた地の色も、外れる", () => {
    run(card(GRAY, '<p id="p" style="color: rgb(120, 120, 120)">灰</p>'), "dark");
    expect(inlineOf("#p", "background-color")).toBe("var(--bg)");
    setCard(WHITE);
    (document.getElementById("p") as HTMLElement).style.setProperty("color", BLACK);
    expect(again("dark")).toBe(0);
    expect(inlineOf("#p", "background-color")).toBe("");
    expect(inlineOf("#p", "background-image")).toBe("");
  });

  it("まとめて書いた背景（background・transition）も、失わずに戻す", () => {
    run('<p id="p" style="background: url(data:image/png;base64,AAAA) rgb(255, 255, 255); transition: color 1s">黒</p>');
    expect(inlineOf("#p", "background-image")).toBe("none");
    const p = document.getElementById("p") as HTMLElement;
    const back = model("light");
    // 背景が確かめられる（読める）ようになったとみなして、確かめ直す。
    expect(fixContrast(document, false, (el) => (name) => (el === p && name === "background-image" ? "none" : back(el)(name)))).toBe(0);
    expect(inlineOf("#p", "background-image")).toContain("data:image/png;base64,AAAA");
    expect(inlineOf("#p", "background-color")).toBe(WHITE);
    expect(inlineOf("#p", "transition")).toContain("1s");
    expect(p.getAttribute("style")).not.toContain("!important");
  });

  it("補正の後に、生成物のスクリプトが書いた色は、上書きで戻さない", () => {
    run(card(BLACK, `<p id="p" style="color: ${BLACK}">黒</p>`));
    (document.getElementById("p") as HTMLElement).style.setProperty("color", "rgb(0, 0, 160)");
    setCard(WHITE);
    expect(again()).toBe(0);
    expect(inlineOf("#p", "color")).toBe("rgb(0, 0, 160)");
    expect(inlineOf("#p", "-webkit-text-fill-color")).toBe("");
  });

  it("描画のための変数など、補正していない指定は、変えない", () => {
    run(card(BLACK, `<p id="p" style="color: ${BLACK}">黒</p>`));
    (document.getElementById("p") as HTMLElement).style.setProperty("--pv-d", "10ms");
    setCard(WHITE);
    again();
    expect(inlineOf("#p", "--pv-d")).toBe("10ms");
  });

  it("SVG の文字も、塗りと台を、元の指定に戻す", () => {
    run(card(BLACK, svg(`<text id="p" style="fill: rgb(0, 0, 160); stroke: none">青</text>`)));
    expect(inlineOf("#p", "stroke")).not.toBe("none");
    setCard(WHITE);
    expect(again()).toBe(1); // 台を消した指定なので、白い地でも、台だけは足す
    expect(inlineOf("#p", "fill")).toBe("rgb(0, 0, 160)");
    expect(inlineOf("#p", "stroke")).toBe("var(--bg)");
  });

  it("transition のある文字は、戻した色が確定してから、transition を戻す", () => {
    run(card(BLACK, `<p id="p" style="color: ${BLACK}; transition: color 1s">黒</p>`));
    setCard(WHITE);
    const p = document.getElementById("p") as HTMLElement;
    const reader = model("light");
    const seen: string[] = [];
    fixContrast(document, false, (el) => (name) => {
      if (el === p && name === "color") seen.push(`${p.style.getPropertyValue("color")} / ${p.style.getPropertyValue("transition-property")}`);
      return reader(el)(name);
    });
    expect(seen[0]).toBe(`${BLACK} / none`);
    expect(inlineOf("#p", "transition-property")).toBe("color");
  });
});

describe("走査の中の読み取りの再利用（#331）", () => {
  const countingReader = (): { reader: StyleReader; counts: { styles: number; backgrounds: number } } => {
    const base = model("light");
    const counts = { styles: 0, backgrounds: 0 };
    const reader: StyleReader = (el) => {
      counts.styles += 1;
      const style = base(el);
      return (name) => {
        if (name === "background-color") counts.backgrounds += 1;
        return style(name);
      };
    };
    return { reader, counts };
  };

  it("表の祖先の背景は、要素ごとに 1 回だけ読む。次の走査は、読み直す", () => {
    const row = `<tr>${"<td>項目</td>".repeat(6)}</tr>`;
    document.body.innerHTML = `<main><section><table><tbody>${row.repeat(50)}</tbody></table></section></main>`;
    const { reader, counts } = countingReader();
    expect(fixContrast(document, false, reader)).toBe(0);
    // 300 セル + 50 行 + tbody・table・section・main・body
    expect(counts).toEqual({ styles: 355, backgrounds: 355 });
    fixContrast(document, false, reader);
    expect(counts).toEqual({ styles: 710, backgrounds: 710 });
  });

  it("親を直して背景が変わったら、子は、新しい背景で確かめる", () => {
    // 親は、中間の灰の地に灰の文字（地の色を敷いて直す）。子の色は、敷いた暗い地では読め、灰の地では読めない。
    const child = '<span id="s" style="color: rgb(145, 152, 161)">子</span>';
    const parent = "background-color: rgb(119, 119, 119); color: rgb(120, 120, 120)";
    expect(run(`<div id="p" style="${parent}">親${child}</div>`, "dark")).toBe(1);
    expect(inlineOf("#p", "background-color")).toBe("var(--bg)");
    expect(document.getElementById("s")!.getAttribute("style")).toBe("color: rgb(145, 152, 161)");
  });

  it("直した後の表でも、直す要素と色は、1 つずつ確かめた場合と同じ", () => {
    const cell = (style: string): string => `<td style="${style}">項目</td>`;
    const cells = [cell("color: rgb(255, 255, 255)"), cell(""), cell("background-color: rgb(17, 24, 39); color: rgb(17, 24, 39)")];
    document.body.innerHTML = `<table><tbody><tr>${cells.join("")}</tr><tr>${cells.join("")}</tr></tbody></table>`;
    expect(fixContrast(document, false, model("light"))).toBe(4);
    const colors = Array.from(document.querySelectorAll<HTMLElement>("td"), (td) => td.style.getPropertyValue("color"));
    expect(colors).toEqual(["var(--text)", "", "var(--bg)", "var(--text)", "", "var(--bg)"]);
  });
});

describe("背景の画像・グラデーション", () => {
  it("グラデーションは、どれかの色の上で読めれば、そのまま", () => {
    const body = '<p style="background-image: linear-gradient(90deg, rgb(30, 58, 138), rgb(59, 130, 246)); color: rgb(255, 255, 255)">帯</p>';
    expect(run(body)).toBe(0);
  });

  it("どの色の上でも読めなければ、すべての色の上で読める色にする（背景は残す）", () => {
    expect(run('<p id="p" style="background-image: linear-gradient(rgb(0, 0, 0), rgb(51, 51, 51))">黒の上の黒</p>')).toBe(1);
    expect(inlineOf("#p", "color")).toBe("var(--bg)");
    expect(inlineOf("#p", "background-color")).toBe("");
  });

  it("すべての色の上で読める色がなければ、地の色を敷いて直す", () => {
    run('<p id="p" style="background-image: linear-gradient(rgb(110, 110, 110), rgb(130, 130, 130)); color: rgb(120, 120, 120)">灰</p>', "dark");
    expect(inlineOf("#p", "background-image")).toBe("none");
    expect(inlineOf("#p", "background-color")).toBe("var(--bg)");
    expect(contrastOf(colorOf("#p", "color", "dark"), bgOf("dark"))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("透明の色を含むグラデーション（一部だけ塗る）は、下の地でも判定する", () => {
    const body = '<p style="background-image: linear-gradient(90deg, rgb(212, 32, 32) 60%, rgba(0, 0, 0, 0) 60%)">黒</p>';
    expect(run(body)).toBe(0);
  });

  it("大きさを指定した画像（下線など）は、下の地でも判定する", () => {
    const body = '<p style="background-image: linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0)); background-size: 100% 2px">黒</p>';
    expect(run(body)).toBe(0);
  });

  it.each([
    ["url() の画像", 'url("data:image/png;base64,AAAA")'],
    ["読めない形の色", "linear-gradient(oklch(0.2 0 0), oklab(0.5 0 0))"],
  ])("確かめられない背景（%s）は、地の色を敷いて直す", (_name, image) => {
    run(`<p id="p">黒</p>`);
    (document.getElementById("p") as HTMLElement).style.setProperty("background-image", image);
    expect(fixContrast(document, false, model("light"))).toBe(1);
    expect(inlineOf("#p", "background-image")).toBe("none");
  });

  it("読めない形の文字の色（oklch()）は、パレットの色に直す。color(srgb …) は読む", () => {
    expect(run('<p id="p" style="color: oklch(0.7 0.1 200)">青緑</p>')).toBe(1);
    expect(run('<p style="color: color(srgb 0 0 0)">黒</p>')).toBe(0);
    expect(run('<p style="color: color(srgb 1 1 1)">白</p>')).toBe(1);
  });
});

describe("SVG の文字", () => {
  it("白い台の上の白い文字は、--text に直し、台を敷く", () => {
    expect(run(svg('<text id="t" x="10" y="20" fill="rgb(255, 255, 255)">白</text>'))).toBe(1);
    expect(inlineOf("#t", "fill")).toBe("var(--text)");
    expect(inlineOf("#t", "stroke")).toBe("var(--bg)");
    expect(inlineOf("#t", "paint-order")).toBe("stroke");
    expect(contrastOf(colorOf("#t", "fill", "light"), colorOf("#t", "stroke", "light"))).toBeGreaterThanOrEqual(WCAG_AA);
  });

  it("箱（viz-accent）の中の白い文字は、赤に直す", () => {
    run(svg('<rect class="viz-node viz-accent"/><text id="t" class="viz-value viz-accent" fill="rgb(255, 255, 255)">18ms</text>'));
    expect(inlineOf("#t", "fill")).toBe("var(--accent)");
  });

  it("注記（viz-caption）は、補足の色に直す。tspan も直す", () => {
    run(svg('<text class="viz-caption">注<tspan id="s" style="fill: rgb(255, 255, 255)">記</tspan></text>'));
    expect(inlineOf("#s", "fill")).toBe("var(--muted)");
  });

  it("読める文字は、変えない（クラスなし・赤・補足の色）", () => {
    const body = svg('<text x="1">黒</text><text class="viz-accent" fill="var(--accent)">赤</text><text style="fill: rgb(89, 99, 110)">灰</text>');
    expect(run(body)).toBe(0);
  });

  it("台を消した指定（stroke: none）は、塗りが地の上で読めれば、台だけを足す（塗りは変えない）", () => {
    expect(run(svg('<text id="t" style="stroke: none">黒</text>'))).toBe(1);
    expect(inlineOf("#t", "fill")).toBe("");
    expect(inlineOf("#t", "stroke")).toBe("var(--bg)");
  });

  it("台が文字と同じ色（stroke の上書き）なら、台を地の色に戻す", () => {
    run(svg('<text id="t" style="fill: rgb(0, 0, 0); stroke: rgb(0, 0, 0)">黒の台の黒</text>'));
    expect(inlineOf("#t", "stroke")).toBe("var(--bg)");
  });

  it("濃いカードの上の白い文字は、色を残し、台をカードの色にする", () => {
    run(`<div style="background-color: rgb(17, 24, 39)">${svg('<text id="t" fill="rgb(255, 255, 255)">白</text>')}</div>`);
    expect(inlineOf("#t", "fill")).toBe("");
    expect(inlineOf("#t", "stroke")).toBe("rgb(17, 24, 39)");
  });

  it("<g fill> で継承した白・fill-opacity で薄い文字も直す", () => {
    expect(run(svg('<g fill="rgb(255, 255, 255)"><text id="a">白</text></g><text id="b" style="fill-opacity: 0.2">薄い</text>'))).toBe(2);
    expect(inlineOf("#b", "fill-opacity")).toBe("1");
  });

  it("塗りが none の文字は、線が読めれば縁取りとして残し、読めなければ塗る", () => {
    expect(run(svg('<text fill="none" stroke="rgb(0, 0, 0)">縁取り</text>'))).toBe(0);
    expect(run(svg('<text id="t" fill="none" stroke="rgb(255, 255, 255)">見えない縁取り</text>'))).toBe(1);
    expect(inlineOf("#t", "fill")).toBe("var(--text)");
  });

  it("どの色でも読めないカードの上では、地の色の台にする", () => {
    run(`<div style="background-color: rgb(119, 119, 119)">${svg('<text id="t" fill="rgb(120, 120, 120)">灰</text>')}</div>`, "dark");
    expect(inlineOf("#t", "stroke")).toBe("var(--bg)");
    expect(contrastOf(colorOf("#t", "fill", "dark"), bgOf("dark"))).toBeGreaterThanOrEqual(WCAG_AA);
  });
});

describe("直さないもの", () => {
  it.each([
    ["意図して透明にした文字", '<p style="color: rgba(0, 0, 0, 0)">透明</p>'],
    ["透明な塗りの SVG の文字", svg('<text fill="rgba(0, 0, 0, 0)">透明</text>')],
    ["あり・なしの丸の、読み上げ用の文字", '<span class="viz-yes" style="color: rgb(255, 255, 255)">あり</span><span class="viz-no" style="color: rgb(255, 255, 255)">なし</span>'],
    ["定義の中の文字・図の説明", svg('<defs><text fill="rgb(255, 255, 255)">定義</text></defs><title>説明</title><desc>詳細</desc>')],
    ["スクリプト・スタイルの中身", "<style>p{color:#fff}</style><script>var a = 1;</script>"],
    ["空白だけの要素", '<p style="color: rgb(255, 255, 255)">   \n </p>'],
    ["図の文字ではない SVG の要素の中の文字", svg('<g style="fill: rgb(255, 255, 255)">迷子の文字<rect/></g>')],
  ])("%s", (_name, body) => {
    expect(run(body)).toBe(0);
    expect(document.body.innerHTML).not.toContain("!important");
  });
});

describe("生成物の覆い隠し・差し替えへの備え", () => {
  it("フォームのプロパティが名前つきの要素で覆い隠されていても、直す（DOM Clobbering）", () => {
    document.body.innerHTML = '<form id="f" style="color: rgb(255, 255, 255)">白<input name="style"></form>';
    const form = document.getElementById("f")!;
    const names = ["style", "childNodes", "closest", "parentElement", "localName", "namespaceURI", "nodeType"];
    for (const name of names) Object.defineProperty(form, name, { value: "覆い隠し", configurable: true });
    const reader = model("light");
    // 模型の読み手は、素の要素を見る（覆い隠した要素のプロパティは、読まない）。
    const fixed = fixContrast(document, false, (el) => (el === form ? (name) => (name === "-webkit-text-fill-color" || name === "color" ? "rgb(255, 255, 255)" : reader(document.body)(name)) : reader(el)));
    for (const name of names) Reflect.deleteProperty(form, name);
    expect(fixed).toBe(1);
    expect(form.style.getPropertyValue("color")).toBe("var(--text)");
  });

  it("配列・文字列のメソッドを、直接呼ばない（差し替えられても、影響を受けない）", () => {
    document.body.innerHTML = `<p style="color: rgb(255, 255, 255); background-image: linear-gradient(rgb(250, 251, 252), rgb(253, 254, 255))">白</p>${svg('<text fill="rgb(255, 255, 255)">白</text>')}`;
    const calls: string[] = [];
    const nativeSplit = String.prototype.split as (this: string, separator: string) => string[];
    const nativeIncludes = String.prototype.includes;
    // 呼び出し元が、viewer の部品（このモジュールと、その保持関数）なら記録する。jsdom の内部からの呼び出しは、数えない。
    // スタックの整形自体も配列のメソッドを呼ぶので、確かめている間の呼び出しは、素通しする（再帰しないように）。
    let inspecting = false;
    const inspect = (key: string): void => {
      const path = (nativeSplit.call(new Error().stack ?? "", "\n")[3] ?? "").replaceAll("\\", "/");
      if (["contrast.ts", "natives.ts", "primordials.ts"].some((file) => nativeIncludes.call(path, `/src/viewer/${file}`))) {
        calls[calls.length] = `${key}: ${path}`;
      }
    };
    const spy = (proto: object, key: string): PropertyDescriptor => {
      const original = (proto as Record<string, (...args: unknown[]) => unknown>)[key]!;
      return {
        value: function (this: unknown, ...args: unknown[]): unknown {
          if (!inspecting) {
            inspecting = true;
            try {
              inspect(key);
            } finally {
              inspecting = false;
            }
          }
          return original.apply(this, args);
        },
      };
    };
    const targets: [object, string][] = [
      ...["push", "map", "filter", "forEach", "join", "sort"].map((key): [object, string] => [Array.prototype, key]),
      ...["slice", "charCodeAt", "indexOf", "trim", "toLowerCase"].map((key): [object, string] => [String.prototype, key]),
    ];
    const run = (index: number): number => {
      const target = targets[index];
      if (!target) {
        fixContrast(document, false, model("light"));
        return fixContrast(document, false, model("light")); // 2 回目は、前回の補正の取り消しも通る（#304）
      }
      return withReplaced(target[0], target[1], spy(target[0], target[1]), () => run(index + 1));
    };
    expect(run(0)).toBe(2);
    expect(calls.filter((call) => !nativeIncludes.call(call, "contrast.test.ts"))).toEqual([]);
  });
});
