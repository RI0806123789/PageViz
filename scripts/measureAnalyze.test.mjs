// scripts/measureAnalyze.mjs（計測の集計。#51）。Chromium を動かす手順は、measure.mjs と CI の `measure --mock --check` が確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSseEvents } from "../src/background/sse";
import { WCAG_AA, composite, contrastOf } from "../src/shared/contrast";
import {
  collectArtifactInPage,
  collectTextColorsInPage,
  colorUsage,
  forbiddenColorSpecs,
  formatAverage,
  median,
  outputFilePrefix,
  parseResponse,
  round,
  styleChars,
  summarizeContrast,
  summarizeLog,
  summarizeTextPx,
} from "./measureAnalyze.mjs";

const sse = (...events) => events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("");
const chunk = (text, extra = {}) => ({ candidates: [{ content: { parts: [{ text }] }, ...extra }] });

describe("parseResponse（応答の本文の解釈）", () => {
  it("SSE: 本文をつなぎ、最後の finishReason を取り出す", () => {
    const raw = sse(chunk("<p>あ"), chunk("い</p>", { finishReason: "STOP" }));
    expect(parseResponse(raw, "text/event-stream", flushSseEvents)).toEqual({
      text: "<p>あい</p>",
      finishReason: "STOP",
      events: 2,
      unexpected: 0,
    });
  });

  it("思考パート（thought: true）は、本文に含めない", () => {
    const raw = sse({ candidates: [{ content: { parts: [{ text: "考え中", thought: true }, { text: "本文" }] } }] });
    expect(parseResponse(raw, "text/event-stream", flushSseEvents).text).toBe("本文");
  });

  it("想定外の形（candidates も finishReason もない）のイベントと、壊れた JSON を、数える", () => {
    const raw = `${sse({ foo: 1 }, chunk("x"))}data: {broken\r\n\r\n`;
    const result = parseResponse(raw, "text/event-stream", flushSseEvents);
    expect(result.text).toBe("x");
    expect(result.events).toBe(3);
    expect(result.unexpected).toBe(2);
  });

  it("本文のない最後のイベント（finishReason だけ）は、想定外に数えない", () => {
    const raw = sse(chunk("x"), { candidates: [{ finishReason: "MAX_TOKENS" }] });
    const result = parseResponse(raw, "text/event-stream", flushSseEvents);
    expect(result).toMatchObject({ finishReason: "MAX_TOKENS", unexpected: 0 });
  });

  it("SSE でない応答（1 つの JSON・配列）も、チャンクとして読む", () => {
    const single = parseResponse(JSON.stringify(chunk("全体", { finishReason: "STOP" })), "application/json", flushSseEvents);
    expect(single).toMatchObject({ text: "全体", finishReason: "STOP", events: 1, unexpected: 0 });

    const array = parseResponse(JSON.stringify([chunk("a"), chunk("b")]), "application/json", flushSseEvents);
    expect(array).toMatchObject({ text: "ab", events: 2 });
  });

  it("SSE でない応答が、空・壊れた JSON でも、落ちない", () => {
    expect(parseResponse("  ", "application/json", flushSseEvents)).toEqual({
      text: "",
      finishReason: null,
      events: 0,
      unexpected: 0,
    });
    expect(parseResponse("{broken", "application/json", flushSseEvents)).toMatchObject({ events: 1, unexpected: 1 });
  });
});

