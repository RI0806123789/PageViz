import { describe, expect, it } from "vitest";
import { CLOSING_FENCE, OPENING_FENCE, stripCodeFence } from "./codeFence";

describe("stripCodeFence", () => {
  it("```html で囲まれていれば中身だけを返す", () => {
    expect(stripCodeFence("```html\n<p>a</p>\n```")).toBe("<p>a</p>");
  });

  it("数字や記号つきの言語名（```html5）、1 行フェンス、前後の短い説明文にも対応する", () => {
    expect(stripCodeFence("```html5\n<p>a</p>\n```")).toBe("<p>a</p>");
    expect(stripCodeFence("```html <p>a</p>```")).toBe("<p>a</p>");
    expect(stripCodeFence("以下が図解です:\n```html\n<!doctype html><p>a</p>\n```\n以上です。")).toBe(
      "<!doctype html><p>a</p>",
    );
  });

  it("生の HTML の中にある <pre>```...```</pre> は誤って剥がさない", () => {
    const rawHtml = "<!doctype html><html><body><pre>\n```js\nconst x = 1;\n```\n</pre></body></html>";
    expect(stripCodeFence(rawHtml)).toBe(rawHtml);
  });

  it("囲まれていなければそのまま返す", () => {
    expect(stripCodeFence("  <p>a</p>  ")).toBe("<p>a</p>");
  });
});

describe("逐次の表示で使う、先頭・末尾の定義", () => {
  it("先頭は、言語名（数字・記号つきも）と改行までに一致する", () => {
    expect("```html\n<p>".replace(OPENING_FENCE, "")).toBe("<p>");
    expect("```html5\r\n<p>".replace(OPENING_FENCE, "")).toBe("<p>");
    expect("```\n<p>".replace(OPENING_FENCE, "")).toBe("<p>");
    expect("<p>```html\n".replace(OPENING_FENCE, "")).toBe("<p>```html\n");
  });

  it("末尾は、直前の改行と、閉じフェンス後の補足文までに一致する（生 HTML 内の <pre>```...```</pre> は壊さない）", () => {
    expect("</html>\n```\n".replace(CLOSING_FENCE, "")).toBe("</html>");
    expect("</html>```".replace(CLOSING_FENCE, "")).toBe("</html>");
    expect("</html>\n```\n以上が図解です。\n補足メモ".replace(CLOSING_FENCE, "")).toBe("</html>");
    expect("<pre>```js\nx\n```</pre>".replace(CLOSING_FENCE, "")).toBe("<pre>```js\nx\n```</pre>");
  });
});
