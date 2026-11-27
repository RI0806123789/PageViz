import { describe, expect, it } from "vitest";
import { extractPage } from "./extract";

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("extractPage", () => {
  it("ナビ・フッター・スクリプト・フォームを除き、本文を残す", () => {
    const doc = parse(`
      <html><head><title>テスト記事</title></head><body>
        <nav>メニュー</nav>
        <script>alert(1)</script>
        <p>本文の段落です。</p>
        <form><p>検索フォーム</p></form>
        <footer>フッター</footer>
      </body></html>`);

    const page = extractPage(doc);

    expect(page.title).toBe("テスト記事");
    expect(page.text).toBe("本文の段落です。");
    expect(page.truncated).toBe(false);
  });

  it("見出し・リスト・表の構造を保つ", () => {
    const doc = parse(`
      <body>
        <h1>大見出し</h1>
        <h2>小見出し</h2>
        <ul><li>りんご</li><li>みかん</li></ul>
        <ol><li>手順1</li><li>手順2</li></ol>
        <table>
          <tr><th>名前</th><th>価格</th></tr>
          <tr><td>りんご</td><td>100</td></tr>
        </table>
      </body>`);

    const { text } = extractPage(doc);

    expect(text).toContain("# 大見出し");
    expect(text).toContain("## 小見出し");
    expect(text).toContain("- りんご\n- みかん");
    expect(text).toContain("1. 手順1\n2. 手順2");
    expect(text).toContain("| 名前 | 価格 |\n| りんご | 100 |");
  });

  it("main が十分な本文を持つ場合は main の中だけを使う", () => {
    const longText = "本文".repeat(150);
    const doc = parse(`
      <body>
        <div>サイドの文章</div>
        <main><p>${longText}</p></main>
      </body>`);

    const { text } = extractPage(doc);

    expect(text).toBe(longText);
  });

  it("記事内の header（見出し）は残し、記事外の header は除く", () => {
    const doc = parse(`
      <body>
        <header>サイトのヘッダー</header>
        <article>
          <header><h1>記事タイトル</h1></header>
          <p>${"あ".repeat(250)}</p>
        </article>
      </body>`);

    const { text } = extractPage(doc);

    expect(text).toContain("# 記事タイトル");
    expect(text).not.toContain("サイトのヘッダー");
  });

  it("広告・Cookie 同意などのクラス名を持つ要素を除く", () => {
    const doc = parse(`
      <body>
        <div class="ad-banner advert">広告です</div>
        <div id="cookie-notice">Cookie を使用しています</div>
        <p>本文</p>
      </body>`);

    expect(extractPage(doc).text).toBe("本文");
  });

  it("画像の alt を残す", () => {
    const doc = parse(`<body><p>図：<img src="a.png" alt="売上の推移"> のとおり。</p></body>`);

    expect(extractPage(doc).text).toContain("[画像: 売上の推移]");
  });

  it("上限を超えたら段落の切れ目で切り、truncated を立てる", () => {
    const paragraph = "あ".repeat(100);
    const doc = parse(`<body>${`<p>${paragraph}</p>`.repeat(10)}</body>`);

    const page = extractPage(doc, 450);

    expect(page.truncated).toBe(true);
    expect(page.text.length).toBeLessThanOrEqual(450);
    expect(page.text.endsWith(paragraph)).toBe(true);
  });

  it("title が空なら h1 を使う", () => {
    const doc = parse(`<html><head></head><body><h1>見出しタイトル</h1><p>本文</p></body></html>`);

    expect(extractPage(doc).title).toBe("見出しタイトル");
  });

  it("body がない文書（frameset 等）でも例外にならない", () => {
    const doc = new DOMParser().parseFromString("<html><frameset></frameset></html>", "text/html");
    expect(() => extractPage(doc)).not.toThrow();
  });

  it("ノイズしかない main に騙されず、また複数の article が並ぶページではすべて抽出する", () => {
    const navNoise = "メニュー項目 ".repeat(50);
    const doc1 = parse(`<body><main><nav>${navNoise}</nav></main><p>本物の本文です。</p></body>`);
    expect(extractPage(doc1).text).toBe("本物の本文です。");

    const part1 = "記事1の本文。".repeat(25);
    const part2 = "記事2の本文。".repeat(25);
    const doc2 = parse(`<body><article><h2>記事1</h2><p>${part1}</p></article><article><h2>記事2</h2><p>${part2}</p></article></body>`);
    const extracted = extractPage(doc2).text;
    expect(extracted).toContain("## 記事1");
    expect(extracted).toContain("## 記事2");
  });

  it("display:none や visibility:hidden の非表示要素を除く", () => {
    const doc = parse(`
      <body>
        <p style="display: none">隠しテキスト1</p>
        <div style="color: red; visibility: hidden"><p>隠しテキスト2</p></div>
        <p>表示されている本文</p>
      </body>`);
    expect(extractPage(doc).text).toBe("表示されている本文");
  });

  it("見出し・表セル・ネストされたインライン要素でも <br> と img[alt] を保持する", () => {
    const doc = parse(`
      <body>
        <h1>前半<br><span>後半 <img alt="アイコン"></span></h1>
        <p><span>図: <img alt="グラフ"></span></p>
        <table>
          <tr><td>A<br>B</td><td>C | D</td></tr>
        </table>
      </body>`);
    const { text } = extractPage(doc);
    expect(text).toContain("# 前半 後半 [画像: アイコン]");
    expect(text).toContain("[画像: グラフ]");
    expect(text).toContain("| A B | C \\| D |");
  });

  it("入れ子の表の行を二重抽出せず、<pre> のインデントと内部バッククォート、空の親 li の子リストを崩さない", () => {
    const doc = parse(`
      <body>
        <table>
          <tr><td>外1</td><td><table><tr><td>内1</td><td>内2</td></tr></table></td></tr>
        </table>
        <pre>
  if (ok) {
    console.log(\`\`\`);
  }
</pre>
        <ul><li><ul><li>子項目</li></ul></li></ul>
      </body>`);
    const { text } = extractPage(doc);
    expect(text.match(/^\| /gm)).toHaveLength(1);
    expect(text).toContain("````\n  if (ok) {");
    expect(text).not.toContain("-   - 子項目");
    expect(text).toContain("  - 子項目");
  });

  it("<blockquote> は各行を引用にし、中の段落・リストも保つ。<hr> は無視する", () => {
    const doc = parse(`
      <body>
        <blockquote>
          <p>引用の段落</p>
          <ul><li>引用の項目A</li><li>引用の項目B</li></ul>
        </blockquote>
        <hr>
        <p>通常の段落</p>
      </body>`);
    const { text } = extractPage(doc);
    expect(text).toContain("> 引用の段落");
    expect(text).toContain("> - 引用の項目A");
    expect(text).toContain("> - 引用の項目B");
    expect(text).toContain("通常の段落");
    expect(text).not.toContain("hr");
  });

  it("ネストした順序つきリストは、番号を数え直し、深さをインデントで示す", () => {
    const doc = parse(`
      <body>
        <ol>
          <li>手順1<ol><li>下位A</li><li>下位B</li></ol></li>
          <li>手順2</li>
        </ol>
      </body>`);
    const { text } = extractPage(doc);
    expect(text).toContain("1. 手順1");
    expect(text).toContain("  1. 下位A");
    expect(text).toContain("  2. 下位B");
    expect(text).toContain("2. 手順2");
  });

  it("切り詰めで maxChars <= 0 やサロゲートペアの途中切断を起こさない", () => {
    const doc = parse("<body><p>あ😀い</p></body>");
    expect(extractPage(doc, 0)).toMatchObject({ text: "", truncated: true });
    expect(extractPage(doc, -5)).toMatchObject({ text: "", truncated: true });
    // "あ" (1) + "😀" (2 コードユニット): 上限 2 なら上位サロゲート単体を残さず "あ" で切る
    const cut = extractPage(doc, 2);
    expect(cut.text).toBe("あ");
    expect(cut.truncated).toBe(true);
  });
});