describe("colorUsage（色の使い方）", () => {
  const palette = {
    roles: ["primary", "accent"],
    paletteValues: new Set(["#1d4ed8", "#d42020"]),
  };

  it("変数（var(--役割)）と、部品集の tone のクラス（viz-役割）の使用を数える", () => {
    const html = `<style>.a{color:var(--primary)}.b{fill:var(--primary)}</style><p class="viz-accent viz-primary">x</p><span class="viz-accented"></span>`;
    const result = colorUsage(html, palette);
    expect(result.vars).toEqual({ primary: 2, accent: 0 });
    expect(result.toneClasses).toEqual({ primary: 1, accent: 1 }); // viz-accented は、別のクラス（語の境界）
  });

  it("パレットにある色は、数えない。ない色の値だけを（小文字にそろえて）一覧にする", () => {
    const html = `<style>.a{color:#1D4ED8;background:#FF00AA}</style><svg fill="#d42020" stroke="rgb(1, 2, 3)"></svg>`;
    expect(colorUsage(html, palette).outsidePalette.sort((a, b) => a.localeCompare(b))).toEqual(["#ff00aa", "rgb(1, 2, 3)"]);
  });

  it("color-mix の中の var() で色の値を切らない", () => {
    const mix = "color-mix(in srgb, var(--accent) 20%, transparent)";
    expect(colorUsage(`<div style="color:${mix}"></div>`, palette).outsidePalette).toEqual([mix]);
  });

  it("フォールバック付きの変数を数え、名前の前方一致は除く", () => {
    const html = `<style>.a{color:var(--accent, #d91c1c);fill:var(--primary , var(--accent-dark))}</style>`;
    expect(colorUsage(html, palette).vars).toEqual({ primary: 1, accent: 1 });
  });

  it("本文中の「#123」や、コメント・url() の中は、色として数えない", () => {
    const html = `<p>項目 #123 と #cafe</p><style>/* #abcdef */ .a{background:url(#ffffff)}</style>`;
    expect(colorUsage(html, palette).outsidePalette).toEqual([]);
  });

  it("style 属性・色の属性（fill など）の中の色を、拾う", () => {
    const html = `<div style="color:#111111"></div><rect fill='#222222'/><g stroke=#333333></g>`;
    expect(colorUsage(html, palette).outsidePalette.sort((a, b) => a.localeCompare(b))).toEqual(["#111111", "#222222", "#333333"]);
  });
});

it("平均は実測の 0 を含め、欠測を除き、全て欠測なら - を表示する", () => {
  expect(formatAverage([null, 0, 11], "ms")).toBe("6 ms");
  expect(formatAverage([null, null], "ms")).toBe("-");
});

