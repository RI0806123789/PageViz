// リソースヒント・WebRTC による外への通信の備え（hints.ts）。実 Chromium での、実際の通信の有無は、e2e/hints.mjs が確かめる。
// ここでは、取り除きの規則（線形時間・書き込みをまたぐ <link>）と、置き換えが、元の関数に正しく渡すことを確かめる。
import { describe, expect, it } from "vitest";
import { createLinkFilter, disableWebRtc, guardLinkSinks, stripLinkTags } from "./hints";

describe("stripLinkTags", () => {
  it("<link> を取り除き、ほかは、そのまま", () => {
    expect(stripLinkTags('<p>a</p><link rel="preconnect" href="https://e.example"><p>b</p>')).toBe("<p>a</p><p>b</p>");
    expect(stripLinkTags("<p>link</p>")).toBe("<p>link</p>");
    expect(stripLinkTags("")).toBe("");
  });

  it("大文字・改行・自己終了・rel の文字参照など、書き方によらず、すべて取り除く（rel の値では選ばない）", () => {
    expect(stripLinkTags('<LINK rel="prerender" href="x">a')).toBe("a");
    expect(stripLinkTags('<link\n  rel="prerender"\n  href="x"\n>a')).toBe("a");
    expect(stripLinkTags('<link rel=prerender href=x />a')).toBe("a");
    expect(stripLinkTags('<link/rel=prerender href=x>a')).toBe("a");
    expect(stripLinkTags('<link rel="pre&#99;onnect" href="x">a')).toBe("a");
    expect(stripLinkTags('<link rel="a"><link rel="b"><link rel="c">z')).toBe("z");
  });

  it("属性の値の中の > は、タグの終わりとしない（残りを、本文に漏らさない）", () => {
    expect(stripLinkTags('<link rel="prerender" title="a>b" href="x">after')).toBe("after");
    expect(stripLinkTags("<link rel='prerender' title='a>b' href='x'>after")).toBe("after");
  });

  it("<link-element>（カスタム要素）・<linkage> は、対象にしない", () => {
    expect(stripLinkTags("<link-element>x</link-element>")).toBe("<link-element>x</link-element>");
    expect(stripLinkTags("<linkage>x</linkage>")).toBe("<linkage>x</linkage>");
  });

  it("閉じていない <link … は、捨てる（文書の終わりで、ブラウザも捨てる）", () => {
    expect(stripLinkTags('<p>a</p><link rel="prerender" href="x')).toBe("<p>a</p>");
    expect(stripLinkTags("<p>a</p><link rel=x")).toBe("<p>a</p>");
  });

  it("閉じていない <link を、大量に並べても、短い時間で終わる（線形時間。正規表現だと、文字数の 2 乗になる）", () => {
    const evil = "<link ".repeat(100_000); // 60 万文字
    const started = performance.now();
    stripLinkTags(evil);
    const filter = createLinkFilter();
    filter.push(evil);
    expect(performance.now() - started).toBeLessThan(1_500);
  });
});

describe("createLinkFilter（書き込みをまたぐ）", () => {
  it("閉じていない <link を、次の書き込みまで保留し、つなげてから取り除く", () => {
    const filter = createLinkFilter();
    expect(filter.push('<p>a</p><link rel="prerender" href="http://e.example/?')).toBe("<p>a</p>");
    expect(filter.push('secret"><p>b</p>')).toBe("<p>b</p>");
  });

  it("タグの途中の </section> で書き込みが分かれても、取り除く（表示の単位が、属性の値の中で分かれる場合）", () => {
    const filter = createLinkFilter();
    expect(filter.push('<section><link rel=prerender href="http://e/?</section>')).toBe("<section>");
    expect(filter.push('<section>x">続き</section>')).toBe("続き</section>");
  });

  it("名前の途中（<  <l  <li  <lin）で分かれても、つなげて判断する", () => {
    for (const split of [1, 2, 3, 4, 5]) {
      const text = '<link rel="prerender" href="x">after';
      const filter = createLinkFilter();
      const out = filter.push(text.slice(0, split)) + filter.push(text.slice(split));
      expect([split, out]).toEqual([split, "after"]);
    }
  });

  it("<link でなかったとわかれば、保留した分も、そのまま出す", () => {
    const filter = createLinkFilter();
    expect(filter.push("<p>a</p><lin")).toBe("<p>a</p>");
    expect(filter.push("e>b</p>")).toBe("<line>b</p>");
    expect(filter.push("<link")).toBe("");
    expect(filter.push("-element>x")).toBe("<link-element>x");
  });

  it("1 文字ずつ渡しても、一度に渡した結果と、同じになる", () => {
    const text = '<main><link rel="prerender" href="http://e/?a>b"><p>x</p><LINK/rel=preconnect href=//e>y<link-x></main>';
    const filter = createLinkFilter();
    const piecewise = text.split("").map((ch) => filter.push(ch)).join("");
    expect(piecewise).toBe(stripLinkTags(text));
    expect(piecewise).toBe("<main><p>x</p>y<link-x></main>");
  });

  it("保留が、際限なく大きくならない（長すぎる閉じていないタグは、捨てる）", () => {
    const filter = createLinkFilter();
    filter.push('<link rel="x" href="' + "a".repeat(200_000));
    expect(filter.push('">after')).toBe('">after'); // 捨てた後なので、続きは、そのまま出る
  });

  it("reset で、保留を捨てる", () => {
    const filter = createLinkFilter();
    filter.push('<link rel="x" href="');
    filter.reset();
    expect(filter.push("a\">b")).toBe('a">b');
  });
});

