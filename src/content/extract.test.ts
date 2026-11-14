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
});
