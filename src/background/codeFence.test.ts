import { describe, expect, it } from "vitest";
import { OPENING_FENCE, stripClosingFence, stripCodeFence } from "./codeFence";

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

  it("説明文の中の、1 行のフェンス（本文に ` を含んでもよい）と、改行つき（CRLF）のフェンス", () => {
    expect(stripCodeFence("図解です ```html <b>`x`</b>``` 以上")).toBe("<b>`x`</b>");
    expect(stripCodeFence("前置き\r\n```html\r\n<p>a</p>\r\n```\r\n後書き")).toBe("<p>a</p>");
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
    expect(stripClosingFence("</html>\n```\n")).toBe("</html>");
    expect(stripClosingFence("</html>```")).toBe("</html>");
    expect(stripClosingFence("</html>\n```\n以上が図解です。\n補足メモ")).toBe("</html>");
    expect(stripClosingFence("<pre>```js\nx\n```</pre>")).toBe("<pre>```js\nx\n```</pre>");
  });
});

// ---------- 旧実装（正規表現）との比較 ----------
// 以前の実装は、` を並べた入力で、文字数の 2 乗〜3 乗の時間がかかった（#47）。結果は同じであることを、短い入力を
// 総当たりに近い形で作って、旧実装と比べて確かめる。旧実装は、短い入力でだけ、基準として使う（長い入力では、使わない）。
const LEGACY_CLOSING_FENCE = /\r?\n?[ \t]*`{3,}[ \t]*(?:\r?\n[^<]*)?$/;

function legacyStripCodeFence(text: string): string {
  const trimmed = text.trim();
  const wholeMultiline = /^(`{3,})[^\r\n`]*\r?\n([\s\S]*?)\r?\n?\1$/.exec(trimmed);
  if (wholeMultiline) return wholeMultiline[2]!.trim();
  const wholeSingleLine = /^(`{3,})(?:[a-zA-Z0-9_+-]+[ \t]+)?([\s\S]+?)\1$/.exec(trimmed);
  if (wholeSingleLine) return wholeSingleLine[2]!.trim();
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) {
    const embeddedMultiline = /(?:^|\r?\n)[ \t]*(`{3,})[^\r\n`]*\r?\n([\s\S]*?)\r?\n?[ \t]*\1[ \t]*(?=\r?\n|$)/.exec(trimmed);
    if (embeddedMultiline?.[2]?.includes("<")) return embeddedMultiline[2].trim();
    const embeddedSingleLine = /(`{3,})(?:[a-zA-Z0-9_+-]+[ \t]+)?([^\r\n]*<[^\r\n]*)\1/.exec(trimmed);
    if (embeddedSingleLine?.[2]) return embeddedSingleLine[2].trim();
  }
  return trimmed;
}

// 乱数（再現できるよう、種を固定する。mulberry32）
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 小さな記号の集まり: ` を多めに、改行・CR・空白・タブ・<・>・言語名に使う文字・ほかの文字
const ALPHABET = ["`", "`", "`", "`", "\n", "\n", "\r", " ", "\t", "<", "<", ">", "h", "5", "-", "x", "。"];

function randomText(next: () => number, maxLength: number): string {
  const length = Math.floor(next() * (maxLength + 1));
  let text = "";
  for (let i = 0; i < length; i += 1) text += ALPHABET[Math.floor(next() * ALPHABET.length)]!;
  return text;
}

describe("旧実装（正規表現）との比較", () => {
  const CASES = 60_000;

  it(`stripCodeFence: ランダムな ${CASES} 通りの短い入力で、結果が同じ`, () => {
    const next = random(20261204);
    for (let i = 0; i < CASES; i += 1) {
      const text = randomText(next, 16);
      expect([text, stripCodeFence(text)]).toEqual([text, legacyStripCodeFence(text)]);
    }
  });

  it(`stripClosingFence: ランダムな ${CASES} 通りの短い入力で、結果が同じ`, () => {
    const next = random(47);
    for (let i = 0; i < CASES; i += 1) {
      const text = randomText(next, 16);
      expect([text, stripClosingFence(text)]).toEqual([text, text.replace(LEGACY_CLOSING_FENCE, "")]);
    }
  });

  it("stripCodeFence: 説明文・フェンス・HTML を組み合わせた入力でも、結果が同じ", () => {
    const parts = ["説明文\n", "```", "```html", "```html5\r\n", "\n", "\r\n", "<p>a</p>", "<b>", "</b>", "`", " ", "``", "````", "</html>", "\n```\n", "補足"];
    const next = random(1204);
    for (let i = 0; i < 30_000; i += 1) {
      let text = "";
      const count = Math.floor(next() * 7);
      for (let j = 0; j < count; j += 1) text += parts[Math.floor(next() * parts.length)]!;
      expect([text, stripCodeFence(text)]).toEqual([text, legacyStripCodeFence(text)]);
      expect([text, stripClosingFence(text)]).toEqual([text, text.replace(LEGACY_CLOSING_FENCE, "")]);
    }
  });
});

// ---------- 細工された入力で、固まらない（#47） ----------
// 以前の実装では、これらの入力は、数秒〜数分かかった。上限は、遅い環境でも超えない余裕を持たせてある（線形時間なら、数十 ms）。
describe("細工された入力でも、線形時間で終わる", () => {
  const N = 200_000;
  const LIMIT_MS = 1500;

  function timed(run: () => unknown): number {
    const start = performance.now();
    run();
    return performance.now() - start;
  }

  const hostile: Record<string, string> = {
    "` を並べた後ろに < （閉じのフェンス）": `${"`".repeat(N)}<`,
    "` を並べた後ろに < （全体の判定）": `前置き\n${"`".repeat(N)}<`,
    "``` と < を繰り返す（1 行のフェンス）": "```<".repeat(N / 4),
    "``` と空白を繰り返す": "``` ".repeat(N / 4),
    "``` と改行を繰り返す": "```\n".repeat(N / 4),
    "``` html と改行を繰り返す": "```html\n".repeat(N / 8),
    "開きだけが続き、閉じがない": `\`\`\`\n${"`".repeat(N)}x`,
    "長い開きと、長い本文の ` の連続": `${"`".repeat(N / 2)}\n${"`".repeat(N / 2 - 1)}x`,
    "1 行に、多数の ```a< が並ぶ": "```a<".repeat(N / 5) + "x",
    "< と ``` を交互に": "<```".repeat(N / 4),
  };

  it.each(Object.entries(hostile))("stripCodeFence: %s", (_name, text) => {
    expect(text.length).toBeGreaterThanOrEqual(N * 0.9);
    expect(timed(() => stripCodeFence(text))).toBeLessThan(LIMIT_MS);
  });

  it.each(Object.entries(hostile))("stripClosingFence: %s", (_name, text) => {
    expect(timed(() => stripClosingFence(text))).toBeLessThan(LIMIT_MS);
  });

  it("OPENING_FENCE: ` だけが続く先頭でも、固まらない", () => {
    expect(timed(() => "`".repeat(N).replace(OPENING_FENCE, ""))).toBeLessThan(LIMIT_MS);
  });
});