// 本物の window のかわりに、プロトタイプが、単なるオブジェクトの、偽の window を渡して、元の関数への、渡し方を確かめる。
function fakeView() {
  const calls: Record<string, unknown[][]> = {};
  const recorder = (name: string) =>
    function (this: unknown, ...args: unknown[]) {
      (calls[name] ??= []).push(args);
      return `${name}-result`;
    };
  const accessor = (name: string) => ({
    get: () => "current",
    set: recorder(name),
    configurable: true,
    enumerable: true,
  });
  const documentProto: Record<string, unknown> = {};
  for (const name of ["createElement", "createElementNS", "write", "writeln"]) documentProto[name] = recorder(name);
  const elementProto: Record<string, unknown> = {};
  for (const name of ["insertAdjacentHTML", "setHTMLUnsafe", "setHTML"]) elementProto[name] = recorder(name);
  Object.defineProperty(elementProto, "innerHTML", accessor("innerHTML"));
  Object.defineProperty(elementProto, "outerHTML", accessor("outerHTML"));
  const shadowProto: Record<string, unknown> = { setHTMLUnsafe: recorder("shadow.setHTMLUnsafe") };
  Object.defineProperty(shadowProto, "innerHTML", accessor("shadow.innerHTML"));
  const view = {
    Document: Object.assign(function () {}, { prototype: documentProto, parseHTMLUnsafe: recorder("parseHTMLUnsafe") }),
    Element: { prototype: elementProto },
    ShadowRoot: { prototype: shadowProto },
    Range: { prototype: { createContextualFragment: recorder("createContextualFragment") } },
    DOMParser: { prototype: { parseFromString: recorder("parseFromString") } },
    CustomElementRegistry: { prototype: { define: recorder("define") } },
    DOMException,
  };
  return { view: view as unknown as Window & typeof globalThis, calls, documentProto, elementProto };
}

type Fn = (...args: unknown[]) => unknown;
const NS_HTML = "http://www.w3.org/1999/xhtml";
const NS_SVG = "http://www.w3.org/2000/svg";
const LINK = '<link rel="prerender" href="http://e.example/?d=1">';

