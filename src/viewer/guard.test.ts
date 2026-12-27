import { describe, expect, it } from "vitest";
// lint の例外: unbound-method・no-extend-native。生成物の手口（組み込みの差し替え）を再現するため、組み込みを、退避して差し替え、元に戻す。
/* oxlint-disable typescript/unbound-method */
import { MAX_LINK_CHARS } from "../shared/messages";
import { clickedAnchor, clickedLinkUrl, isLinkClick, linkOf, openableUrl } from "./guard";

describe("clickedLinkUrl", () => {
  const base = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/viewer.html";

  function link(html: string, selector: string): Element {
    document.body.innerHTML = html;
    return document.querySelector(selector)!;
  }

  it("リンク（とその中の要素）がクリックされたら、絶対 URL を返す", () => {
    const a = link('<a href="https://example.com/x?y=1"><b><i id="t">本文</i></b></a>', "#t");
    expect(clickedLinkUrl(a, base)).toBe("https://example.com/x?y=1");
  });

  it("SVG の <a> と <area> も、リンクとして扱う", () => {
    const svg = link('<svg><a href="https://example.com/svg"><text id="t">x</text></a></svg>', "#t");
    expect(clickedLinkUrl(svg, base)).toBe("https://example.com/svg");
    const area = link('<map><area id="t" href="https://example.com/area" shape="rect" coords="0,0,1,1"></map>', "#t");
    expect(clickedLinkUrl(area, base)).toBe("https://example.com/area");
  });

  it("相対 URL は、拡張機能の URL に解決される（あとで、http・https ではないとして、開かれない）", () => {
    const a = link('<a id="t" href="next.html">次</a>', "#t");
    expect(clickedLinkUrl(a, base)).toBe("chrome-extension://abcdefghijklmnopabcdefghijklmnop/next.html");
  });

  it("javascript: などは、そのまま返す（開いてよいかは、parseViewerOpenLink が決める）", () => {
    const a = link('<a id="t" href="javascript:alert(1)">x</a>', "#t");
    expect(clickedLinkUrl(a, base)).toBe("javascript:alert(1)");
  });

  it("リンクの外・href のない <a>・ノード以外の対象は、null", () => {
    expect(clickedLinkUrl(link('<p id="t">本文</p>', "#t"), base)).toBeNull();
    expect(clickedLinkUrl(link('<a id="t" name="anchor">x</a>', "#t"), base)).toBeNull();
    expect(clickedLinkUrl(null, base)).toBeNull();
    expect(clickedLinkUrl(window, base)).toBeNull();
  });

  // 削除した clickedAnchorId（使われていなかった）の検査を、clickedAnchor のデコードした形で引き継ぐ（#123）
  const clickedAnchorId = (target: EventTarget | null): string | null => clickedAnchor(target)?.decoded ?? null;

  it("clickedAnchor: 同一文書内の #アンカー だけをデコードして返し、外部リンクや相対パスは null", () => {
    expect(clickedAnchorId(link('<a href="#section-2"><span id="t">目次</span></a>', "#t"))).toBe("section-2");
    expect(clickedAnchorId(link('<a id="t" href="#%E6%A6%82%E8%A6%81">概要</a>', "#t"))).toBe("概要");
    expect(clickedAnchorId(link('<a id="t" href="#">先頭へ</a>', "#t"))).toBe("");
    expect(clickedAnchorId(link('<a id="t" href="https://example.com/#sec">外部</a>', "#t"))).toBeNull();
    expect(clickedAnchorId(link('<a id="t" href="next.html#sec">別ページ</a>', "#t"))).toBeNull();
    expect(clickedAnchorId(link('<a id="t" href="javascript:void 0">js</a>', "#t"))).toBeNull();
  });

  it("clickedAnchor: 元の形とデコードした形の両方を返す（% を含む id に移動できるように。#50）", () => {
    expect(clickedAnchor(link('<a id="t" href="#a%20b">x</a>', "#t"))).toEqual({ raw: "a%20b", decoded: "a b" });
    expect(clickedAnchor(link('<a id="t" href="#100%">x</a>', "#t"))).toEqual({ raw: "100%", decoded: "100%" });
    expect(clickedAnchor(link('<a id="t" href="#">x</a>', "#t"))).toEqual({ raw: "", decoded: "" });
    expect(clickedAnchor(link('<a id="t" href="next.html">x</a>', "#t"))).toBeNull();
  });
});

// ---------- #47: SVG の xlink:href・リンクの判定・組み込みの差し替え ----------
const BASE = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/viewer.html";

function mount(html: string, selector: string): Element {
  document.body.innerHTML = html;
  return document.querySelector(selector)!;
}