describe("styleChars・median・round", () => {
  it("styleChars: <style> の中の文字数の合計", () => {
    expect(styleChars("<style>abc</style><p>x</p><style media='x'>de</style>")).toBe(5);
    expect(styleChars("<p>なし</p>")).toBe(0);
  });

  it("median: 奇数は中央、偶数は中央 2 つの平均、空は null。元の配列を変えない", () => {
    const values = [3, 1, 2];
    expect(median(values)).toBe(2);
    expect(values).toEqual([3, 1, 2]);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("round: 小数の桁数を指定して丸める。null は null", () => {
    expect(round(1.26)).toBe(1.3);
    expect(round(1.26, 0)).toBe(1);
    expect(round(null)).toBeNull();
  });
});

describe("summarizeTextPx", () => {
  it("最小・中央値・最大・個数にまとめる", () => {
    expect(summarizeTextPx([18, 12, 15.04, 14.96])).toEqual({ min: 12, median: 15, max: 18, count: 4 });
  });

  it("文字が 1 つもなければ、個数 0 で、値は null", () => {
    expect(summarizeTextPx([])).toEqual({ min: null, median: null, max: null, count: 0 });
  });
});

describe("summarizeLog（記録から、表示の方式と時間）", () => {
  const log = (...entries) => entries.map(([ev, t]) => ({ ev, t }));

  it("逐次: 単位の数と、最初の表示までの時間（RENDER_START）", () => {
    const result = summarizeLog(
      log(["start", 1000], ["first-byte", 1200], ["RENDER_START", 1300], ["RENDER_CHUNK", 1400], ["RENDER_CHUNK", 1500], ["RENDER_END", 1600], ["body-end", 1550], ["done", 2000]),
      true,
    );
    expect(result).toEqual({
      mode: "逐次",
      units: 3,
      ms: { firstByte: 200, firstDisplay: 300, generateEnd: 550, done: 1000 },
    });
  });

  it("一括: RENDER の時刻が、最初の表示", () => {
    const result = summarizeLog(log(["start", 0], ["RENDER", 900], ["done", 1000]), true);
    expect(result).toMatchObject({ mode: "一括", units: 0, ms: { firstDisplay: 900, done: 1000, firstByte: null } });
  });

  it("開始時刻がなければ、各イベントがあっても経過時間は null", () => {
    const result = summarizeLog(log(["first-byte", 1], ["RENDER", 2], ["body-end", 3], ["done", 4]), true);
    expect(result.ms).toEqual({ firstByte: null, firstDisplay: null, generateEnd: null, done: null });
  });

  it("表示の送信がなければ「表示なし」", () => {
    expect(summarizeLog(log(["start", 0], ["done", 10]), true).mode).toBe("表示なし");
  });

  it("送信を記録できなかったとき（sendHooked: false）は、方式と最初の表示を出さない", () => {
    const result = summarizeLog(log(["start", 0], ["RENDER_START", 5], ["done", 10]), false);
    expect(result.mode).toBeNull();
    expect(result.ms.firstDisplay).toBeNull();
    expect(result.ms.done).toBe(10);
  });
});

describe("outputFilePrefix", () => {
  it("URL の連番（2 桁）と、ホスト・パスから作った名前", () => {
    expect(outputFilePrefix("https://example.com/a/b?q=1", 0)).toBe("01-example.com_a_b_q_1");
    expect(outputFilePrefix("https://example.com/a/b?q=1", 11)).toBe("12-example.com_a_b_q_1");
  });

  it("同じ URL でも、連番が違えば、別の名前（衝突しない）", () => {
    expect(outputFilePrefix("https://example.com/", 0)).not.toBe(outputFilePrefix("https://example.com/", 1));
  });

  it("長い URL は、60 文字で切る。ファイル名に使えない文字は _ にする", () => {
    const prefix = outputFilePrefix(`https://example.com/${"a".repeat(200)}`, 0);
    expect(prefix).toBe(`01-${"example.com_".concat("a".repeat(48))}`);
    expect(outputFilePrefix("http://127.0.0.1:8080/日本語", 2)).toMatch(/^03-127\.0\.0\.1_8080_/);
  });
});

describe("collectArtifactInPage（viewer の中の集計）", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.head.innerHTML = "";
  });

  it.each([[2, 0], [0, -2]])("回転した SVG の文字倍率 c=%i d=%i", (c, d) => {
    document.body.innerHTML = '<svg><text style="font-size:12px">題</text></svg>';
    document.querySelector("text").getScreenCTM = () => ({ c, d });
    expect(collectArtifactInPage().svgTextPx).toEqual([24]);
  });

  it("部品集の使い方・SVG・表・描画の後に残った印を数える", () => {
    document.head.innerHTML = `<style id="viz-kit"></style>`;
    document.body.innerHTML = `
      <section>
        <svg class="viz-fig" viewBox="0 0 720 100"><text>項目</text><text> </text><rect/></svg>
        <svg viewBox="0 0 720 100"><text>別</text></svg>
        <table><tr><td>1</td></tr><tr><td>2</td></tr></table>
        <div class="viz-tile"></div><div class="viz-tile"></div><span class="viz-badge"></span>
        <i class="viz-icon" data-icon="check"></i>
        <p class="pv-pop">残り</p>
      </section>
      <section><h1>題</h1></section>`;
    const result = collectArtifactInPage();
    expect(result.sections).toBe(2);
    expect(result.svgs).toBe(2);
    expect(result.svgElements).toEqual([3, 1]);
    expect(result.tables).toBe(1);
    expect(result.tableRows).toEqual([2]);
    expect(result.svgTextPx).toHaveLength(2); // 空白だけの <text> は数えない
    expect(result.kit).toMatchObject({ injected: true, tiles: 2, badges: 1, icons: 1, figures: 1, svgWithoutFig: 1 });
    expect(result.leftoverPvClasses).toBe(1);
    expect(result.hiddenAfterDraw).toBe(0);
  });

  it("描画の後も opacity: 0 のまま残った要素を数える", () => {
    document.body.innerHTML = `<p style="opacity: 0">隠れた</p><p>見える</p><li style="opacity:0"></li>`;
    expect(collectArtifactInPage().hiddenAfterDraw).toBe(2);
  });

  it("部品集が入っていなければ、injected: false", () => {
    expect(collectArtifactInPage().kit.injected).toBe(false);
  });
});

