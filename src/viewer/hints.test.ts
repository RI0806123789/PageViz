// リソースヒント・WebRTC による外への通信の備え（hints.ts）。実 Chromium での、実際の通信の有無は、e2e/hints.mjs が確かめる。
// ここでは、取り除きの規則（線形時間・書き込みをまたぐ <link>・取り除いた後の連結）と、置き換えが、元の関数に正しく
// 渡すこと、生成物による組み込みの差し替え・値の二度読みで、迂回されないことを確かめる。
//
// lint の例外: unbound-method。生成物の手口を再現するため、組み込みのメソッドを、退避して差し替え、元に戻す（それが目的）。
/* oxlint-disable typescript/unbound-method */
import { describe, expect, it } from "vitest";
import {
  createLinkFilter,
  disableWebRtc,
  filterWrite,
  guardLinkSinks,
  isLinkName,
  resetWrites,
  setDocumentWritable,
  stripLinkTags,
} from "./hints";

// 取り除いた場所には、空白を 1 つ置く（< の直後が空白なら、タグにならない）。
const GAP = " ";

// HTML として解釈したときに、<link> 要素ができるか（jsdom の HTML パーサー。仕様どおりの解釈）。
const linksIn = (html: string): number => new DOMParser().parseFromString(html, "text/html").querySelectorAll("link").length;

