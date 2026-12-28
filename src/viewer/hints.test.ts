// リソースヒント・WebRTC による外への通信の備え（hints.ts）。実 Chromium での、実際の通信の有無は、e2e/hints.mjs が確かめる。
// ここでは、置き換えが、元の関数に正しく渡すこと、生成物による組み込みの差し替え・値の二度読みで、迂回されないことを確かめる。
// <link> の取り除きの規則（線形時間・書き込みをまたぐ <link>・取り除いた後の連結）は、linkFilter.test.ts。
//
// lint の例外: unbound-method。生成物の手口を再現するため、組み込みのメソッドを、退避して差し替え、元に戻す（それが目的）。
/* oxlint-disable typescript/unbound-method */
import { describe, expect, it } from "vitest";
import { BLOCKED_TAG_NAMES } from "./linkFilter";
import { disableWebRtc, filterWrite, guardLinkSinks, resetWrites, setDocumentWritable } from "./hints";

// 取り除いた場所には、空白を 1 つ置く（< の直後が空白なら、タグにならない）。
const GAP = " ";

describe("書き込み元ごとのフィルター（filterWrite・生成物の document.write）", () => {
  it("別々の文書に交互に書き込んでも、未完結のタグは同じ文書の続きとだけつながる", () => {
    const first = fakeView();
    const second = fakeView();
    guardLinkSinks(first.view);
    guardLinkSinks(second.view);
    resetWrites();
    setDocumentWritable(true);
    try {
      first.view.document.write("<div");
      second.view.document.write("<div");
      first.view.document.writeln(">a</div>");
      second.view.document.write(">b</div>");
      expect(first.calls.write).toEqual([[""], ["<div>a</div>\n"]]);
      expect(second.calls.write).toEqual([[""], ["<div>b</div>"]]);
    } finally {
      setDocumentWritable(false);
      resetWrites();
    }
  });

  it("生成物の document.write の保留は、viewer の書き込みに、巻き込まれない", () => {
    resetWrites();
    setDocumentWritable(true);
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    view.document.write("<p>a</p><lin"); // 保留される
    expect(filterWrite("k>x</p>")).toBe("k>x</p>"); // viewer の書き込みには、混ざらない
    expect(calls.write).toEqual([["<p>a</p>"]]);
    resetWrites();
    setDocumentWritable(false);
  });
});