describe("forbiddenColorSpecs（指示に反した色の指定。#286）", () => {
  it("色の属性を数える（none・currentColor・url() と、色でない stroke-width などは除く）", () => {
    const html = `<svg><text fill="#fff">a</text><rect stroke='red' fill="none"/><path fill=url(#g) stroke="currentColor"/><g color=blue></g><line stroke-width="2" stroke-dasharray="4"/></svg>`;
    expect(forbiddenColorSpecs(html).attributes).toBe(3);
  });

  it("style 属性の color・fill・stroke の指定を数える（変数の指定や、背景は数えない）", () => {
    const html = `<p style="color: #fff">a</p><text style="font-weight:700;fill:var(--accent)">b</text><span style="--v:4"></span><div style="background-color:#000"></div>`;
    expect(forbiddenColorSpecs(html).inline).toBe(2);
  });

  it("地の色（--bg）や白の文字の指定を数える（<style> と style 属性の color、<text>・<tspan> の fill）", () => {
    const html = `<style>.a{color:var(--bg)}.b{background-color:#fff;border-color:white}</style><p style="color:white">x</p><text fill="var(--bg)">y</text><tspan style="fill:#FFFFFF">z</tspan><rect fill="var(--bg)"/>`;
    expect(forbiddenColorSpecs(html).reversed).toBe(4);
  });

  it("本文の中の語は、数えない", () => {
    expect(forbiddenColorSpecs(`<p class="viz-accent">color: white と fill="#fff" の説明</p>`)).toEqual({ attributes: 0, inline: 0, reversed: 0 });
  });
});

describe("summarizeContrast（地との比が 4.5:1 に届かない文字。#286）", () => {
  const gray = (v, a = 1) => [v, v, v, a];

  it("後ろの色を下から重ね、文字の色（透明度も）を重ねて、比を測る。グラデーションの上は、確かめない", () => {
    const samples = [
      { name: "読める", fg: gray(0), layers: [gray(255)], gradient: false },
      { name: "白地に白", fg: gray(255), layers: [gray(255)], gradient: false },
      { name: "半透明の地の上の白", fg: gray(255), layers: [gray(255), gray(0, 0.5)], gradient: false },
      { name: "薄い黒", fg: gray(0, 0.2), layers: [gray(255)], gradient: false },
      { name: "グラデーション", fg: gray(255), layers: [gray(255)], gradient: true },
    ];
    const result = summarizeContrast(samples, { WCAG_AA, composite, contrastOf });
    expect(result).toMatchObject({ checked: 4, unverified: 1, low: 3 });
    expect(result.worst[0]).toEqual({ name: "白地に白", ratio: 1 });
  });
});

describe("collectTextColorsInPage（viewer の中の、文字の色と後ろの色。#286）", () => {
  // jsdom には canvas がないので、色の解釈だけをする代わりを置く。
  const parse = (color) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(color);
    if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(255);
    const rgb = /^rgba?\(([^)]*)\)$/.exec(color);
    if (!rgb) return [0, 0, 0, 0];
    const [r, g, b, a = 1] = rgb[1].split(",").map(Number);
    return [r, g, b, a * 255];
  };
  beforeEach(() => {
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() {
        let style = "";
        return {
          set fillStyle(value) { style = value; },
          clearRect() {},
          fillRect() {},
          getImageData: () => ({ data: parse(style) }),
        };
      }
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("直接の文字を持つ要素ごとに、文字の色と、後ろに重なる色（下から）を集める。空白だけと、読み上げ用は除く", () => {
    document.body.innerHTML = `<p id="a" style="color: rgb(1, 2, 3)">文字</p><div style="background-color: rgb(9, 9, 9)"><span id="b" class="x y" style="color: rgb(4, 5, 6)">x</span></div><span class="viz-yes">あり</span><p>   </p>`;
    const samples = collectTextColorsInPage();
    expect(samples.map((s) => s.name)).toEqual(["p#a", "span#b.x.y"]);
    expect(samples[0].fg).toEqual([1, 2, 3, 1]);
    expect(samples[1].layers).toEqual([[255, 255, 255, 1], [9, 9, 9, 1]]);
  });

  it("SVG の文字は、塗りの色と、台（paint-order が stroke の stroke）の色を集める。<text> の外の文字は除く", () => {
    document.body.innerHTML = `<svg><text id="t" style="fill: rgb(4, 5, 6); stroke: rgb(7, 8, 9); stroke-width: 7px; paint-order: stroke">x</text><g>迷子</g></svg>`;
    const samples = collectTextColorsInPage();
    expect(samples).toEqual([{ name: "text#t", fg: [4, 5, 6, 1], layers: [[7, 8, 9, 1]], gradient: false }]);
  });
});

it("大文字混じりの SSE も読む", () => {
  expect(parseResponse(sse(chunk("本文")), "Text/Event-Stream; charset=utf-8", flushSseEvents).text).toBe("本文");
});