describe("stripLinkTags", () => {
  it("<link> を取り除き、ほかは、そのまま", () => {
    expect(stripLinkTags('<p>a</p><link rel="preconnect" href="https://e.example"><p>b</p>')).toBe(`<p>a</p>${GAP}<p>b</p>`);
    expect(stripLinkTags("<p>link</p>")).toBe("<p>link</p>");
    expect(stripLinkTags("")).toBe("");
  });

  it("大文字・改行・自己終了・rel の文字参照など、書き方によらず、すべて取り除く（rel の値では選ばない）", () => {
    expect(stripLinkTags('<LINK rel="prerender" href="x">a')).toBe(`${GAP}a`);
    expect(stripLinkTags('<link\n  rel="prerender"\n  href="x"\n>a')).toBe(`${GAP}a`);
    expect(stripLinkTags('<link rel=prerender href=x />a')).toBe(`${GAP}a`);
    expect(stripLinkTags('<link/rel=prerender href=x>a')).toBe(`${GAP}a`);
    expect(stripLinkTags('<link rel="pre&#99;onnect" href="x">a')).toBe(`${GAP}a`);
    expect(stripLinkTags('<link rel="a"><link rel="b"><link rel="c">z')).toBe(`${GAP}${GAP}${GAP}z`);
  });

  it("属性の値の中の > は、タグの終わりとしない（残りを、本文に漏らさない）", () => {
    expect(stripLinkTags('<link rel="prerender" title="a>b" href="x">after')).toBe(`${GAP}after`);
    expect(stripLinkTags("<link rel='prerender' title='a>b' href='x'>after")).toBe(`${GAP}after`);
  });

  it("<link-element>（カスタム要素）・<linkage>・<link:x> は、対象にしない", () => {
    expect(stripLinkTags("<link-element>x</link-element>")).toBe("<link-element>x</link-element>");
    expect(stripLinkTags("<linkage>x</linkage>")).toBe("<linkage>x</linkage>");
    expect(stripLinkTags("<link:x>y</link:x>")).toBe("<link:x>y</link:x>");
  });

  it("接頭辞つきの <h:link>（XML の断片の解釈で、XHTML の link になる）も、取り除く", () => {
    expect(stripLinkTags('<h:link xmlns:h="http://www.w3.org/1999/xhtml" rel="prerender" href="x"/>a')).toBe(`${GAP}a`);
    expect(stripLinkTags("<a:b:LINK/>a")).toBe(`${GAP}a`);
  });

  it("閉じていない <link …・書きかけのタグは、捨てる（文書の終わりで、ブラウザも捨てる）", () => {
    expect(stripLinkTags('<p>a</p><link rel="prerender" href="x')).toBe("<p>a</p>");
    expect(stripLinkTags("<p>a</p><link rel=x")).toBe("<p>a</p>");
    expect(stripLinkTags("<p>a</p><lin")).toBe("<p>a</p>");
  });

  // #40: 取り除いた後に、つながってできる <link>。以前の実装（<link …> を消して、元の文字列の続きから走査を再開する）
  // では、消した後の文字列に、新しい <link rel="prerender"> ができた。
  const naiveStrip = (html: string): string => html.replace(/<link\b[^>]*>/gi, "");
  it.each([
    '<<link>link rel="prerender" href="http://x/?d=2">',
    '<<link rel=a>link rel="prerender" href="http://x/?d=3">',
    '<l<link>ink rel="prerender" href="http://x/?d=6">',
    '<li<link>nk rel="prerender" href="http://x/?d=7">',
    '<lin<link>k rel="prerender" href="http://x/?d=8">',
    '<<<link>link>link rel="prerender" href="http://x/?d=9">',
  ])("取り除いた後に、<link> ができない（#40）: %s", (input) => {
    expect(linksIn(naiveStrip(input))).toBeGreaterThan(0); // 対照: 素朴な取り除きの結果は、<link> を作る
    const out = stripLinkTags(input);
    expect(linksIn(out)).toBe(0);
    expect(out).not.toMatch(/<\s*link/i);
  });

  it("<<link>…・<l<link>ink… は、最初の < から取り除く（タグ名の途中の < は、タグ名の一部）", () => {
    expect(stripLinkTags('<<link>link rel="prerender" href="x">')).toBe(`${GAP}link rel="prerender" href="x">`);
    expect(stripLinkTags('<l<link>ink rel="prerender" href="x">')).toBe(`${GAP}ink rel="prerender" href="x">`);
    expect(stripLinkTags("<scr<link>ipt>")).toBe(`${GAP}ipt>`);
  });

  it("閉じていない <link や、<<<<link>link>… を、大量に並べても、短い時間で終わる（線形時間）", () => {
    const evils = ["<link ".repeat(100_000), "<".repeat(300_000), "<<link>".repeat(50_000) + "link>".repeat(50_000), "<a".repeat(200_000)];
    const started = performance.now();
    for (const evil of evils) {
      stripLinkTags(evil);
      createLinkFilter().push(evil);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  // jsdom の解釈は遅いので、link を含まない出力（<link> になりえない）は、解釈を省く。全体の実行の負荷でも、
  // 時間切れにならないよう、上限を長めにする。
  const linksInIfAny = (html: string): number => (/link/i.test(html) ? linksIn(html) : 0);
  it("乱択の入力でも、出力を HTML として解釈して、<link> ができない（一括・分割のどちらでも）", { timeout: 30_000 }, () => {
    const alphabet = ["<", "<", "l", "i", "n", "k", "L", "K", ">", " ", "/", ":", "h", '"', "'", "=", "r", "a", "<link", "link>", "<l"];
    let seed = 12345;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 1500; round += 1) {
      const length = 1 + random(24);
      let text = "";
      for (let i = 0; i < length; i += 1) text += alphabet[random(alphabet.length)];
      const whole = stripLinkTags(text);
      expect([text, linksInIfAny(whole)]).toEqual([text, 0]);
      // 分割: 任意の位置で 2 つに分けて渡し、つないだ出力（ブラウザに書き込まれる文字列）を調べる
      const split = random(text.length + 1);
      const filter = createLinkFilter();
      const piecewise = filter.push(text.slice(0, split)) + filter.push(text.slice(split));
      expect([text, split, linksInIfAny(piecewise)]).toEqual([text, split, 0]);
    }
  });

  it("生成物が、組み込み（String.prototype・RegExp.prototype・Function.prototype.call）を差し替えても、取り除きは効く", () => {
    const LINK_TAG = '<link rel="prerender" href="http://e.example/?d=1">';
    const saved = {
      indexOf: String.prototype.indexOf,
      slice: String.prototype.slice,
      charCodeAt: String.prototype.charCodeAt,
      toLowerCase: String.prototype.toLowerCase,
      test: RegExp.prototype.test,
      call: Function.prototype.call,
      apply: Function.prototype.apply,
    };
    let out = "";
    let linkName = false;
    try {
      String.prototype.indexOf = () => -1;
      String.prototype.slice = () => LINK_TAG;
      String.prototype.charCodeAt = () => 0;
      String.prototype.toLowerCase = () => "nope";
      RegExp.prototype.test = () => true;
      Function.prototype.call = () => LINK_TAG;
      Function.prototype.apply = () => LINK_TAG;
      out = stripLinkTags(`<p>a</p>${LINK_TAG}<p>b</p>`);
      linkName = isLinkName("LINK");
    } finally {
      Object.assign(String.prototype, { indexOf: saved.indexOf, slice: saved.slice, charCodeAt: saved.charCodeAt, toLowerCase: saved.toLowerCase });
      RegExp.prototype.test = saved.test;
      Function.prototype.call = saved.call;
      Function.prototype.apply = saved.apply;
    }
    expect(out).toBe(`<p>a</p>${GAP}<p>b</p>`);
    expect(linkName).toBe(true);
  });
});

describe("#50: <script>・<style> の中の比較式・末尾の不等号・書き込み元ごとのフィルター", () => {
  it("<script> の中の比較式 a<link && b>0 は、構文を壊さず、<link> にもならない", () => {
    const html = "<script>if (a<link && b>0) { x = 1; }</script><p>after</p>";
    const out = stripLinkTags(html);
    expect(out).toBe("<script>if (a</**/link && b>0) { x = 1; }</script><p>after</p>");
    expect(linksIn(out)).toBe(0);
    // JavaScript として、/**/ を挟んでも、同じ式（構文エラーにならない）
    const code = out.slice("<script>".length, out.indexOf("</script>"));
    // 構文として読めることと、実行結果を確かめるのが目的なので、Function を使う（lint の例外は、この 2 行だけ）。
    // oxlint-disable-next-line typescript/no-implied-eval
    expect(() => new Function("a", "b", "link", code)).not.toThrow();
    // oxlint-disable-next-line typescript/no-implied-eval
    expect(new Function("a", "b", "link", `${code}; return x;`)(1, 1, 5)).toBe(1);
  });

  it("<style> の中も同じ。外に出たら、取り除く", () => {
    const out = stripLinkTags('<style>a<link rel=x>b</style><link rel="prerender" href="x">c');
    expect(out).toBe(`<style>a</**/link rel=x>b</style>${GAP}c`);
  });

  it("<script> の外では、従来どおり取り除く（終了タグの後・大文字）", () => {
    expect(stripLinkTags("<SCRIPT>1</SCRIPT><link rel=x>a")).toBe(`<SCRIPT>1</SCRIPT>${GAP}a`);
  });

  it("<script> の中でも、<link> は作れない（引用符の中の <link を含め、すべて挟む）", () => {
    for (const input of [
      '<script>s="<link rel=prerender href=//e/?d=1>"</script>',
      '<script><link a=">"><link rel=prerender href=//e/?d=2>">"</script>',
      '<script><<link>link rel=prerender href=//e/?d=3></script>',
      '<script></script ><link rel=prerender href=//e/?d=4>',
    ]) {
      expect([input, linksIn(stripLinkTags(input))]).toEqual([input, 0]);
    }
  });

  it("分割して渡しても同じ（<script> の出入りも、書き込みをまたぐ）", () => {
    const text = "<script>if (a<link && b>0) {}</script><link rel=x>z";
    const whole = stripLinkTags(text);
    for (let split = 0; split <= text.length; split += 1) {
      const filter = createLinkFilter();
      expect([split, filter.push(text.slice(0, split)) + filter.push(text.slice(split))]).toEqual([split, whole]);
    }
  });

  it("末尾の x<10・<50% は、欠けずに出る（< の直後が英字などでなければ、待たない）", () => {
    expect(stripLinkTags("条件: x<10")).toBe("条件: x<10");
    expect(stripLinkTags("比率 <50%")).toBe("比率 <50%");
    expect(stripLinkTags("a<")).toBe("a<");
    expect(stripLinkTags("a < b")).toBe("a < b");
    const filter = createLinkFilter();
    expect(filter.push("条件: x<10")).toBe("条件: x<10");
    expect(filter.push("<l")).toBe("");
    expect(filter.push("ink rel=x>y")).toBe(`${GAP}y`);
  });

  it("生成物の document.write の保留は、viewer の書き込みに、巻き込まれない", () => {
    resetWrites();
    setDocumentWritable(true);
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    (documentProto as { write: (...a: unknown[]) => unknown }).write("<p>a</p><lin"); // 保留される
    expect(filterWrite("k>x</p>")).toBe("k>x</p>"); // viewer の書き込みには、混ざらない
    expect(calls.write).toEqual([["<p>a</p>"]]);
    resetWrites();
    setDocumentWritable(false);
  });

  it("線形時間（<script> の中に、<link を大量に並べても）", () => {
    const started = performance.now();
    stripLinkTags("<script>" + "<<link>".repeat(100_000));
    stripLinkTags("<script>" + "<".repeat(300_000) + "link>");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("createLinkFilter（書き込みをまたぐ）", () => {
  it("閉じていない <link を、次の書き込みまで保留し、つなげてから取り除く", () => {
    const filter = createLinkFilter();
    expect(filter.push('<p>a</p><link rel="prerender" href="http://e.example/?')).toBe("<p>a</p>");
    expect(filter.push('secret"><p>b</p>')).toBe(`${GAP}<p>b</p>`);
  });

  it("タグの途中の </section> で書き込みが分かれても、取り除く（表示の単位が、属性の値の中で分かれる場合）", () => {
    const filter = createLinkFilter();
    expect(filter.push('<section><link rel=prerender href="http://e/?</section>')).toBe("<section>");
    expect(filter.push('<section>x">続き</section>')).toBe(`${GAP}続き</section>`);
  });

  it("名前の途中（<  <l  <li  <lin）で分かれても、つなげて判断する", () => {
    for (const split of [1, 2, 3, 4, 5]) {
      const text = '<link rel="prerender" href="x">after';
      const filter = createLinkFilter();
      const out = filter.push(text.slice(0, split)) + filter.push(text.slice(split));
      expect([split, out]).toEqual([split, `${GAP}after`]);
    }
  });

  it("#40: < と <link>link … を、別々の書き込みにしても、<link> ができない", () => {
    const filter = createLinkFilter();
    const out = filter.push("<") + filter.push('<link>link rel=prerender href=http://x/?d=5>');
    expect(linksIn(out)).toBe(0);
    expect(out).toBe(`${GAP}link rel=prerender href=http://x/?d=5>`);
  });

  it("<link でなかったとわかれば、保留した分も、そのまま出す", () => {
    const filter = createLinkFilter();
    expect(filter.push("<p>a</p><lin")).toBe("<p>a</p>");
    expect(filter.push("e>b</p>")).toBe("<line>b</p>");
    expect(filter.push("<link")).toBe("");
    expect(filter.push("-element>x")).toBe("<link-element>x");
    expect(filter.push("<p")).toBe("");
    expect(filter.push(">y")).toBe("<p>y");
  });

  it("1 文字ずつ渡しても、一度に渡した結果と、同じになる", () => {
    const text = '<main><link rel="prerender" href="http://e/?a>b"><p>x</p><LINK/rel=preconnect href=//e>y<link-x><q<link>ink></main>';
    const filter = createLinkFilter();
    const piecewise = text.split("").map((ch) => filter.push(ch)).join("");
    expect(piecewise).toBe(stripLinkTags(text));
    expect(piecewise).toBe(`<main>${GAP}<p>x</p>${GAP}y<link-x>${GAP}ink></main>`);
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

describe("isLinkName", () => {
  it("接頭辞を除いた名前が link か（ASCII の大文字・小文字を区別しない）", () => {
    expect(["link", "LINK", "Link", "html:link", "h:LINK", "a:b:link"].map(isLinkName)).toEqual([true, true, true, true, true, true]);
    expect(["links", "link-x", "xlink", "link:x", "linK", "", "span"].map(isLinkName)).toEqual([false, false, false, false, false, false, false]);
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
  for (const name of ["createElement", "createElementNS", "write", "writeln", "execCommand", "open", "close"]) documentProto[name] = recorder(name);
  const elementProto: Record<string, unknown> = {};
  for (const name of [
    "insertAdjacentHTML",
    "setHTMLUnsafe",
    "setHTML",
    "appendHTMLUnsafe",
    "beforeHTMLUnsafe",
    "replaceWithHTMLUnsafe",
    "getHTML",
    "streamAppendHTMLUnsafe",
    "streamHTML",
    "futureMagicHTML",
  ]) {
    elementProto[name] = recorder(name);
  }
  Object.defineProperty(elementProto, "innerHTML", accessor("innerHTML"));
  Object.defineProperty(elementProto, "outerHTML", accessor("outerHTML"));
  const shadowProto: Record<string, unknown> = { setHTMLUnsafe: recorder("shadow.setHTMLUnsafe") };
  Object.defineProperty(shadowProto, "innerHTML", accessor("shadow.innerHTML"));
  const view = {
    Document: Object.assign(function () {}, {
      prototype: documentProto,
      parseHTMLUnsafe: recorder("parseHTMLUnsafe"),
      parseHTML: recorder("parseHTML"),
    }),
    Element: { prototype: elementProto },
    ShadowRoot: { prototype: shadowProto },
    Range: { prototype: { createContextualFragment: recorder("createContextualFragment") } },
    DOMParser: { prototype: { parseFromString: recorder("parseFromString") } },
    DOMImplementation: { prototype: { createDocument: recorder("createDocument"), createHTMLDocument: recorder("createHTMLDocument") } },
    CustomElementRegistry: { prototype: { define: recorder("define") } },
    XSLTProcessor: class {},
    DOMException,
  };
  return { view: view as unknown as Window & typeof globalThis, calls, documentProto, elementProto };
}

type Fn = (...args: unknown[]) => unknown;
type HtmlMethods = Record<
  | "insertAdjacentHTML"
  | "setHTMLUnsafe"
  | "setHTML"
  | "appendHTMLUnsafe"
  | "beforeHTMLUnsafe"
  | "replaceWithHTMLUnsafe"
  | "getHTML"
  | "streamAppendHTMLUnsafe"
  | "streamHTML"
  | "futureMagicHTML",
  Fn
>;
const NS_HTML = "http://www.w3.org/1999/xhtml";
const NS_SVG = "http://www.w3.org/2000/svg";
const LINK = '<link rel="prerender" href="http://e.example/?d=1">';

// 呼ぶたびに、違う文字列を返す値（1 回目は first、2 回目からは then）。値の二度読みを試す。
function flipping(first: string, then: string): { reads: number; toString(): string } {
  return {
    reads: 0,
    toString() {
      this.reads += 1;
      return this.reads === 1 ? first : then;
    },
  };
}

describe("guardLinkSinks（<link> を作る経路を、足される前に塞ぐ）", () => {
  it("createElement・createElementNS: link は、何もしない要素（span）にする。ほかは、そのまま", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const proto = documentProto as { createElement: Fn; createElementNS: Fn };

    proto.createElement("link");
    proto.createElement("LINK");
    proto.createElement("div", { is: "x" });
    proto.createElementNS(NS_HTML, "link");
    proto.createElementNS(NS_HTML, "html:LINK");
    proto.createElementNS(NS_SVG, "link"); // 別の名前空間は、対象にしない
    proto.createElementNS(NS_HTML, "p");
    proto.createElementNS(null, "link");

    expect(calls.createElement).toEqual([["span"], ["span"], ["div", { is: "x" }]]);
    expect(calls.createElementNS).toEqual([[NS_HTML, "span"], [NS_HTML, "span"], [NS_SVG, "link"], [NS_HTML, "p"], [null, "link"]]);
  });

  it("値の二度読みで、すり抜けられない（ToString は 1 回だけ。調べた文字列を渡す）", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const proto = documentProto as { createElement: Fn; createElementNS: Fn };
    const tag = flipping("span", "link");
    const namespace = flipping(NS_HTML, "x");

    proto.createElement(tag);
    proto.createElementNS(namespace, "link");
    (view.DOMImplementation.prototype as unknown as { createDocument: Fn }).createDocument(NS_HTML, flipping("link", "link"));

    expect(calls.createElement).toEqual([["span"]]);
    expect(tag.reads).toBe(1);
    expect(calls.createElementNS).toEqual([[NS_HTML, "span"]]);
    expect(namespace.reads).toBe(1);
    expect(calls.createDocument).toEqual([[NS_HTML, "span"]]);
  });

  it("customElements.define: extends: link は、拒否する。オプションは、1 回だけ読み、作り直して渡す", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const define = (view.CustomElementRegistry.prototype as unknown as { define: Fn }).define;

    expect(() => define("x-a", class {}, { extends: "link" })).toThrow(/拡張できません/);
    expect(() => define("x-b", class {}, { extends: "LINK" })).toThrow();
    expect(() => define("x-c", class {}, { extends: "div" })).not.toThrow();
    expect(() => define("x-d", class {})).not.toThrow();
    // 1 回目は span、2 回目は link を返す getter（二度読み）
    let reads = 0;
    const tricky = {
      get extends() {
        reads += 1;
        return reads === 1 ? "span" : "link";
      },
    };
    expect(() => define("x-e", class {}, tricky)).not.toThrow();

    expect(calls.define).toHaveLength(3);
    expect(reads).toBe(1);
    const passed = calls.define?.[2]?.[2] as { extends?: unknown };
    expect(passed).not.toBe(tricky);
    expect(Object.getOwnPropertyDescriptor(passed, "extends")?.value).toBe("span");
  });

  it("innerHTML・outerHTML（書き込み）: <link> を取り除いて渡す。null はそのまま。文字列でない値も、1 回だけ文字列にして調べる", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const target = Object.create(elementProto) as { innerHTML: unknown; outerHTML: unknown };
    const value = flipping("<b>x</b>", LINK);

    target.innerHTML = `<p>a</p>${LINK}`;
    target.innerHTML = null;
    target.innerHTML = { toString: () => `${LINK}<b>x</b>` }; // toString で、すり抜けさせない
    target.innerHTML = value; // 1 回目だけ調べて、2 回目に <link> を返す、の手口
    target.outerHTML = `${LINK}<i>y</i>`;

    expect(calls.innerHTML).toEqual([[`<p>a</p>${GAP}`], [null], [`${GAP}<b>x</b>`], ["<b>x</b>"]]);
    expect(value.reads).toBe(1);
    expect(calls.outerHTML).toEqual([[`${GAP}<i>y</i>`]]);
  });

  it("ShadowRoot の innerHTML・setHTMLUnsafe も、同じ", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const shadow = Object.create(view.ShadowRoot.prototype) as { innerHTML: unknown; setHTMLUnsafe: (h: string) => void };

    shadow.innerHTML = `${LINK}<p>s</p>`;
    shadow.setHTMLUnsafe(`${LINK}<p>t</p>`);

    expect(calls["shadow.innerHTML"]).toEqual([[`${GAP}<p>s</p>`]]);
    expect(calls["shadow.setHTMLUnsafe"]).toEqual([[`${GAP}<p>t</p>`]]);
  });

  it("名前に HTML を含む、HTML を受け取るメソッド: 文字列から <link> を取り除く（appendHTMLUnsafe など、新しいものも）", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const element = Object.create(elementProto) as HtmlMethods;

    element.insertAdjacentHTML("beforeend", `${LINK}<p>1</p>`);
    element.setHTMLUnsafe(`${LINK}<p>2</p>`);
    element.setHTML(`${LINK}<p>3</p>`, { sanitizer: "x" });
    element.appendHTMLUnsafe(`${LINK}<p>a</p>`);
    element.beforeHTMLUnsafe(`${LINK}<p>b</p>`);
    element.replaceWithHTMLUnsafe(`${LINK}<p>c</p>`);
    (view.Range.prototype as unknown as { createContextualFragment: Fn }).createContextualFragment(`${LINK}<p>4</p>`);
    (view.DOMParser.prototype as unknown as { parseFromString: Fn }).parseFromString(`${LINK}<p>5</p>`, "text/html");
    (view.Document as unknown as { parseHTMLUnsafe: Fn }).parseHTMLUnsafe(`${LINK}<p>6</p>`);
    (view.Document as unknown as { parseHTML: Fn }).parseHTML(`${LINK}<p>7</p>`);

    expect(calls.insertAdjacentHTML).toEqual([["beforeend", `${GAP}<p>1</p>`]]);
    expect(calls.setHTMLUnsafe).toEqual([[`${GAP}<p>2</p>`]]);
    expect(calls.setHTML).toEqual([[`${GAP}<p>3</p>`, { sanitizer: "x" }]]);
    expect(calls.appendHTMLUnsafe).toEqual([[`${GAP}<p>a</p>`]]);
    expect(calls.beforeHTMLUnsafe).toEqual([[`${GAP}<p>b</p>`]]);
    expect(calls.replaceWithHTMLUnsafe).toEqual([[`${GAP}<p>c</p>`]]);
    expect(calls.createContextualFragment).toEqual([[`${GAP}<p>4</p>`]]);
    expect(calls.parseFromString).toEqual([[`${GAP}<p>5</p>`, "text/html"]]);
    expect(calls.parseHTMLUnsafe).toEqual([[`${GAP}<p>6</p>`]]);
    expect(calls.parseHTML).toEqual([[`${GAP}<p>7</p>`]]);
  });

  it("WritableStream で書き込むもの（stream…HTML…）と、知らない …HTML… のメソッドは、使えなくする。getHTML は、そのまま", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const element = Object.create(elementProto) as HtmlMethods;

    expect(() => element.streamAppendHTMLUnsafe()).toThrow(/使えません/);
    expect(() => element.streamHTML()).toThrow(/使えません/);
    expect(() => element.futureMagicHTML(LINK)).toThrow(/使えません/);
    expect(element.getHTML()).toBe("getHTML-result");
    (view.DOMImplementation.prototype as unknown as { createHTMLDocument: Fn }).createHTMLDocument("t");

    expect(calls.streamAppendHTMLUnsafe).toBeUndefined();
    expect(calls.futureMagicHTML).toBeUndefined();
    expect(calls.createHTMLDocument).toEqual([["t"]]);
  });

  it("DOMParser: HTML 以外（XML の型）は、使えなくする（実体参照で、文字列の検査をすり抜けられるため）", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const parse = (view.DOMParser.prototype as unknown as { parseFromString: Fn }).parseFromString;

    for (const type of ["application/xml", "text/xml", "application/xhtml+xml", "image/svg+xml"]) {
      expect(() => parse("<r/>", type)).toThrow(/使えません/);
    }
    expect(() => parse("<r/>", flipping("text/html", "application/xml"))).not.toThrow();
    expect(calls.parseFromString).toEqual([["<r/>", "text/html"]]);
  });

  it("execCommand('insertHTML'): 値から <link> を取り除く。ほかのコマンドは、そのまま", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const exec = (documentProto as { execCommand: Fn }).execCommand;

    exec("insertHTML", false, `${LINK}<b>x</b>`);
    exec("InsertHtml", false, LINK);
    exec("bold");
    exec("insertText", false, LINK);

    expect(calls.execCommand).toEqual([
      ["insertHTML", false, `${GAP}<b>x</b>`],
      ["InsertHtml", false, GAP],
      ["bold"],
      ["insertText", false, LINK],
    ]);
  });

  it("document.write・writeln: 引数をつなげて、<link> を取り除く（書き込みをまたぐ分も）", () => {
    setDocumentWritable(true);
    try {
      const { view, calls, documentProto } = fakeView();
      guardLinkSinks(view);
      const doc = documentProto as { write: Fn; writeln: Fn };

      doc.write("<p>a</p>", "<link rel=prerender href=x>", "<p>b</p>");
      doc.writeln('<link rel="prerender" href="http://e/?');
      doc.write('d=1"><p>c</p>');

      expect(calls.write).toEqual([[`<p>a</p>${GAP}<p>b</p>`], [`${GAP}<p>c</p>`]]);
      expect(calls.writeln).toEqual([[""]]);
    } finally {
      setDocumentWritable(false);
      resetWrites();
    }
  });

  // 文書を開き直す操作（#47）。document.open() は、文書の中身と、文書・window のリスナーを、すべて消す。
  // 閉じた文書への document.write() も、暗黙に document.open() を呼ぶので、同じ。
  it("document.open・close: 引数なしでも、3 引数でも、NotSupportedError で拒否し、元の関数を呼ばない", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const doc = documentProto as { open: Fn; close: Fn };
    for (const args of [[], ["https://secret.probe.example/", "_self", ""], ["text/html", "replace"]]) {
      expect(() => doc.open(...args)).toThrowError(expect.objectContaining({ name: "NotSupportedError" }));
    }
    expect(() => doc.close()).toThrowError(expect.objectContaining({ name: "NotSupportedError" }));
    expect(calls.open).toBeUndefined();
    expect(calls.close).toBeUndefined();
  });

  it("document.open・close・write の置き換えは、変更不可（生成物が、元に戻したり、別の関数で上書きしたりできない）", () => {
    const { view, documentProto } = fakeView();
    guardLinkSinks(view);
    for (const name of ["open", "close", "write", "writeln"]) {
      const descriptor = Object.getOwnPropertyDescriptor(documentProto, name)!;
      expect([name, descriptor.writable, descriptor.configurable]).toEqual([name, false, false]);
    }
  });

  it("document.write・writeln: 文書が閉じている間は、InvalidStateError で拒否し、元の関数（暗黙の open）を呼ばない", () => {
    resetWrites();
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const doc = documentProto as { write: Fn; writeln: Fn };

    setDocumentWritable(false);
    expect(() => doc.write("<meta http-equiv=x-dns-prefetch-control content=on>")).toThrowError(
      expect.objectContaining({ name: "InvalidStateError" }),
    );
    expect(() => doc.writeln("<a href=https://secret.probe.example/>x</a>")).toThrowError(
      expect.objectContaining({ name: "InvalidStateError" }),
    );
    expect(calls.write).toBeUndefined();
    expect(calls.writeln).toBeUndefined();

    // viewer が、文書を開いている間は、通る（<script> の、書き込みの途中での document.write）。閉じたら、また拒否する
    setDocumentWritable(true);
    doc.write("<p>x</p>");
    expect(calls.write).toEqual([["<p>x</p>"]]);
    setDocumentWritable(false);
    expect(() => doc.write("<p>y</p>")).toThrowError(expect.objectContaining({ name: "InvalidStateError" }));
    expect(calls.write).toEqual([["<p>x</p>"]]);
    resetWrites();
  });

  it("生成物が Function.prototype.call・apply を差し替えても、元の関数は、差し替えた関数に渡らない", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const target = Object.create(elementProto) as { innerHTML: unknown; appendHTMLUnsafe: Fn };
    const seen: unknown[] = [];
    const saved = { call: Function.prototype.call, apply: Function.prototype.apply };
    try {
      Function.prototype.call = function (this: unknown) {
        seen.push(this);
        return undefined;
      };
      Function.prototype.apply = function (this: unknown) {
        seen.push(this);
        return undefined;
      };
      target.innerHTML = `${LINK}<p>x</p>`;
      target.appendHTMLUnsafe(`${LINK}<p>y</p>`);
    } finally {
      Function.prototype.call = saved.call;
      Function.prototype.apply = saved.apply;
    }
    expect(seen).toEqual([]);
    expect(calls.innerHTML).toEqual([[`${GAP}<p>x</p>`]]);
    expect(calls.appendHTMLUnsafe).toEqual([[`${GAP}<p>y</p>`]]);
  });

  it("XSLTProcessor を、使えなくする", () => {
    const { view } = fakeView();
    guardLinkSinks(view);
    expect((view as unknown as Record<string, unknown>).XSLTProcessor).toBeUndefined();
  });

  it("置き換えは、変更できない（生成物が、元に戻せない）", () => {
    const { view, documentProto, elementProto } = fakeView();
    guardLinkSinks(view);

    expect(() => {
      (documentProto as Record<string, unknown>).createElement = () => null;
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(documentProto, "createElement", { value: () => null })).toThrow(TypeError);
    expect(() => Object.defineProperty(elementProto, "innerHTML", { value: "x" })).toThrow(TypeError);
    expect(() => Object.defineProperty(elementProto, "appendHTMLUnsafe", { value: () => null })).toThrow(TypeError);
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