// 本物の window のかわりに、プロトタイプが、単なるオブジェクトの、偽の window を渡して、元の関数への、渡し方を確かめる。
function fakeView(readyState: DocumentReadyState = "loading") {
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
  const documentProto: Record<string, unknown> = {
    get readyState() { return readyState; },
  };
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
  elementProto.setAttribute = recorder("setAttribute");
  elementProto.setAttributeNS = recorder("setAttributeNS");
  const iframeProto: Record<string, unknown> = {};
  Object.defineProperty(iframeProto, "srcdoc", accessor("srcdoc"));
  const shadowProto: Record<string, unknown> = { setHTMLUnsafe: recorder("shadow.setHTMLUnsafe") };
  Object.defineProperty(shadowProto, "innerHTML", accessor("shadow.innerHTML"));
  const view = {
    document: Object.create(documentProto) as Document,
    stop: recorder("stop"),
    Window: { prototype: { stop: recorder("stop") } },
    Document: Object.assign(function () {}, {
      prototype: documentProto,
      parseHTMLUnsafe: recorder("parseHTMLUnsafe"),
      parseHTML: recorder("parseHTML"),
    }),
    Element: { prototype: elementProto },
    HTMLIFrameElement: { prototype: iframeProto },
    ShadowRoot: { prototype: shadowProto },
    Range: { prototype: { createContextualFragment: recorder("createContextualFragment") } },
    DOMParser: { prototype: { parseFromString: recorder("parseFromString") } },
    DOMImplementation: { prototype: { createDocument: recorder("createDocument"), createHTMLDocument: recorder("createHTMLDocument") } },
    CustomElementRegistry: { prototype: { define: recorder("define") } },
    XSLTProcessor: class {},
    DOMException,
  };
  return { view: view as unknown as Window & typeof globalThis, calls, documentProto, elementProto, iframeProto };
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

  it.each(["CharacterData", "DocumentType", "Text", "Comment", "HTMLDocument", "XMLDocument"])("%s の挿入とパッチも保護する", (name) => {
    const { view } = fakeView();
    const proto: Record<string, Fn> = {};
    const insert = ["beforeHTMLUnsafe", "afterHTMLUnsafe", "replaceWithHTMLUnsafe"];
    const blocked = ["streamBeforeHTMLUnsafe", "patchSelf", "patchBefore", "patchAfter", "patchAll", "patchBetween"];
    for (const method of [...insert, ...blocked]) proto[method] = (value) => value;
    Object.defineProperty(view, name, { value: { prototype: proto } });
    guardLinkSinks(view);
    for (const method of insert) {
      expect(proto[method]!(LINK)).toBe(GAP);
      expect(proto[method]!("<iframe>")).toBe(GAP);
      expect(proto[method]!("<p>本文</p>")).toBe("<p>本文</p>");
    }
    for (const method of blocked) expect(() => proto[method]!()).toThrow(/使えません/);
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
      const { view, calls } = fakeView();
      guardLinkSinks(view);
      const doc = view.document;

      doc.write("<p>a</p>", "<link rel=prerender href=x>", "<p>b</p>");
      doc.writeln('<link rel="prerender" href="http://e/?');
      doc.write('d=1"><p>c</p>');

      expect(calls.write).toEqual([[`<p>a</p>${GAP}<p>b</p>`], [""], [`${GAP}<p>c</p>`]]);
      expect(calls.writeln).toBeUndefined();
    } finally {
      setDocumentWritable(false);
      resetWrites();
    }
  });

  // #109: document.writeln は仕様どおり末尾に "\n" を付けてからフィルターへ渡し、元の write を呼ぶ。
  // フィルターの後ろで元の writeln を呼ぶと、未完結のタグ名の直前で "\n" だけ先に出力され HTML が壊れる。
  describe("#109: document.writeln の改行はフィルター前に付与する", () => {
    // 元の write・writeln に流れた文字列を順につなぎ、HTML として解釈する。
    function runDocumentWrites(run: (doc: Document) => void): {
      written: string;
      calls: Record<string, unknown[][]>;
      parsed: Document;
    } {
      resetWrites();
      setDocumentWritable(true);
      try {
        const { view, calls, documentProto } = fakeView();
        const chunks: string[] = [];
        const originalWrite = documentProto.write as Fn;
        const originalWriteln = documentProto.writeln as Fn;
        documentProto.write = function (this: unknown, ...args: unknown[]) {
          chunks.push(typeof args[0] === "string" ? args[0] : "");
          return originalWrite.apply(this, args);
        };
        documentProto.writeln = function (this: unknown, ...args: unknown[]) {
          chunks.push(`${typeof args[0] === "string" ? args[0] : ""}\n`);
          return originalWriteln.apply(this, args);
        };
        guardLinkSinks(view);
        run(view.document);
        const written = chunks.join("");
        return { written, calls, parsed: new DOMParser().parseFromString(written, "text/html") };
      } finally {
        setDocumentWritable(false);
        resetWrites();
      }
    }

    it('writeln("<div") と writeln(\'id="x">ok</div>\') で <div id="x">ok</div> が正しく生成される', () => {
      const { written, calls, parsed } = runDocumentWrites((doc) => {
        doc.writeln("<div");
        doc.writeln('id="x">ok</div>');
      });

      expect(written).toBe('<div\nid="x">ok</div>\n');
      expect(calls.writeln).toBeUndefined();
      const div = parsed.querySelector("div#x");
      expect(div).not.toBeNull();
      expect(div?.textContent).toBe("ok");
    });

    it('write("<div") → 引数なし writeln() → write(\'id="y">ok</div>\') が壊れない', () => {
      const { written, calls, parsed } = runDocumentWrites((doc) => {
        doc.write("<div");
        doc.writeln();
        doc.write('id="y">ok</div>');
      });

      expect(written).toBe('<div\nid="y">ok</div>');
      expect(calls.writeln).toBeUndefined();
      const div = parsed.querySelector("div#y");
      expect(div).not.toBeNull();
      expect(div?.textContent).toBe("ok");
    });

    it('writeln("<li") と writeln("nk >item</li>") が <link> と誤認されず <li> が保たれる', () => {
      const { written, calls, parsed } = runDocumentWrites((doc) => {
        doc.writeln("<li");
        doc.writeln("nk >item</li>");
      });

      expect(written).toBe("<li\nnk >item</li>\n");
      expect(calls.writeln).toBeUndefined();
      const li = parsed.querySelector("li");
      expect(li).not.toBeNull();
      expect(li?.textContent).toBe("item");
      expect(parsed.querySelectorAll("link")).toHaveLength(0);
    });

    it('writeln("<link") と writeln(\'rel="prerender" href="https://example.com/">\') は引き続き除去される', () => {
      const { written, calls, parsed } = runDocumentWrites((doc) => {
        doc.writeln("<link");
        doc.writeln('rel="prerender" href="https://example.com/">');
      });

      expect(written).toBe(`${GAP}\n`);
      expect(calls.writeln).toBeUndefined();
      expect(parsed.querySelectorAll("link")).toHaveLength(0);
    });

    it('writeln("<iframe") と writeln(\'srcdoc="x"></iframe>\') も引き続き除去される', () => {
      const { written, calls, parsed } = runDocumentWrites((doc) => {
        doc.writeln("<iframe");
        doc.writeln('srcdoc="x"></iframe>');
      });

      expect(written).toBe(`${GAP}</iframe>\n`);
      expect(calls.writeln).toBeUndefined();
      expect(parsed.querySelectorAll("iframe")).toHaveLength(0);
    });

    it("元の write がない環境では書き込み可能でも writeln を使えなくする", () => {
      setDocumentWritable(true);
      try {
        const { view, calls, documentProto } = fakeView();
        delete documentProto.write;
        guardLinkSinks(view);
        const doc = documentProto as { writeln: Fn };

        expect(() => doc.writeln("<p>x</p>")).toThrowError(expect.objectContaining({ name: "NotSupportedError" }));
        expect(calls.writeln).toBeUndefined();
      } finally {
        setDocumentWritable(false);
        resetWrites();
      }
    });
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

  it("window.stop を本体とプロトタイプの両方で変更不可にして拒否する", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    for (const target of [view, view.Window.prototype]) {
      expect(Object.getOwnPropertyDescriptor(target, "stop")).toMatchObject({ writable: false, configurable: false });
      expect(() => target.stop()).toThrowError(expect.objectContaining({ name: "NotSupportedError" }));
    }
    expect(calls.stop).toBeUndefined();
  });

  it.each(["interactive", "complete"] as const)("文書が %s なら、書き込み中でも write・writeln を拒否する", (state) => {
    const { view, calls } = fakeView(state);
    guardLinkSinks(view);
    Object.defineProperty(view.document, "readyState", { value: "loading" });
    setDocumentWritable(true);
    try {
      expect(() => view.document.write("一")).toThrowError(expect.objectContaining({ name: "InvalidStateError" }));
      expect(() => view.document.writeln("二")).toThrowError(expect.objectContaining({ name: "InvalidStateError" }));
      expect(calls.write).toBeUndefined();
      expect(calls.writeln).toBeUndefined();
    } finally {
      setDocumentWritable(false);
    }
  });

  it("書き込み中でも別の文書への追記を拒否する", () => {
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const other = fakeView().view.document;
    setDocumentWritable(true);
    try {
      expect(() => view.document.write.call(other, "一")).toThrowError(expect.objectContaining({ name: "InvalidStateError" }));
      expect(calls.write).toBeUndefined();
    } finally {
      setDocumentWritable(false);
    }
  });

  it("document.write・writeln: viewer の書き込み前後は、InvalidStateError で拒否し、元の関数（暗黙の open）を呼ばない", () => {
    resetWrites();
    const { view, calls } = fakeView();
    guardLinkSinks(view);
    const doc = view.document;

    setDocumentWritable(false);
    expect(() => doc.write("<meta http-equiv=x-dns-prefetch-control content=on>")).toThrowError(
      expect.objectContaining({ name: "InvalidStateError" }),
    );
    expect(() => doc.writeln("<a href=https://secret.probe.example/>x</a>")).toThrowError(
      expect.objectContaining({ name: "InvalidStateError" }),
    );
    expect(calls.write).toBeUndefined();
    expect(calls.writeln).toBeUndefined();

    // viewer が同期的に書き込む間だけ通る。次のチャンクを待つ間は、また拒否する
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

describe("#84: フレームを作る要素と srcdoc", () => {
  it("createElement・createElementNS・createDocument: iframe・frame・object・embed・fencedframe・portal は、span にする", () => {
    const { view, calls, documentProto } = fakeView();
    guardLinkSinks(view);
    const proto = documentProto as { createElement: Fn; createElementNS: Fn };
    for (const name of [...BLOCKED_TAG_NAMES, "IFRAME"]) proto.createElement(name);
    proto.createElementNS(NS_HTML, "h:iframe");
    proto.createElementNS(NS_SVG, "iframe"); // 別の名前空間は、対象にしない
    (view.DOMImplementation.prototype as unknown as { createDocument: Fn }).createDocument(NS_HTML, "iframe");
    expect(calls.createElement).toEqual(Array.from({ length: BLOCKED_TAG_NAMES.length + 1 }, () => ["span"]));
    expect(calls.createElementNS).toEqual([[NS_HTML, "span"], [NS_SVG, "iframe"]]);
    expect(calls.createDocument).toEqual([[NS_HTML, "span"]]);
  });

  it("customElements.define: extends: iframe・object・embed は、拒否する", () => {
    const { view } = fakeView();
    guardLinkSinks(view);
    const define = (view.CustomElementRegistry.prototype as unknown as { define: Fn }).define;
    for (const name of ["iframe", "IFrame", "object", "embed"]) {
      expect(() => define(`x-${name.toLowerCase()}`, class {}, { extends: name })).toThrow(/拡張できません/);
    }
  });

  it("srcdoc の書き込み・setAttribute・setAttributeNS（大文字・接頭辞つきも）は、NotSupportedError で拒否し、元の関数を呼ばない", () => {
    const { view, calls, elementProto, iframeProto } = fakeView();
    guardLinkSinks(view);
    const frame = Object.create(iframeProto) as { srcdoc: unknown };
    const element = Object.create(elementProto) as { setAttribute: Fn; setAttributeNS: Fn };
    expect(() => {
      frame.srcdoc = "<p>x</p>";
    }).toThrow(expect.objectContaining({ name: "NotSupportedError" }));
    for (const name of ["srcdoc", "SRCDOC", "srcDoc"]) {
      expect(() => element.setAttribute(name, "<p>x</p>")).toThrow(expect.objectContaining({ name: "NotSupportedError" }));
    }
    expect(() => element.setAttributeNS(null, "srcdoc", "x")).toThrow(expect.objectContaining({ name: "NotSupportedError" }));
    expect(() => element.setAttributeNS("urn:x", "p:srcdoc", "x")).toThrow(expect.objectContaining({ name: "NotSupportedError" }));
    expect(calls.srcdoc).toBeUndefined();
    expect(calls.setAttribute).toBeUndefined();
    expect(calls.setAttributeNS).toBeUndefined();
  });

  it("srcdoc 以外の属性は、そのまま渡す（名前は 1 回だけ文字列にする）", () => {
    const { view, calls, elementProto } = fakeView();
    guardLinkSinks(view);
    const element = Object.create(elementProto) as { setAttribute: Fn; setAttributeNS: Fn };
    const name = flipping("class", "srcdoc");
    element.setAttribute(name, "a");
    element.setAttribute("src", "b");
    element.setAttributeNS(null, "data-srcdoc", "c");
    expect(calls.setAttribute).toEqual([["class", "a"], ["src", "b"]]);
    expect(name.reads).toBe(1);
    expect(calls.setAttributeNS).toEqual([[null, "data-srcdoc", "c"]]);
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
