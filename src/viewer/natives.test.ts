// DOM Clobbering への備え（natives.ts）。生成物が、名前つきの要素で、document やフォームの組み込みのプロパティを
// 覆い隠しても、保持した関数なら、正しく動くことを確かめる。
// 覆い隠しは、対象のオブジェクトの上に、同名の自分のプロパティを置くことで、再現する（名前つきの要素による
// 覆い隠しも、プロトタイプのアクセサより優先される、同じ形。本物のブラウザでの、実際の名前つきの要素は、e2e/draw.mjs が確かめる）。
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addClass,
  addListener,
  appendTo,
  attributeOf,
  baseUriOf,
  childrenOf,
  clientHeightOf,
  clientWidthOf,
  closestOf,
  createElementIn,
  debounceOn,
  docBody,
  docClose,
  docHead,
  docOpen,
  docRoot,
  docWrite,
  elementByIdIn,
  eventTargetOf,
  hasClass,
  hasInlineStyle,
  localNameOf,
  lockStackTraces,
  messageDataOf,
  nextElementOf,
  parentElementOf,
  postToPort,
  preventDefaultOf,
  queryAllOf,
  removeClasses,
  removeListener,
  removeStyleProperty,
  scrollIntoViewOf,
  scrollToOf,
  setAttributeOf,
  setStyleProperty,
  textOf,
} from "./natives";
import { withReplaced } from "./replaceForTest";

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

// ---------- イベントと、親とのポート（#37） ----------
// 生成物は、同じ Realm で、MessageEvent の data の getter・MessagePort の postMessage・Function.prototype.call を差し替え、
// viewer が呼んだ瞬間に、this（イベント・ポート・保持した関数）を奪おうとする。保持した関数は、差し替えを呼ばない。
// 実 Chromium での、実際の攻撃は、e2e/security.mjs の F が確かめる。

describe("messageDataOf", () => {
  it("event.data を読む", () => {
    expect(messageDataOf(new MessageEvent("message", { data: { type: "A" } }))).toEqual({ type: "A" });
  });

  it("MessageEvent.prototype の data の getter を差し替えても、差し替えを呼ばない（this を奪えない）", () => {
    const stolen: unknown[] = [];
    const event = new MessageEvent("message", { data: "本物" });
    let data: unknown;
    withReplaced(
      MessageEvent.prototype,
      "data",
      {
        get(this: unknown) {
          stolen.push(this);
          return "偽物";
        },
      },
      () => {
        data = messageDataOf(event);
      },
    );
    expect(data).toBe("本物");
    expect(stolen).toEqual([]);
  });

  it("イベントの上の、同名の自分のプロパティ（覆い隠し）に、影響されない", () => {
    const event = new MessageEvent("message", { data: "本物" });
    Object.defineProperty(event, "data", { value: "偽物" });
    expect(messageDataOf(event)).toBe("本物");
  });
});