describe("guardLinkSinks（<link> を作る経路を、足される前に塞ぐ）", () => {
  it("createElement・createElementNS: link は、何もしない要素（span）にする。ほかは、そのまま", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const proto = documentProto as { createElement: (...a: unknown[]) => unknown; createElementNS: (...a: unknown[]) => unknown };

    proto.createElement("link");
    proto.createElement("LINK");
    proto.createElement("div", { is: "x" });
    proto.createElementNS(NS_HTML, "link");
    proto.createElementNS(NS_HTML, "html:LINK");
    proto.createElementNS(NS_SVG, "link"); // 別の名前空間は、対象にしない
    proto.createElementNS(NS_HTML, "p");

    expect(calls.createElement).toEqual([["span"], ["span"], ["div", { is: "x" }]]);
    expect(calls.createElementNS).toEqual([[NS_HTML, "span"], [NS_HTML, "span"], [NS_SVG, "link"], [NS_HTML, "p"]]);
  });

  it("customElements.define: extends: link は、拒否する。ほかは、そのまま", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const define = (view.CustomElementRegistry.prototype as unknown as { define: (...a: unknown[]) => unknown }).define;

    expect(() => define("x-a", class {}, { extends: "link" })).toThrow(/拡張できません/);
    expect(() => define("x-b", class {}, { extends: "LINK" })).toThrow();
    expect(() => define("x-c", class {}, { extends: "div" })).not.toThrow();
    expect(() => define("x-d", class {})).not.toThrow();
    expect(calls.define).toHaveLength(2);
  });

  it("innerHTML・outerHTML（書き込み）: <link> を取り除いて渡す。null はそのまま。文字列でない値も、文字列にして調べる", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const target = Object.create(elementProto) as { innerHTML: unknown; outerHTML: unknown };

    target.innerHTML = `<p>a</p>${LINK}`;
    target.innerHTML = null;
    target.innerHTML = { toString: () => `${LINK}<b>x</b>` }; // toString で、すり抜けさせない
    target.outerHTML = `${LINK}<i>y</i>`;

    expect(calls.innerHTML).toEqual([["<p>a</p>"], [null], ["<b>x</b>"]]);
    expect(calls.outerHTML).toEqual([["<i>y</i>"]]);
  });

  it("ShadowRoot の innerHTML・setHTMLUnsafe も、同じ", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const shadow = Object.create(view.ShadowRoot.prototype) as { innerHTML: unknown; setHTMLUnsafe: (h: string) => void };

    shadow.innerHTML = `${LINK}<p>s</p>`;
    shadow.setHTMLUnsafe(`${LINK}<p>t</p>`);

    expect(calls["shadow.innerHTML"]).toEqual([["<p>s</p>"]]);
    expect(calls["shadow.setHTMLUnsafe"]).toEqual([["<p>t</p>"]]);
  });

  it("insertAdjacentHTML・setHTMLUnsafe・setHTML・createContextualFragment・parseFromString・parseHTMLUnsafe: 文字列から <link> を取り除く", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const element = Object.create(elementProto) as { insertAdjacentHTML: Fn; setHTMLUnsafe: Fn; setHTML: Fn };

    element.insertAdjacentHTML("beforeend", `${LINK}<p>1</p>`);
    element.setHTMLUnsafe(`${LINK}<p>2</p>`);
    element.setHTML(`${LINK}<p>3</p>`, { sanitizer: "x" });
    (view.Range.prototype as unknown as { createContextualFragment: Fn }).createContextualFragment(`${LINK}<p>4</p>`);
    (view.DOMParser.prototype as unknown as { parseFromString: Fn }).parseFromString(`${LINK}<p>5</p>`, "text/html");
    (view.Document as unknown as { parseHTMLUnsafe: Fn }).parseHTMLUnsafe(`${LINK}<p>6</p>`);

    expect(calls.insertAdjacentHTML).toEqual([["beforeend", "<p>1</p>"]]);
    expect(calls.setHTMLUnsafe).toEqual([["<p>2</p>"]]);
    expect(calls.setHTML).toEqual([["<p>3</p>", { sanitizer: "x" }]]);
    expect(calls.createContextualFragment).toEqual([["<p>4</p>"]]);
    expect(calls.parseFromString).toEqual([["<p>5</p>", "text/html"]]);
    expect(calls.parseHTMLUnsafe).toEqual([["<p>6</p>"]]);
  });

  it("document.write・writeln: 引数をつなげて、<link> を取り除く（書き込みをまたぐ分も）", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const doc = documentProto as { write: Fn; writeln: Fn };

    doc.write("<p>a</p>", "<link rel=prerender href=x>", "<p>b</p>");
    doc.writeln('<link rel="prerender" href="http://e/?');
    doc.write('d=1"><p>c</p>');

    expect(calls.write).toEqual([["<p>a</p><p>b</p>"], ["<p>c</p>"]]);
    expect(calls.writeln).toEqual([[""]]);
  });

  it("置き換えは、変更できない（生成物が、元に戻せない）", () => {
    const { view, documentProto, elementProto } = fakeView();
    guardLinkSinks(view);

    expect(() => {
      (documentProto as Record<string, unknown>).createElement = () => null;
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(documentProto, "createElement", { value: () => null })).toThrow(TypeError);
    expect(() => Object.defineProperty(elementProto, "innerHTML", { value: "x" })).toThrow(TypeError);
  });

  it("window にない API（古いブラウザ）は、飛ばす", () => {
    expect(() => guardLinkSinks({} as unknown as Window & typeof globalThis)).not.toThrow();
  });
});

describe("disableWebRtc", () => {
  it("RTCPeerConnection を、使えなくし、後から、復元できない", () => {
    const view = { RTCPeerConnection: class {}, webkitRTCPeerConnection: class {} } as unknown as Window;

    disableWebRtc(view);

    const record = view as unknown as Record<string, unknown>;
    expect(record.RTCPeerConnection).toBeUndefined();
    expect(record.webkitRTCPeerConnection).toBeUndefined();
    expect(() => {
      record.RTCPeerConnection = class {};
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(view, "RTCPeerConnection", { value: class {} })).toThrow(TypeError);
  });

  it("もともと、ないブラウザでも、例外にしない", () => {
    expect(() => disableWebRtc({} as Window)).not.toThrow();
  });
});
