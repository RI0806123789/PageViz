import { describe, expect, it } from "vitest";
import { ARTIFACT_MAX_WIDTH, ARTIFACT_PALETTE, SCREEN_CLASS } from "../shared/constants";
import { ICONS, ICON_NAMES, iconSvg } from "../shared/icons";
import { DOCUMENT_PREAMBLE, KIT_CSS, KIT_STYLE_ID, prepareDocument } from "./kit";

// data: の URL（アイコンのマスク）を除いた CSS。色の検査は、この部分で行う。
const cssWithoutData = KIT_CSS.replace(/url\("data:[^"]*"\)/g, "url()");

describe("部品集の CSS: 色", () => {
  it("両モードの、すべての色の値を宣言している（ダークは prefers-color-scheme の中）", () => {
    const [light, dark] = cssWithoutData.split("@media (prefers-color-scheme: dark)");
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.light)) expect(light).toContain(`--${name}:${value}`);
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.dark)) expect(dark).toContain(`--${name}:${value}`);
  });

  it("色の値は、パレットの値だけ（ほかの色を書かない。色は変数で使う）", () => {
    const palette = new Set<string>([...Object.values(ARTIFACT_PALETTE.light), ...Object.values(ARTIFACT_PALETTE.dark)]);
    const literals = cssWithoutData.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
    for (const value of literals) expect([value, palette.has(value.toLowerCase())]).toEqual([value, true]);
    expect(cssWithoutData).not.toMatch(/\b(?:rgba?|hsla?|oklch|lab|lch|color-mix)\(/i);
  });

  it("使っている変数は、パレットで宣言したものと、部品集の内部の変数（--viz-* と評価の --v）だけ", () => {
    const declared = new Set(Object.keys(ARTIFACT_PALETTE.light));
    for (const m of cssWithoutData.matchAll(/var\(--([\w-]+)/g)) {
      const name = m[1]!;
      expect([name, declared.has(name) || name.startsWith("viz-") || name === "v"]).toEqual([name, true]);
    }
  });

  it("注目点（viz-accent）は、文字・表の行・図形・図の文字のすべてで、赤と極太にそろう（#206）", () => {
    expect(KIT_CSS).toContain(".viz-accent{color:var(--accent);font-weight:900}");
    expect(KIT_CSS).toContain("tr.viz-accent>:is(td,th){font-weight:900;border-bottom:3px solid var(--accent)}");
    expect(KIT_CSS).toContain("tr.viz-accent>:first-child{color:var(--accent)}");
    expect(KIT_CSS).toMatch(/:is\(\.viz-node,\.viz-ring,\.viz-arrow,\.viz-line\)\.viz-accent\{[^}]*stroke:var\(--accent\)/);
    expect(KIT_CSS).toMatch(/:is\(\.viz-bar,\.viz-point,\.viz-node\.viz-fill\)\.viz-accent\{[^}]*fill:var\(--accent\)/);
    expect(KIT_CSS).toContain(":is(text,tspan).viz-accent{fill:var(--accent);font-weight:900}");
  });

  it("やめた色の役割（青・琥珀・青緑）と、地の色（surface）が残っていない（#206）", () => {
    expect(KIT_CSS).not.toMatch(/primary|caution|positive|surface|viz-stage|viz-tint/);
  });

  it("パレットの変数は !important で宣言し、生成物の <style> の :root の上書きに負けない（#286）", () => {
    const [light, dark] = cssWithoutData.split("@media (prefers-color-scheme: dark)");
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.light)) expect(light).toContain(`--${name}:${value} !important`);
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.dark)) expect(dark).toContain(`--${name}:${value} !important`);
  });

  it("クラスを書かない図形・文字の既定の塗りは --text（ダークの地に、黒のまま溶けない。fill 属性・祖先の指定は活きる。#286）", () => {
    expect(KIT_CSS).toContain(":where(svg:not([fill]):not(svg svg)){fill:var(--text)}");
  });

  it("背景で描く部品は、背景なしの印刷でも省かれない（「あり」の丸が消えると、空欄に見える）", () => {
    expect(cssWithoutData).toMatch(/\.viz-yes,\.viz-rating,\.viz-icon,\.viz-steps\{[^}]*[^-]print-color-adjust:exact\}/);
  });

  it("長所と短所は、色だけでなく ✓・✕ の記号でも区別する", () => {
    expect(KIT_CSS).toContain('.viz-pros li::before{content:"✓"');
    expect(KIT_CSS).toContain('.viz-cons li::before{content:"✕"');
  });
});

