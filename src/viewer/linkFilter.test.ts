// <link> の取り除き（linkFilter.ts。#4・#40・#50）。取り除きの規則（線形時間・書き込みをまたぐ <link>・取り除いた後の連結・
// <script>・<style> の中）を確かめる。guardLinkSinks（置き換えが、元の関数に正しく渡すこと）は hints.test.ts、
// 実 Chromium での、実際の通信の有無は、e2e/hints.mjs が確かめる。
//
// lint の例外: unbound-method。生成物の手口を再現するため、組み込みのメソッドを、退避して差し替え、元に戻す（それが目的）。
/* oxlint-disable typescript/unbound-method */
import { describe, expect, it } from "vitest";
import { createLinkFilter, isBlockedTagName, stripLinkTags } from "./linkFilter";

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
      linkName = isBlockedTagName("LINK");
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

describe("isBlockedTagName の link（#123: 削除した isLinkName の検査を引き継ぐ）", () => {
  it("接頭辞を除いた名前が link か（ASCII の大文字・小文字を区別しない）", () => {
    expect(["link", "LINK", "Link", "html:link", "h:LINK", "a:b:link"].map(isBlockedTagName)).toEqual([true, true, true, true, true, true]);
    expect(["links", "link-x", "xlink", "link:x", "linK", "", "span"].map(isBlockedTagName)).toEqual([false, false, false, false, false, false, false]);
  });
});

// #84: フレームを作る要素（iframe・frame・object・embed・fencedframe・portal）も、<link> と同じく取り除く。
// <iframe srcdoc> の文書には、viewer の守りが入らない（prerender・WebRTC が使える）ため。
const framesIn = (html: string): number =>
  new DOMParser().parseFromString(html, "text/html").querySelectorAll("iframe,frame,object,embed,fencedframe,portal").length;

describe("#84: フレームを作る要素", () => {
  it("iframe（srcdoc・文字参照で書いた <link> を含む）・frame・object・embed・fencedframe・portal の開始タグを取り除く", () => {
    const srcdoc = '<iframe srcdoc="&lt;link rel=prerender href=\'https://e.example/?d=1\'&gt;"></iframe>after';
    expect(stripLinkTags(srcdoc)).toBe(`${GAP}</iframe>after`);
    expect(framesIn(stripLinkTags(srcdoc))).toBe(0);
    for (const html of [
      '<IFRAME src="javascript:1">x</IFRAME>',
      '<iframe\nsrc="data:text/html,x">',
      "<frame src=x>",
      '<object data="about:blank"><p>fallback</p></object>',
      '<embed src="about:blank">',
      '<fencedframe config="x"></fencedframe>',
      '<portal src="x"></portal>',
      '<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" srcdoc="x"/>',
    ]) {
      expect(framesIn(stripLinkTags(html)), html).toBe(0);
    }
    // 代替の内容は、残す
    expect(stripLinkTags('<object data="x"><p>fallback</p></object>')).toBe(`${GAP}<p>fallback</p></object>`);
  });

  it("似た名前（<iframes>・<embedded>・<object-x>）と、文字としての iframe は、そのまま", () => {
    for (const html of ["<iframes>x</iframes>", "<embedded>x</embedded>", "<object-x>y</object-x>", "<p>iframe と embed</p>"]) {
      expect(stripLinkTags(html)).toBe(html);
    }
  });

  it("取り除いた後の連結（<<iframe>iframe …>）と、書き込みをまたぐ <iframe も、通さない", () => {
    expect(framesIn(stripLinkTags('<<iframe>iframe srcdoc="x">'))).toBe(0);
    expect(framesIn(stripLinkTags('<i<iframe>frame srcdoc="x">'))).toBe(0);
    const filter = createLinkFilter();
    const out = filter.push('<p>a</p><ifr') + filter.push('ame srcdoc="') + filter.push('x">b');
    expect(out).toBe(`<p>a</p>${GAP}b`);
    expect(framesIn(out)).toBe(0);
  });

  it("<script> の中の <iframe は、取り除かず、タグにならない形にする（式・文字列を壊さない）", () => {
    const out = stripLinkTags('<script>const s = "<iframe srcdoc=x>";</script>');
    expect(out).toBe('<script>const s = "</**/iframe srcdoc=x>";</script>');
  });

  it("isBlockedTagName: link と、フレームを作る要素（接頭辞つき・大文字も）", () => {
    expect(["link", "IFRAME", "h:iframe", "frame", "Object", "embed", "fencedframe", "portal"].map(isBlockedTagName)).toEqual(
      [true, true, true, true, true, true, true, true],
    );
    expect(["iframes", "span", "frameset", "objects", "", "div"].map(isBlockedTagName)).toEqual([false, false, false, false, false, false]);
  });
});
