import { describe, expect, it } from "vitest";
import { clickedLinkUrl } from "./guard";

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
});