describe("部品集の CSS: 構造と文字の階層", () => {
  it("html・body の基準文字サイズを層の外でそろえ、ほかは @layer viz-kit に入れる", () => {
    const before = KIT_CSS.slice(0, KIT_CSS.indexOf("@layer viz-kit{"));
    expect(before).toMatch(/^html\{font-size:16px\}body\{[^{}]*\}$/);
    expect(before).toContain("font:1rem/1.6");
    expect(KIT_CSS.endsWith("}")).toBe(true);
    // 括弧が対応し、層の外に規則が漏れていない: 層の { から最後の } の手前まで、深さが 1 を下回らない
    const chars = cssWithoutData.slice(cssWithoutData.indexOf("@layer viz-kit{")).split(""); // 括弧の数を数えるだけなので、UTF-16 の単位でよい
    const open = chars.indexOf("{");
    let depth = 0;
    let minInside = Infinity;
    for (const [i, ch] of chars.entries()) {
      if (ch === "{") depth += 1;
      if (ch === "}") depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
      if (i >= open && i < chars.length - 1) minInside = Math.min(minInside, depth);
    }
    expect(depth).toBe(0);
    expect(minInside).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ["h1", /\bh1\{font-size:2rem;font-weight:900/],
    ["h2（左に縦線）", /\bh2\{font-size:1\.5rem;[^}]*border-left:4px solid var\(--text\)/],
    ["h3", /\bh3\{font-size:1\.15rem/],
    ["結論", /\.viz-lead\{font-size:1\.25rem;/],
    ["注記", /\.viz-note\{font-size:\.85rem;color:var\(--muted\)\}/],
    ["本文は html と同じ基準", /body\{[^}]*font:1rem\/1\.6/],
    ["表は本文と同じ 1rem", /\btable\{[^}]*font-size:1rem/],
    ["数値タイルの数値", /\.viz-tile>b\{[^}]*font-size:2\.75rem;font-weight:900/],
    ["本文の最大幅 960px", /\bmain\{max-width:960px/],
  ])("文字の階層: %s", (_name, pattern) => {
    expect(KIT_CSS).toMatch(pattern);
  });

  it("図（SVG）の文字の大きさは、本文とそろう（見出し 18・ラベル 15・注記 12。viewBox 720 を 720px で 1:1 に表示）", () => {
    expect(KIT_CSS).toMatch(/svg\.viz-fig\{[^}]*max-width:720px/);
    expect(KIT_CSS).toContain(".viz-title{fill:var(--text);font-size:18px;font-weight:800}");
    expect(KIT_CSS).toContain(".viz-label{fill:var(--text);font-size:15px}");
    expect(KIT_CSS).toContain(".viz-caption{fill:var(--muted);font-size:12px}");
  });

  it("全体への指定（* セレクタ）を持たない（生成物の box-sizing などを変えない）", () => {
    expect(cssWithoutData).not.toMatch(/(^|[{};,\s])\*/);
  });

  it("クラス名は viz- で始め、描画アニメーション（draw.ts）の pv- と重ならない", () => {
    const classes = new Set([...cssWithoutData.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!));
    for (const cls of classes) expect([cls, cls.startsWith("viz-")]).toEqual([cls, true]);
  });

  it("評価の点は、0〜5 に収める（範囲外の --v でも崩れない）", () => {
    expect(KIT_CSS).toContain("width:calc(min(max(var(--v,0),0),5)*14px)");
  });
});

describe("打ち切りの通知", () => {
  it("生成物の文書（部品集）の中には、持たない。通知は、オーバーレイの Shadow DOM が出す（生成物の CSS・スクリプトで、隠せないように）", () => {
    expect(KIT_CSS).not.toContain("viz-notice");
  });
});

describe("アイコン", () => {
  it("名前は、小文字と - だけ", () => {
    for (const name of ICON_NAMES) expect(name).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
  });

  it.each(ICON_NAMES)("%s: 正しい SVG で、許した図形だけを使い、色は黒（マスク用）だけ", (name) => {
    const doc = new DOMParser().parseFromString(iconSvg(name), "image/svg+xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    const children = Array.from(doc.documentElement.querySelectorAll("*"));
    expect(children.length).toBeGreaterThan(0);
    for (const el of children) {
      expect(["path", "circle", "rect", "ellipse", "line", "polyline", "polygon"]).toContain(el.localName);
      for (const attr of ["fill", "stroke"]) {
        const value = el.getAttribute(attr);
        if (value !== null) expect(["#000", "none"]).toContain(value);
      }
    }
    expect(ICONS[name]).not.toMatch(/href|url\(|<script|on\w+=/i);
  });

  it("どのアイコンにも、表示の規則がある。一覧にない名前は表示しない（塗りの四角にならない）", () => {
    expect(KIT_CSS).toMatch(/\.viz-icon\{display:none;/);
    for (const name of ICON_NAMES) expect(KIT_CSS).toContain(`.viz-icon[data-icon="${name}"]{display:inline-block;--viz-icon:url("data:image/svg+xml,`);
  });
});

// 実際の HTML パーサー（jsdom の parse5。仕様どおりの木の構築）で読み、前置きが、本物の要素になるかを確かめる。
// 文字列の探索で入れていた以前の実装は、RCDATA・短縮コメントなどで、入れたものが、要素にならなかった（#47）。
const parse = (html: string): Document => new DOMParser().parseFromString(prepareDocument(html), "text/html");
const META_OFF = 'meta[http-equiv="x-dns-prefetch-control"][content="off"]';

describe("prepareDocument（生成物の先頭に、固定の前置きを置く）", () => {
  it("生成物より前に、前置き（doctype・<html>・<head>・DNS の先読みを止める meta・部品集）を置く", () => {
    const out = prepareDocument("<p>x</p>");
    expect(out.startsWith(DOCUMENT_PREAMBLE)).toBe(true);
    expect(out.endsWith("<p>x</p>")).toBe(true);
    expect(DOCUMENT_PREAMBLE.startsWith("<!doctype html><html><head>")).toBe(true);
    expect(DOCUMENT_PREAMBLE).toContain('<meta http-equiv="x-dns-prefetch-control" content="off">');
    expect(DOCUMENT_PREAMBLE.indexOf("x-dns-prefetch-control")).toBeLessThan(DOCUMENT_PREAMBLE.indexOf(KIT_STYLE_ID));
  });

  it("<base> は入れない（リンクは、利用者本人のクリックだけを、親が仲介して開く。生成物の <base> も、CSP の base-uri 'none' で無効）", () => {
    expect(DOCUMENT_PREAMBLE).not.toMatch(/<base\b/i);
  });

  it("生成物の中身に、$ などが含まれても壊れない（逐次の表示で、後から届く単位も同じ）", () => {
    const out = prepareDocument("<html><head></head><body><p>$& $1 $$</p></body></html>");
    expect(out.split(`id="${KIT_STYLE_ID}"`)).toHaveLength(2);
    expect(out).toContain("<p>$& $1 $$</p>");
  });

  // 前置きが、本物の <head> の先頭の 2 つの要素になる（タイトルなどに吸収されない）入力。JavaScript は、使わない。
  const hostile: Record<string, string> = {
    "<title> の中の <head>（RCDATA）": '<!doctype html><html><title><head></title><meta http-equiv="x-dns-prefetch-control" content="on"><a href="https://secret.probe.example/">x</a><body><main><section><p>結果</p></section></main></body></html>',
    "<textarea> の中の <head>": '<textarea><head></textarea><meta http-equiv="x-dns-prefetch-control" content="on"><body><p>x</p>',
    "<style> の中の <head>": "<style>/* <head> */</style><body><p>x</p>",
    "<script> の中の <head>": "<script>var a = '<head>';</script><body><p>x</p>",
    "短縮コメント <!--> の後の <head>": '<!--><head><meta http-equiv="x-dns-prefetch-control" content="on"><body><p>x</p>',
    "短縮コメント <!---> の後の <html>": '<!---><html><meta http-equiv="x-dns-prefetch-control" content="on"><body><p>x</p>',
    "<head> より前の <meta>": '<meta http-equiv="x-dns-prefetch-control" content="on"><a href="https://secret.probe.example/">x</a><head><title>t</title></head><body></body>',
    "<xmp> の中の <html>": "<xmp><html></xmp><body><p>x</p>",
    "doctype も <html> も <head> もない": '<meta http-equiv="x-dns-prefetch-control" content="on"><p>x</p>',
    "空": "",
  };

  it.each(Object.entries(hostile))("%s でも、前置きが、<head> の先頭の要素になる（タイトルに吸収されない）", (_name, html) => {
    const doc = parse(html);
    const [first, second] = Array.from(doc.head.children);
    expect(first?.matches(META_OFF)).toBe(true);
    expect(second?.id).toBe(KIT_STYLE_ID);
    expect(doc.querySelectorAll(`style#${KIT_STYLE_ID}`)).toHaveLength(1);
    expect(doc.title).not.toContain(KIT_STYLE_ID);
    // 文書の中で、最初の http-equiv="x-dns-prefetch-control" は、前置きの off（生成物の on より先）
    expect(doc.querySelector('meta[http-equiv="x-dns-prefetch-control"]')?.getAttribute("content")).toBe("off");
  });

  it("生成物の <html> の属性は、足される。重複した <!doctype>・<head> は、無視される", () => {
    const doc = parse('<!doctype html><html lang="ja" class="x"><head><title>題</title></head><body><p>x</p></body></html>');
    expect(doc.documentElement.lang).toBe("ja");
    expect(doc.documentElement.className).toBe("x");
    expect(doc.title).toBe("題");
    expect(doc.querySelectorAll("head")).toHaveLength(1);
    expect(doc.body.textContent).toBe("x");
  });

  it("<!doctype> のない生成物も、標準モードで読まれる（以前は、互換モードになりえた）", () => {
    expect(parse("<p>x</p>").compatMode).toBe("CSS1Compat");
    expect(parse("<!-- c --><p>x</p>").compatMode).toBe("CSS1Compat");
  });

  it("閉じていない <head を大量に並べても、探索をしないので、すぐ終わる（以前は、文字数の 2 乗の時間がかかった）", () => {
    const html = "<head ".repeat(50_000);
    const start = performance.now();
    const out = prepareDocument(html);
    expect(performance.now() - start).toBeLessThan(200);
    expect(out.endsWith(html)).toBe(true);
  });
});

describe("部品集の CSS: 1 画面の図解（#80）", () => {
  const main = `main.${SCREEN_CLASS}`;

  it("main.viz-screen を、画面の縦横いっぱいの段組みにする（従来の最大幅 960 を外す）", () => {
    expect(KIT_CSS).toContain(`${main}{box-sizing:border-box;max-width:none;width:100%;min-height:100vh;`);
    expect(KIT_CSS).toMatch(new RegExp(`${main}\\{[^}]*display:grid`));
  });

  it("12 列の格子で、行の比率は 1.3 : 1。section が 4 個届くまで行も列も変わらない（逐次の表示で主図が動かない。#202）", () => {
    expect(KIT_CSS).toContain("grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:1.3fr 1fr;");
  });

  it("1 つ目の section（見出しと結論）は左の 4 列、2 つ目（主図）は右の 8 列", () => {
    expect(KIT_CSS).toContain(`${main}>section:first-of-type{grid-area:1/1/2/5}`);
    expect(KIT_CSS).toContain(`${main}>section:nth-of-type(2){grid-area:1/5/2/13}`);
  });

  it("下段の区画は、上端の太い罫線（2px、文字と同じ色）で区切る。背景・角丸・影は使わない（#206）", () => {
    expect(KIT_CSS).toContain(`${main}>section:nth-of-type(n+3){grid-column:span 4;padding:8px 0 0;border-top:2px solid var(--text)}`);
    const screen = KIT_CSS.slice(KIT_CSS.indexOf(`${main}{`));
    expect(screen).not.toMatch(/background|border-radius|box-shadow/);
  });

  it("文字の大きさ: 題名 46px・見出し 21px 前後・結論 18px・数値 44px（#206）", () => {
    expect(KIT_CSS).toContain(`${main} h1{font-size:2.875rem;`);
    expect(KIT_CSS).toContain(`${main} h2{font-size:1.3rem;`);
    expect(KIT_CSS).toContain(`${main} .viz-lead{font-size:1.125rem;`);
    expect(KIT_CSS).toMatch(/\.viz-tile>b\{[^}]*font-size:2\.75rem;[^}]*tabular-nums/);
  });

  it("図（SVG）は、段組みの枠の高さに合わせて縮む（従来の最大幅 720 を外す）", () => {
    expect(KIT_CSS).toMatch(new RegExp(`${main} svg\\.viz-fig\\{flex:1 1 0;min-height:120px;[^}]*max-width:none`));
  });

  it("従来の図解（クラスなしの main）の段組みは、変えない", () => {
    expect(KIT_CSS).toContain(`main{max-width:${ARTIFACT_MAX_WIDTH}px`);
  });
});

describe("部品集の CSS: 網点（#206）", () => {
  it("塗る図形（箱・棒・円弧・矢印）に、45 度の格子の点のマスクを重ねる。細い点線（viz-dash）には重ねない", () => {
    const rule = /:is\(\.viz-node,\.viz-bar,\.viz-ring,\.viz-arrow\):not\(\.viz-dash\)\{([^}]*)\}/.exec(KIT_CSS)?.[1] ?? "";
    expect(rule).toContain("--viz-r:calc(var(--viz-cell)*var(--viz-k))");
    expect(rule.match(/radial-gradient\(circle,black var\(--viz-r\)/g)).toHaveLength(2);
    expect(rule).toContain("calc(var(--viz-cell)*1.41421)"); // 点の間隔の √2 倍の正方形に、角と中心の 2 点
    expect(rule).toContain("calc(var(--viz-cell)*.7071) calc(var(--viz-cell)*.7071)/");
    expect(rule.match(/view-box no-clip/g)).toHaveLength(2); // 矢じりを切らない・図の中で点の起点をそろえる
  });

  it("濃さは 5 段階で、番号が大きいほど点が大きい。いちばん濃い段は、点どうしがつながる", () => {
    const sizes = [1, 2, 3, 4, 5].map((n) => Number(new RegExp(`\\.viz-tone-${n}\\{--viz-k:([\\d.]+)\\}`).exec(KIT_CSS)?.[1]));
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(new Set(sizes).size).toBe(5);
    expect(sizes[4]).toBeGreaterThan(0.5);
    expect(sizes[3]).toBeLessThan(0.5);
  });

  it("点の大きさ（--viz-r）を長さとして登録し、描画アニメーションで連続して変えられるようにする", () => {
    expect(KIT_CSS).toContain('@property --viz-r{syntax:"<length>";inherits:false;initial-value:0px}');
  });

  it("図の文字は網点にせず、地の色の台（太い縁取り）を敷く", () => {
    expect(KIT_CSS).toContain('svg text:not([fill="none"]){paint-order:stroke;stroke:var(--bg);stroke-width:7px;stroke-linejoin:round}');
  });

  it("流れの矢印の矢じりは、viewer が置く marker を参照する（補助の点線は、小さい矢じり）", () => {
    expect(KIT_CSS).toMatch(/\.viz-arrow\{[^}]*marker-end:url\(#viz-head\)/);
    expect(KIT_CSS).toMatch(/\.viz-arrow\.viz-dash\{[^}]*marker-end:url\(#viz-head-s\)/);
  });
});

describe("1 画面の題名（#325）", () => {
  it("空白も wbr もない長い語は、途中で折り返して、隣の列にはみ出さない", () => {
    expect(KIT_CSS).toMatch(/main\.viz-screen h1\{[^}]*overflow-wrap:anywhere/);
  });
});
