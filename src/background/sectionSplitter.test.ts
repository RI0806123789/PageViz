import { describe, expect, it } from "vitest";
import { OPENING_FENCE, stripClosingFence } from "./codeFence";
import { SectionSplitter } from "./sectionSplitter";

// 文書全体を、指定の長さで区切って渡し、切り出された単位と残りを返す。
function run(doc: string, size: number, truncated = false) {
  const splitter = new SectionSplitter();
  const units: string[] = [];
  for (let i = 0; i < doc.length; i += size) units.push(...splitter.push(doc.slice(i, i + size)));
  const tail = splitter.finish(truncated);
  return { units, tail, emitted: splitter.emitted };
}

const HEAD = "<!doctype html><html><head><style>a{}</style></head><body><main><h1>題</h1>";
const A = "<section><p>A</p></section>";
const B = '<section class="x"><svg viewBox="0 0 1 1"></svg></section>';
const TAIL = "</main><script>1</script></body></html>";
const DOC = HEAD + A + B + TAIL;

describe("SectionSplitter", () => {
  it("最も外側の <section> が閉じるたびに、そこまでを 1 つの単位にする（最初の単位は、先頭から）", () => {
    const { units, tail, emitted } = run(DOC, DOC.length);
    expect(units).toEqual([HEAD + A, B]);
    expect(tail).toBe(TAIL);
    expect(emitted).toBe(2);
  });

  it("どんな長さで区切って渡しても、同じ結果になり、つなぐと元の文書に戻る", () => {
    const expected = run(DOC, DOC.length);
    for (const size of [1, 2, 3, 5, 11, 40]) {
      const { units, tail } = run(DOC, size);
      expect(units, `区切り ${size}`).toEqual(expected.units);
      expect(tail, `区切り ${size}`).toBe(expected.tail);
      expect(units.join("") + tail, `区切り ${size}`).toBe(DOC);
    }
  });

  it("単位は、その単位が完結した時点で出る（続きを待たない）", () => {
    const splitter = new SectionSplitter();
    expect(splitter.push(HEAD + "<section><p>A</p>")).toEqual([]);
    expect(splitter.push("</section><section>")).toEqual([HEAD + "<section><p>A</p></section>"]);
  });

  it("入れ子の <section> は、外側が閉じるまで 1 つの単位", () => {
    const nested = "<section><section>内</section><p>外</p></section>";
    const { units } = run(HEAD + nested + TAIL, 4);
    expect(units).toEqual([HEAD + nested]);
  });

  it("<section> の名前の一部だけが同じタグ（<sectionX>）や、大文字・属性・改行つきを、正しく扱う", () => {
    const doc = "<sectionX>no</sectionX><SECTION\n  id=a>yes</SECTION>";
    const { units, tail } = run(doc, 3);
    expect(units).toEqual(["<sectionX>no</sectionX><SECTION\n  id=a>yes</SECTION>"]);
    expect(tail).toBe("");
  });

  it("タグが途中で切れて届いても、読み違えない", () => {
    const splitter = new SectionSplitter();
    expect(splitter.push("<sect")).toEqual([]);
    expect(splitter.push("ion>a</sec")).toEqual([]);
    expect(splitter.push("tion>")).toEqual(["<section>a</section>"]);
  });

  it("対応する開きのない </section> は、数えない", () => {
    const { units, tail, emitted } = run("</section><p>x</p>", 4);
    expect(units).toEqual([]);
    expect(emitted).toBe(0);
    expect(tail).toBe("</section><p>x</p>");
  });

  it("<section> がなければ、単位は出ず、残りに全体が入る（呼び出し側が、一括の表示に戻す）", () => {
    const { units, tail, emitted } = run("<!doctype html><p>ok</p>", 5);
    expect(units).toEqual([]);
    expect(emitted).toBe(0);
    expect(tail).toBe("<!doctype html><p>ok</p>");
  });

  it("閉じていない <section> は、単位にならず、終わったときの残りに入る", () => {
    const { units, tail } = run(HEAD + A + "<section><p>途中", 7);
    expect(units).toEqual([HEAD + A]);
    expect(tail).toBe("<section><p>途中");
  });

  describe("HTML 字句の文脈（コメント・style/script・属性値・自己終了）", () => {
    it("HTML コメント内の <section> / </section> で深さを誤らず、後続の完結セクションや MAX_TOKENS 時も失わない", () => {
      const commented = `${HEAD}<!-- <section> コメント内 -->${A}<!-- </section> -->${B}<section><p>途中`;
      const { units, tail } = run(commented, 5, true);
      expect(units).toEqual([`${HEAD}<!-- <section> コメント内 -->${A}`, `<!-- </section> -->${B}`]);
      expect(tail).toBe("");
    });

    it("<style> や <script> 内の <section> / </section> 文字列で誤分割しない", () => {
      const withRaw =
        '<!doctype html><html><head><style>.x::before{content:"<section></section>"}</style></head><body><main>' +
        `<section><script>const tpl = "</section><section>";</script><p>本物</p></section>${TAIL}`;
      for (const size of [1, 4, 17]) {
        const { units, tail } = run(withRaw, size);
        expect(units, `区切り ${size}`).toHaveLength(1);
        expect(units[0]).toContain("<p>本物</p></section>");
        expect(tail).toBe(TAIL);
      }
    });

    it("引用符つきの属性値の中にある > や <section> で誤分割しない", () => {
      const attrDoc =
        `${HEAD}<section aria-label="A > B" data-note='</section><section>'><div title="<section>">中身</div></section>${B}${TAIL}`;
      for (const size of [1, 3, 13]) {
        const { units, tail } = run(attrDoc, size);
        expect(units, `区切り ${size}`).toEqual([
          `${HEAD}<section aria-label="A > B" data-note='</section><section>'><div title="<section>">中身</div></section>`,
          B,
        ]);
        expect(tail).toBe(TAIL);
      }
    });

    it("属性名の位置の余分な引用符は、属性名の一部（値の始まりではない）。単位の切り出しを止めない（#89）", () => {
      const doc = '<main><section><p class="a"">x</p></section><section>y</section><section>z</section></main>';
      for (const size of [1, 3, doc.length]) {
        const { units, tail, emitted } = run(doc, size);
        expect(units, `区切り ${size}`).toEqual(['<main><section><p class="a"">x</p></section>', "<section>y</section>", "<section>z</section>"]);
        expect(tail).toBe("</main>");
        expect(emitted).toBe(3);
      }
      // 属性名の先頭の引用符・自己終了の / の後ろの引用符も、同じ扱い
      const other = `<section><p 'a b="c">x</p><br/"><img/'></section>${A}`;
      expect(run(other, 2).units).toEqual([`<section><p 'a b="c">x</p><br/"><img/'></section>`, A]);
    });

    it("<section/> は HTML5 では自己終了せず開く。閉じタグが来るまで、1 つの単位に含める", () => {
      const selfClose = `${HEAD}<section/><p>中</p></section>${A}${TAIL}`;
      for (const size of [1, 5, 20]) {
        const { units, tail } = run(selfClose, size);
        expect(units, `区切り ${size}`).toEqual([`${HEAD}<section/><p>中</p></section>`, A]);
        expect(tail).toBe(TAIL);
      }
    });

    it("引用符なしの属性値の末尾の / は、値の一部（自己終了ではない）。値の中の / や引用符の文字も誤認しない", () => {
      const doc = `${HEAD}<section data-u=https://a.example/><p>中</p></section>${A}<section data-p=/a/b><p>次</p></section>${TAIL}`;
      for (const size of [1, 5, 20]) {
        const { units, tail } = run(doc, size);
        expect(units, `区切り ${size}`).toEqual([
          `${HEAD}<section data-u=https://a.example/><p>中</p></section>`,
          A,
          "<section data-p=/a/b><p>次</p></section>",
        ]);
        expect(tail).toBe(TAIL);
      }
    });
  });

  describe("コードフェンス", () => {
    it("フェンスの前の説明文も取り除く（互換モードになる生の文字を、先頭に出さない）", () => {
      const withFence = "以下に図解します。\n\n```html\n" + DOC + "\n```\n";
      for (const size of [1, 4, 9, withFence.length]) {
        const { units, tail } = run(withFence, size);
        expect(units[0]!.startsWith("<!doctype html>"), `区切り ${size}`).toBe(true);
        expect(units).toEqual([HEAD + A, B]);
        expect(tail).toBe(TAIL);
      }
    });

    it("フェンスがなく、説明文だけが前にあるときは、最初の HTML タグから始める", () => {
      const { units, tail } = run("図解です:\n" + DOC, 7);
      expect(units).toEqual([HEAD + A, B]);
      expect(tail).toBe(TAIL);
    });

    it("先頭のフェンス（```html5 等を含む）は取り除き、末尾のフェンスと補足文も残りから取り除く", () => {
      const { units, tail } = run("```html5\n" + DOC + "\n```\n以上の図解を生成しました。", 6);
      expect(units).toEqual([HEAD + A, B]);
      expect(tail).toBe(TAIL);
    });

    it("言語の指定がなくても、取り除く", () => {
      expect(run("```\n" + DOC + "```\n", 4).units).toEqual([HEAD + A, B]);
    });

    it("フェンスが 1 文字ずつ届いても、判断を誤らない（判断できるまで、単位を出さない）", () => {
      const splitter = new SectionSplitter();
      const out: string[] = [];
      for (const ch of "```html\n" + DOC) out.push(...splitter.push(ch));
      expect(out).toEqual([HEAD + A, B]);
    });

    it("前置きの文の中のタグ名を、本文の始まりと取り違えない（フェンスが後の差分で届いても。#88）", () => {
      const preamble = "以下は `<main class=\"viz-screen\">` を使った図解です。\n";
      const withFence = preamble + "```html\n" + DOC + "\n```\n";
      // 前置きの文だけが先に届き、フェンスの行が、後の差分に分かれて届く
      const splitter = new SectionSplitter();
      const out: string[] = [];
      for (const delta of [preamble, "``", "`html\n", DOC.slice(0, 40), DOC.slice(40)]) out.push(...splitter.push(delta));
      expect(out).toEqual([HEAD + A, B]);
      expect(splitter.finish(false)).toBe(TAIL);
      for (const size of [1, 4, 9, 30, withFence.length]) {
        const { units, tail } = run(withFence, size);
        expect(units, `区切り ${size}`).toEqual([HEAD + A, B]);
        expect(tail, `区切り ${size}`).toBe(TAIL);
      }
    });

    it("フェンスがなく、前置きの文の中にタグ名があっても、行頭の文書の始まりから始める（#88）", () => {
      const doc = "`<section>` ごとに分けた図解です。\n" + DOC;
      for (const size of [1, 7, doc.length]) {
        const { units, tail } = run(doc, size);
        expect(units, `区切り ${size}`).toEqual([HEAD + A, B]);
        expect(tail, `区切り ${size}`).toBe(TAIL);
      }
    });

    it("フェンスがなければ、先頭の空白だけ取り除き、本文は変えない", () => {
      expect(run("\n  " + DOC, 9).units).toEqual([HEAD + A, B]);
    });

    it("同じ差分に、行頭の文書の始まりとフェンスの行があれば、フェンスの後ろから始める", () => {
      expect(new SectionSplitter().push(`次の形で書きます。\n<main>\n\`\`\`html\n${A}`)).toEqual([A]);
    });
  });

  describe("途中で打ち切られた（truncated）", () => {
    it("届いた単位は出ており、書きかけの残りは、捨てる（途中の要素や script を出さない）", () => {
      const doc = HEAD + A + "<section><p>書き</p>";
      const { units, tail } = run(doc, 8, true);
      expect(units).toEqual([HEAD + A]);
      expect(tail).toBe("");
    });

    it("単位が 1 つもなくても、落ちない", () => {
      const { units, tail } = run("<!doctype html><sec", 4, true);
      expect(units).toEqual([]);
      expect(tail).toBe("");
    });
  });

  it("何も届かないまま終わっても、落ちない", () => {
    expect(new SectionSplitter().finish(false)).toBe("");
  });
});

