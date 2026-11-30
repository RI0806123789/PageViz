import { describe, expect, it } from "vitest";
import { clickedAnchor, clickedAnchorId, clickedLinkUrl } from "./guard";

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

  it("リンクの外・href のない <a>・要素でない対象は、null", () => {
    expect(clickedLinkUrl(link('<p id="t">本文</p>', "#t"), base)).toBeNull();
    expect(clickedLinkUrl(link('<a id="t" name="anchor">x</a>', "#t"), base)).toBeNull();
    expect(clickedLinkUrl(null, base)).toBeNull();
    expect(clickedLinkUrl(window, base)).toBeNull();
  });

  it("clickedAnchorId: 同一文書内の #アンカー だけをデコードして返し、外部リンクや相対パスは null", () => {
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