describe("eventTargetOf・preventDefaultOf・addListener・removeListener", () => {
  it("イベントの対象を読み、既定の動作を取り消せる", () => {
    const el = document.createElement("a");
    const seen: unknown[] = [];
    const listener: EventListener = (event) => {
      seen.push(eventTargetOf(event));
      preventDefaultOf(event);
    };
    addListener(el, "click", listener, true);
    const event = new Event("click", { cancelable: true });
    el.dispatchEvent(event);
    expect(seen).toEqual([el]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("removeListener で、外した後は呼ばれない。capture の指定が合うものだけが外れる", () => {
    const el = document.createElement("div");
    let calls = 0;
    const listener: EventListener = () => {
      calls += 1;
    };
    addListener(el, "x", listener, true);
    removeListener(el, "x", listener); // capture が違う: 外れない
    el.dispatchEvent(new Event("x"));
    expect(calls).toBe(1);
    removeListener(el, "x", listener, true);
    el.dispatchEvent(new Event("x"));
    expect(calls).toBe(1);
  });

  it("Event.prototype の target・preventDefault、EventTarget.prototype の addEventListener を差し替えても、動く", () => {
    const el = document.createElement("a");
    const stolen: unknown[] = [];
    const spy = (name: string) => (): void => {
      stolen.push(name);
    };
    let target: unknown;
    let prevented = false;
    let calls = 0;
    withReplaced(Event.prototype, "target", { get: () => { stolen.push("target"); return null; } }, () => {
      withReplaced(Event.prototype, "preventDefault", { value: spy("preventDefault"), writable: true }, () => {
        withReplaced(EventTarget.prototype, "addEventListener", { value: spy("addEventListener"), writable: true }, () => {
          const listener: EventListener = (event) => {
            calls += 1;
            target = eventTargetOf(event);
            preventDefaultOf(event);
          };
          addListener(el, "click", listener);
          const event = new Event("click", { cancelable: true });
          el.dispatchEvent(event);
          prevented = event.defaultPrevented;
        });
      });
    });
    expect(stolen).toEqual([]);
    expect(calls).toBe(1);
    expect(target).toBe(el);
    expect(prevented).toBe(true);
  });
});

describe("postToPort", () => {
  it("親とのポートへ、メッセージを送る", async () => {
    const { port1, port2 } = new MessageChannel();
    try {
      const received = new Promise<unknown>((resolve) => {
        port2.onmessage = (event) => resolve(event.data);
      });
      postToPort(port1, { type: "VIEWER_OPEN_LINK", url: "https://example.com/" });
      expect(await received).toEqual({ type: "VIEWER_OPEN_LINK", url: "https://example.com/" });
    } finally {
      port1.close();
      port2.close();
    }
  });

  it("MessagePort.prototype.postMessage を差し替えても、差し替えを呼ばない（ポートを、this として渡さない）", async () => {
    const { port1, port2 } = new MessageChannel();
    const stolen: unknown[] = [];
    try {
      const received = new Promise<unknown>((resolve) => {
        port2.onmessage = (event) => resolve(event.data);
      });
      withReplaced(
        MessagePort.prototype,
        "postMessage",
        {
          value(this: unknown) {
            stolen.push(this);
          },
          writable: true,
        },
        () => postToPort(port1, "本物"),
      );
      expect(await received).toBe("本物");
      expect(stolen).toEqual([]);
    } finally {
      port1.close();
      port2.close();
    }
  });
});

describe("lockStackTraces", () => {
  // 本物の Error の prepareStackTrace を変更不可にすると、他のテストに影響するので、別の Error 型の窓で確かめる。
  const viewOf = (error: object): Window & typeof globalThis => ({ Error: error }) as unknown as Window & typeof globalThis;

  it("prepareStackTrace を、undefined のまま、変更・再定義できなくする", () => {
    const FakeError = function FakeError() {} as unknown as object;
    lockStackTraces(viewOf(FakeError));

    const descriptor = Object.getOwnPropertyDescriptor(FakeError, "prepareStackTrace");
    expect(descriptor).toMatchObject({ value: undefined, writable: false, configurable: false });
    // 生成物が、後から差し替えようとしても、できない
    expect(Reflect.set(FakeError, "prepareStackTrace", () => "奪う")).toBe(false);
    expect(() => Object.defineProperty(FakeError, "prepareStackTrace", { value: () => "奪う" })).toThrow(TypeError);
  });

  it("2 回呼んでも、すでに変更不可でも、例外を投げない", () => {
    const FakeError = function FakeError() {} as unknown as object;
    lockStackTraces(viewOf(FakeError));
    expect(() => lockStackTraces(viewOf(FakeError))).not.toThrow();

    const Locked = function Locked() {} as unknown as object;
    Object.defineProperty(Locked, "prepareStackTrace", { value: () => "先に定義された", writable: false, configurable: false });
    expect(() => lockStackTraces(viewOf(Locked))).not.toThrow();
  });
});

// ---------- 文書・要素を作る・探す・動かす ----------

describe("createElementIn・elementByIdIn・parentElementOf", () => {
  it("document.createElement・getElementById が覆い隠されても、作れる・探せる", () => {
    const doc = document.implementation.createHTMLDocument("t");
    clobber(doc, ["createElement", "getElementById"]);

    const el = createElementIn(doc, "section");
    el.id = "target";
    docBody(doc)?.append(el);

    expect(el.localName).toBe("section");
    expect(elementByIdIn(doc, "target")).toBe(el);
    expect(elementByIdIn(doc, "missing")).toBeNull();
  });

  it("parentElement が覆い隠されても、親の要素を読める", () => {
    const parent = document.createElement("div");
    const child = document.createElement("span");
    parent.append(child);
    clobber(child, ["parentElement"]);

    expect(parentElementOf(child)).toBe(parent);
    expect(parentElementOf(parent)).toBeNull();
  });
});

describe("scrollIntoViewOf", () => {
  it("要素の scrollIntoView を呼ぶ（要素の上に覆い隠しの値があっても）", () => {
    // jsdom は scrollIntoView を持たないので、保持される前の読み込み時に存在しない。ここでは、呼べる環境だけで確かめる。
    if (typeof Element.prototype.scrollIntoView !== "function") return;
    const el = document.createElement("div");
    clobber(el, ["scrollIntoView"]);
    expect(() => scrollIntoViewOf(el)).not.toThrow();
  });
});

describe("scrollToOf（#265）", () => {
  it("window.scrollTo を差し替えても、差し替えを呼ばない", () => {
    let stolen = 0;
    const replacement = {
      value: () => {
        stolen += 1;
      },
    };
    withReplaced(window, "scrollTo", replacement, () => scrollToOf(window, 0, 0));
    expect(stolen).toBe(0);
  });
});

describe("setAttributeOf・appendTo（#265）", () => {
  it("フォームの setAttribute・appendChild が覆い隠されても、属性を設定し、子を足せる", () => {
    const form = document.createElement("form");
    clobber(form, ["setAttribute", "appendChild"]);
    setAttributeOf(form, "data-x", "1");
    appendTo(form, document.createElement("p"));
    expect(attributeOf(form, "data-x")).toBe("1");
    expect(childrenOf(form).map((el) => el.localName)).toEqual(["p"]);
  });
});

describe("組み込みの差し替えへの備え（#117）", () => {
  it("グローバルの Number を差し替えても、要素の内側の大きさが変わらない（#265）", () => {
    // jsdom は配置をしないので、本来の値は 0。差し替えた Number を呼ぶと、999 になる。
    const el = document.createElement("div");
    const size = withReplaced(globalThis, "Number", { value: () => 999 }, () => [clientWidthOf(el), clientHeightOf(el)]);
    expect(size).toEqual([0, 0]);
  });

  it("HTMLElement・SVGElement の [Symbol.hasInstance] を差し替えても、インラインのスタイルを扱える", () => {
    const html = document.createElement("div");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    const spoofed = { value: () => false };
    const seen = withReplaced(HTMLElement, Symbol.hasInstance, spoofed, () =>
      withReplaced(SVGElement, Symbol.hasInstance, spoofed, () => {
        const before = html instanceof HTMLElement || svg instanceof SVGElement; // 前提: 差し替えが効いている
        setStyleProperty(html, "--pv-x", "1");
        setStyleProperty(svg, "--pv-y", "2");
        const has = hasInlineStyle(html) && hasInlineStyle(svg);
        removeStyleProperty(svg, "--pv-y");
        return { before, has };
      }),
    );
    expect(seen).toEqual({ before: false, has: true });
    expect(html.style.getPropertyValue("--pv-x")).toBe("1");
    expect(svg.style.getPropertyValue("--pv-y")).toBe("");
  });

  it("Array.from・HTMLCollection/NodeList の length を差し替えても、子・検索の結果が変わらない", () => {
    const parent = document.createElement("ul");
    parent.innerHTML = "<li>a</li><li>b</li><li>c</li>";
    const zero = { get: () => 0 };
    const [children, found] = withReplaced(Array, "from", { value: () => [] }, () =>
      withReplaced(HTMLCollection.prototype, "length", zero, () =>
        withReplaced(NodeList.prototype, "length", zero, () => [childrenOf(parent), queryAllOf(parent, "li")]),
      ),
    );
    expect(children!.map((el) => el.textContent)).toEqual(["a", "b", "c"]);
    expect(found!.map((el) => el.textContent)).toEqual(["a", "b", "c"]);
  });

  it("String.prototype.toLowerCase を差し替えても、要素名を小文字で読む", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
    const name = withReplaced(String.prototype, "toLowerCase", { value: () => "spoofed" }, () => localNameOf(svg));
    expect(name).toBe("lineargradient");
  });
});

describe("debounceOn（続けて届く通知を、1 回にまとめる。#304）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("続けて呼ばれている間は実行せず、最後の呼び出しから決まった時間の後に、1 回だけ実行する", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const soon = debounceOn(window, run, 150);
    for (let i = 0; i < 20; i += 1) {
      soon();
      vi.advanceTimersByTime(100);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    soon();
    vi.advanceTimersByTime(150);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("作った後に、window のタイマーの関数を差し替えられても、影響を受けない", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const soon = debounceOn(window, run, 150);
    const stolen = vi.fn();
    const keep = [window.setTimeout, window.clearTimeout] as const;
    window.setTimeout = stolen as unknown as typeof window.setTimeout;
    window.clearTimeout = stolen as unknown as typeof window.clearTimeout;
    try {
      soon();
    } finally {
      [window.setTimeout, window.clearTimeout] = keep;
    }
    vi.advanceTimersByTime(150);
    expect(stolen).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