// ---------- 旧実装との比較（#104） ----------
// 前置きの判定を、「届くたびに、全体を正規表現で調べ直す」方法から、「届いた分だけを 1 回読む」方法へ変えた。
// 区切り方まで含めて、結果が同じであることを確かめる（フェンスと文書の始まりのどちらを採るかは、区切り方で変わる）。

const LEGACY_PREAMBLE_FENCE = /(?:^|\n)[ \t]*`{3,}[^\r\n`]*\r?\n/;
const LEGACY_DOCUMENT_START = /(?:^|\n)[ \t]*(<(?:!doctype\b|(?:html|head|body|main|section)[\s/>]))/i;
const LEGACY_FIRST_TAG = /<(?:!doctype\b|[a-z][a-z0-9-]*[\s/>])/i;

function legacyBody(buffer: string): string | undefined {
  const text = buffer.trimStart();
  if (text.startsWith("<")) return text;
  const fence = LEGACY_PREAMBLE_FENCE.exec(text);
  if (fence) return text.slice(fence.index + fence[0].length);
  const start = LEGACY_DOCUMENT_START.exec(text);
  return start ? text.slice(start.index + start[0].length - start[1]!.length) : undefined;
}

// 区切った差分を順に渡したときの、前置きを除いた全体（旧実装）。
function legacyDocument(deltas: string[]): string {
  let buffer = "";
  let body: string | undefined;
  for (const delta of deltas) {
    if (body !== undefined) {
      body += delta;
      continue;
    }
    buffer += delta;
    body = legacyBody(buffer);
  }
  if (body === undefined) {
    const text = buffer.trimStart();
    const tag = LEGACY_FIRST_TAG.exec(text);
    body = tag ? text.slice(tag.index) : text.replace(OPENING_FENCE, "");
  }
  return stripClosingFence(body);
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

describe("前置きの判定: 旧実装（正規表現）との比較", () => {
  // フェンス・文書の始まりの候補と、その一部だけのもの。"/" は単独では入れない（</section> を作らないため）
  const PARTS = [
    "`", "``", "```", "\n", "\n", "\n", "\r", "\r\n", " ", "\t", "\u3000", "\u00a0", "\f", "\v", "\ufeff", "\u2028",
    "<", "<", "!doc", "!DOCTYPE", "type", "html", "HEAD", "body", "main", "Main", "section", "sect", "ion",
    "<main/", ">", "a", "x", "_", "5", "-", "。", "\u017f", "\u0130", "<p", "<!doctype", "<section ",
    // 行全体（フェンスと文書の始まりが、同じ入力に並びやすくする）
    "\n```html\n", "\n  ```\r\n", "\n<main>", "\n\t<!doctype html>",
  ];

  it("フェンス・文書の始まりを組み合わせた入力を、ランダムに区切っても、結果が同じ", () => {
    const next = random(104);
    for (let i = 0; i < 60_000; i += 1) {
      const count = Math.floor(next() * 12);
      let text = "";
      for (let j = 0; j < count; j += 1) text += PARTS[Math.floor(next() * PARTS.length)]!;
      const deltas: string[] = [];
      const maxSize = 1 + Math.floor(next() * 40); // 1 文字ずつに近いものから、全体が 1 つに近いものまで
      for (let at = 0; at < text.length; ) {
        const size = Math.floor(next() * (maxSize + 1)); // 空の差分も混ぜる
        deltas.push(text.slice(at, at + size));
        at += size;
      }
      const splitter = new SectionSplitter();
      const units: string[] = [];
      for (const delta of deltas) units.push(...splitter.push(delta));
      expect([deltas, units.join("") + splitter.finish(false)]).toEqual([deltas, legacyDocument(deltas)]);
    }
  });
});

// ---------- 単位が出ないまま長く続いても、固まらない（#104） ----------
// 以前は、差分が届くたびに、たまった全体を調べ直す（前置きの判定）か、1 本の文字列にまとめ直す（本文の走査）ため、
// 文字数の 2 乗の時間がかかった（この入力では、数秒〜数十秒）。上限は、遅い環境でも超えない余裕を持たせてある。
describe("単位が出ないまま長く続く応答でも、線形時間で終わる", () => {
  const N = 1_000_000; // API_MAX_RESPONSE_CHARS
  const LIMIT_MS = 1500;
  const CHUNK = 100;

  const hostile: Record<string, string> = {
    "改行のない平文": "a".repeat(N),
    "短い行の平文": "説明の文です。\n".repeat(N / 8),
    "改行と大量の空白": `\n${" ".repeat(99)}`.repeat(N / 100),
    "先頭から空白と改行だけ": " \n".repeat(N / 2),
    "改行のないコードフェンスの言語名": `前置き\n\`\`\`${"x".repeat(N)}`,
    "` が続くだけの行": `前置き\n${"`".repeat(N)}`,
    "文書の始まりに似た行の繰り返し": "a\n<sectio\n".repeat(N / 10),
    "閉じない <section>": `<section>${"図".repeat(N)}`,
    "<section> のない HTML": `<main>${"<p>図解</p>".repeat(N / 9)}`,
  };

  it.each(Object.entries(hostile))("%s", (_name, text) => {
    const splitter = new SectionSplitter();
    let units = 0;
    const start = performance.now();
    for (let i = 0; i < text.length; i += CHUNK) units += splitter.push(text.slice(i, i + CHUNK)).length;
    const elapsed = performance.now() - start;
    expect(units).toBe(0);
    expect(elapsed).toBeLessThan(LIMIT_MS);
  });
});