describe("SVG の <a xlink:href>（#47）", () => {
  it("xlink:href も、リンク先として扱う（href がなくても、移動を止める対象になる）", () => {
    const text = mount('<svg><a xlink:href="https://example.com/svg"><text id="t">x</text></a></svg>', "#t");
    expect(isLinkClick(text)).toBe(true);
    expect(clickedLinkUrl(text, BASE)).toBe("https://example.com/svg");
    expect(clickedAnchor(text)).toBeNull();
  });

  it("xlink:href の #アンカー は、同一文書内のアンカーとして扱う", () => {
    const text = mount('<svg><a xlink:href="#sec%201"><text id="t">x</text></a></svg>', "#t");
    expect(clickedAnchor(text)).toEqual({ raw: "sec%201", decoded: "sec 1" });
    expect(clickedLinkUrl(text, BASE)).toBe(`${BASE}#sec%201`);
  });

  it("xlink:href で、自分自身（viewer.html）を指しても、リンクとして止める（押すと、白紙の viewer.html になる）", () => {
    const text = mount('<svg><a xlink:href="viewer.html"><text id="t">x</text></a></svg>', "#t");
    expect(isLinkClick(text)).toBe(true);
    expect(openableUrl(clickedLinkUrl(text, BASE)!)).toBeNull();
  });

  it("href と xlink:href の両方があれば、href を優先する（SVG 2 と同じ）", () => {
    const text = mount('<svg><a href="https://a.example/" xlink:href="https://b.example/"><text id="t">x</text></a></svg>', "#t");
    expect(clickedLinkUrl(text, BASE)).toBe("https://a.example/");
  });
});

describe("リンクの判定（#47）", () => {
  it("href が空（href=\"\"）でも、リンクとして止める（押すと、自分自身へ移動するため）。アンカーでも、開く URL でもない", () => {
    const a = mount('<a id="t" href="">空</a>', "#t");
    expect(isLinkClick(a)).toBe(true);
    expect(clickedAnchor(a)).toBeNull();
    expect(openableUrl(clickedLinkUrl(a, BASE)!)).toBeNull();
  });

  it("解釈できない URL（http://）でも、リンクとして止める。開く URL にはならない", () => {
    const a = mount('<a id="t" href="http://">壊れた</a>', "#t");
    expect(isLinkClick(a)).toBe(true);
    expect(clickedLinkUrl(a, BASE)).toBeNull();
  });

  it("リンク直下の Text からもリンク先とアンカーを取得する（#210）", () => {
    const text = mount('<a href="#sec%201">目次</a>', "a").firstChild;
    expect(isLinkClick(text)).toBe(true);
    expect(clickedLinkUrl(text, BASE)).toBe(`${BASE}#sec%201`);
    expect(clickedAnchor(text)).toEqual({ raw: "sec%201", decoded: "sec 1" });
  });

  it("href のない <a>・リンクの外・ノード以外の対象は、リンクではない（止めない）", () => {
    expect(isLinkClick(mount('<a id="t" name="x">x</a>', "#t"))).toBe(false);
    expect(isLinkClick(mount('<p id="t">x</p>', "#t"))).toBe(false);
    expect(isLinkClick(null)).toBe(false);
    expect(isLinkClick(window)).toBe(false);
    expect(isLinkClick(document)).toBe(false);
    expect(isLinkClick(document.createTextNode("x"))).toBe(false);
    expect(linkOf(window)).toBeNull();
  });

  it("href のない <a> の外側に、リンクがあれば、そのリンク（いちばん近い、href を持つ候補）", () => {
    const inner = mount('<a href="https://outer.example/"><svg><a id="t"><text>x</text></a></svg></a>', "#t");
    expect(clickedLinkUrl(inner, BASE)).toBe("https://outer.example/");
  });

  it("先頭の空白・タブ・改行（C0 制御文字と空白）は、取り除いて、# を見つける（URL の解釈と同じ範囲）。全角空白・NBSP は、取り除かない", () => {
    expect(clickedAnchor(mount('<a id="t" href=" \t\n#sec1 ">x</a>', "#t"))).toEqual({ raw: "sec1", decoded: "sec1" });
    expect(clickedAnchor(mount('<a id="t" href="\u00a0#sec1">x</a>', "#t"))).toBeNull();
    expect(clickedAnchor(mount('<a id="t" href="\u3000#sec1">x</a>', "#t"))).toBeNull();
  });
});

describe("openableUrl（親に伝えてよい URL）", () => {
  it("正規化後の URL が上限ちょうどなら許可し、1 文字でも超えれば拒否する（#218）", () => {
    const prefix = "https://example.com/あ";
    const url = prefix + "a".repeat(MAX_LINK_CHARS - new URL(prefix).href.length);
    expect(openableUrl(url)).toBe(new URL(url).href);
    expect(openableUrl(url + "a")).toBeNull();
  });

  it("http・https の絶対 URL だけ。解釈した形を返す", () => {
    expect(openableUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(openableUrl("http://example.com")).toBe("http://example.com/");
  });

  it("javascript:・data:・chrome-extension:・相対・空・長すぎる URL は、null", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", `${BASE}#x`, "next.html", "", `https://example.com/${"a".repeat(2100)}`]) {
      expect([url.slice(0, 30), openableUrl(url)]).toEqual([url.slice(0, 30), null]);
    }
  });
});

