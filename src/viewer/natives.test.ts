// DOM Clobbering への備え（natives.ts）。生成物が、名前つきの要素で、document やフォームの組み込みのプロパティを
// 覆い隠しても、保持した関数なら、正しく動くことを確かめる。
// 覆い隠しは、対象のオブジェクトの上に、同名の自分のプロパティを置くことで、再現する（名前つきの要素による
// 覆い隠しも、プロトタイプのアクセサより優先される、同じ形。本物のブラウザでの、実際の名前つきの要素は、e2e/draw.mjs が確かめる）。
import { afterEach, describe, expect, it } from "vitest";
import {
  addClass,
  attributeOf,
  baseUriOf,
  childrenOf,
  closestOf,
  docBody,
  docClose,
  docHead,
  docOpen,
  docRoot,
  docWrite,
  hasClass,
  hasInlineStyle,
  localNameOf,
  nextElementOf,
  queryAllOf,
  removeClasses,
  removeStyleProperty,
  setStyleProperty,
  textOf,
} from "./natives";

// 要素の上の、組み込みのプロパティを、別の値で覆い隠す。
function clobber(target: object, names: string[]): void {
  for (const name of names) {
    Object.defineProperty(target, name, { value: document.createElement("input"), configurable: true });
  }
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("要素（フォームの組み込みのプロパティが覆い隠されても）", () => {
  const CLOBBERED = ["classList", "style", "children", "localName", "nextElementSibling", "textContent", "closest", "getAttribute", "querySelectorAll"];

  function clobberedForm(): HTMLFormElement {
    document.body.innerHTML = `<form id="f" data-x="1"><p>中身</p></form><p>次</p>`;
    const form = document.getElementById("f") as HTMLFormElement;
    clobber(form, CLOBBERED);
    return form;
  }

  it("前提: 覆い隠すと、直接のアクセスは、別の物（<input>）になる", () => {
    const form = clobberedForm();
    expect(form.classList).not.toBeInstanceOf(DOMTokenList);
    expect(typeof (form as unknown as Record<string, unknown>).getAttribute).not.toBe("function");
  });

  it("クラスの付け外し・確認ができる", () => {
    const form = clobberedForm();
    addClass(form, "pv-pop");
    expect(hasClass(form, "pv-pop")).toBe(true);
    removeClasses(form, ["pv-pop", "pv-on"]);
    expect(hasClass(form, "pv-pop")).toBe(false);
  });

  it("インラインのスタイルの設定・削除ができる", () => {
    const form = clobberedForm();
    expect(hasInlineStyle(form)).toBe(true);
    setStyleProperty(form, "--pv-d", "120ms");
    expect(HTMLElement.prototype.hasAttribute.call(form, "style")).toBe(true);
    removeStyleProperty(form, "--pv-d");
    expect(Element.prototype.getAttribute.call(form, "style")).not.toContain("--pv-d");
  });

  it("子・名前・次の要素・文字・属性・検索・closest が読める", () => {
    const form = clobberedForm();
    expect(childrenOf(form).map((el) => el.localName)).toEqual(["p"]);
    expect(localNameOf(form)).toBe("form");
    expect(nextElementOf(form)?.localName).toBe("p");
    expect(textOf(form)).toBe("中身");
    expect(attributeOf(form, "data-x")).toBe("1");
    expect(queryAllOf(form, "p")).toHaveLength(1);
    expect(closestOf(form.querySelector("p") as Element, "form")).toBe(form);
    expect(closestOf(form, "a")).toBeNull();
  });

  it("スタイルを持たない要素（MathML など）では、何もしない", () => {
    const math = document.createElementNS("http://www.w3.org/1998/Math/MathML", "math");
    expect(hasInlineStyle(math)).toBe(false);
    expect(() => setStyleProperty(math, "--x", "1")).not.toThrow();
  });

  it("SVG 要素のスタイルも扱える", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "path");
    setStyleProperty(svg, "--pv-len", "10");
    expect(Element.prototype.getAttribute.call(svg, "style")).toContain("--pv-len");
  });
});

describe("文書（document の組み込みのプロパティが覆い隠されても）", () => {
  it("body・head・documentElement・baseURI が読める", () => {
    clobber(document, ["body", "head", "documentElement", "baseURI"]);
    try {
      expect(docBody(document)?.localName).toBe("body");
      expect(docHead(document)?.localName).toBe("head");
      expect(docRoot(document).localName).toBe("html");
      expect(typeof baseUriOf(document)).toBe("string");
    } finally {
      for (const name of ["body", "head", "documentElement", "baseURI"]) Reflect.deleteProperty(document, name);
    }
  });

  it("open・write・close で、文書を書き換えられる", () => {
    const doc = document.implementation.createHTMLDocument("t");
    clobber(doc, ["open", "write", "close"]);

    docOpen(doc);
    docWrite(doc, "<!doctype html><html><body><p id='a'>一</p>");
    docWrite(doc, "<p id='b'>二</p></body></html>");
    docClose(doc);

    expect(docBody(doc)?.querySelectorAll("p")).toHaveLength(2);
  });
});