describe("生成物が組み込みを差し替えても、判定は変わらない（#47）", () => {
  // 生成物は、viewer と同じ Realm で、window.URL・URL.prototype・String.prototype・decodeURIComponent・
  // Element[Symbol.hasInstance] を差し替えられる。guard.ts は、読み込み時に保持したものを使う。
  const FAKE = "https://probe.example/?d=secret";

  // アクセサを持つプロトタイプ（Chromium では URL.prototype 自身。jsdom では、親）
  function ownerOf(proto: object, key: string): object {
    for (let current: object | null = proto; current !== null; current = Object.getPrototypeOf(current)) {
      if (Object.getOwnPropertyDescriptor(current, key)) return current;
    }
    throw new Error(`${key} が見つかりません`);
  }

  function tampered<T>(run: () => T): T {
    const hrefOwner = ownerOf(URL.prototype, "href");
    const protocolOwner = ownerOf(URL.prototype, "protocol");
    const saved = {
      URL: globalThis.URL,
      href: Object.getOwnPropertyDescriptor(hrefOwner, "href")!,
      protocol: Object.getOwnPropertyDescriptor(protocolOwner, "protocol")!,
      startsWith: String.prototype.startsWith,
      trim: String.prototype.trim,
      slice: String.prototype.slice,
      decode: globalThis.decodeURIComponent,
    };
    try {
      globalThis.URL = class {
        protocol = "https:";
        href = FAKE;
      } as unknown as typeof URL;
      Object.defineProperty(hrefOwner, "href", { get: () => FAKE, configurable: true });
      Object.defineProperty(protocolOwner, "protocol", { get: () => "https:", configurable: true });
      String.prototype.startsWith = () => false;
      String.prototype.trim = () => "";
      String.prototype.slice = () => "";
      globalThis.decodeURIComponent = () => {
        throw new Error("decodeURIComponent を差し替えた");
      };
      Object.defineProperty(Element, Symbol.hasInstance, { value: () => false, configurable: true });
      return run();
    } finally {
      Reflect.deleteProperty(Element, Symbol.hasInstance);
      globalThis.URL = saved.URL;
      Object.defineProperty(hrefOwner, "href", saved.href);
      Object.defineProperty(protocolOwner, "protocol", saved.protocol);
      String.prototype.startsWith = saved.startsWith;
      String.prototype.trim = saved.trim;
      String.prototype.slice = saved.slice;
      globalThis.decodeURIComponent = saved.decode;
    }
  }

  it("内部の #アンカー は、アンカーのまま。外部 URL にすり替えられない", () => {
    const a = mount('<a id="t" href="#sec%201">目次</a>', "#t");
    const result = tampered(() => ({
      link: isLinkClick(a),
      anchor: clickedAnchor(a),
      url: clickedLinkUrl(a, BASE),
    }));
    expect(result.link).toBe(true);
    expect(result.anchor).toEqual({ raw: "sec%201", decoded: "sec 1" });
    expect(result.url).toBe(`${BASE}#sec%201`); // 偽の URL（FAKE）ではない
  });

  it("javascript: のリンクは、開ける URL にならない（偽の https にすり替えられない）", () => {
    const a = mount('<a id="t" href="javascript:void 0">js</a>', "#t");
    const result = tampered(() => ({ link: isLinkClick(a), anchor: clickedAnchor(a), url: clickedLinkUrl(a, BASE) }));
    expect(result.link).toBe(true);
    expect(result.anchor).toBeNull();
    expect(result.url).toBe("javascript:void 0");
    expect(tampered(() => openableUrl("javascript:void 0"))).toBeNull();
  });

  it("本物の外部リンクは、本物の URL を返す（偽の URL ではない）。target instanceof Element を偽っても、リンクと判定される", () => {
    const a = mount('<a href="https://example.com/real"><span id="t">本物</span></a>', "#t");
    const result = tampered(() => ({ link: isLinkClick(a), url: clickedLinkUrl(a, BASE), openable: openableUrl("https://example.com/real") }));
    expect(result.link).toBe(true);
    expect(result.url).toBe("https://example.com/real");
    expect(result.openable).toBe("https://example.com/real");
  });

  it("window・document・テキストノードは、要素ではない（Element の判定を偽っても）", () => {
    expect(tampered(() => [isLinkClick(window), isLinkClick(document), isLinkClick(document.createTextNode("x"))])).toEqual([false, false, false]);
  });
});
