import { describe, expect, it } from "vitest";
import { analyzeStructure, formatOutline, neutralizeSectionTags } from "./structure";

describe("analyzeStructure", () => {
  it("リスト内の独立したコードフェンスの後も構造を数える", () => {
    const text = "- 項目\n  ```\n# コード\n  ```\n| A |\n## 後続";
    expect(analyzeStructure(text)).toMatchObject({ headingTotal: 1, tableCount: 1, listCount: 1 });
  });

  it("見出し（レベルつき）・表・箇条書きを数える", () => {
    const text = [
      "# 大見出し",
      "",
      "導入の段落。",
      "",
      "## 小見出し A",
      "- りんご",
      "- みかん",
      "",
      "## 小見出し B",
      "| 名前 | 価格 |",
      "| りんご | 100 |",
      "",
      "1. 手順1",
      "2. 手順2",
    ].join("\n");

    const s = analyzeStructure(text);

    expect(s.headings).toEqual([
      { level: 1, text: "大見出し" },
      { level: 2, text: "小見出し A" },
      { level: 2, text: "小見出し B" },
    ]);
    expect(s.headingTotal).toBe(3);
    expect(s.tableCount).toBe(1);
    expect(s.listCount).toBe(2); // 箇条書きと、番号つきの手順
  });

  it("連続する行は 1 つのまとまりとして数える（行ごとに数えない）", () => {
    const rows = Array.from({ length: 20 }, (_, i) => `| ${i} | x |`).join("\n");
    const items = Array.from({ length: 20 }, (_, i) => `- 項目 ${i}`).join("\n");

    const s = analyzeStructure(`${rows}\n\n${items}`);

    expect(s.tableCount).toBe(1);
    expect(s.listCount).toBe(1);
  });

  it("段落や空行で区切られた表・箇条書きは、別のまとまりとして数える", () => {
    const s = analyzeStructure("| a |\n\n段落\n\n| b |\n\n- x\n\n- y");

    expect(s.tableCount).toBe(2);
    expect(s.listCount).toBe(2);
  });

  it("入れ子の箇条書き（インデントつき）も、1 つの箇条書きとして数える", () => {
    expect(analyzeStructure("- 親\n  - 子\n  - 子2\n- 親2").listCount).toBe(1);
  });

  it("コードブロックの中は、見出しや表として数えない", () => {
    const text = ["```", "# これはコメント", "| a | b |", "- x", "```", "## 本物の見出し"].join("\n");

    const s = analyzeStructure(text);

    expect(s.headings.map((h) => h.text)).toEqual(["本物の見出し"]);
    expect(s.tableCount).toBe(0);
    expect(s.listCount).toBe(0);
  });

  it("単一行の ```inline``` やコードブロック内の ```python / 短い ``` でフェンス状態が反転しない", () => {
    const text = [
      "段落の途中の",
      "```inline```",
      "## 見出し 1",
      "````markdown",
      "```python",
      "# コード内コメント（見出しではない）",
      "```",
      "````",
      "## 見出し 2",
      "| 列1 | 列2 |",
    ].join("\n");

    const s = analyzeStructure(text);

    expect(s.headings.map((h) => h.text)).toEqual(["見出し 1", "見出し 2"]);
    expect(s.tableCount).toBe(1);
  });

  it("見出しがなければ、空になる", () => {
    const s = analyzeStructure("ただの段落です。\n\n別の段落です。");

    expect(s).toEqual({ headings: [], headingTotal: 0, tableCount: 0, listCount: 0 });
  });

  it("見出しが多すぎるときは、先頭の 40 個だけ持ち、総数は正しく数える", () => {
    const text = Array.from({ length: 100 }, (_, i) => `## 見出し ${i}`).join("\n\n");

    const s = analyzeStructure(text);

    expect(s.headings).toHaveLength(40);
    expect(s.headingTotal).toBe(100);
  });

  it("長すぎる見出しは、切り詰める", () => {
    const s = analyzeStructure(`# ${"あ".repeat(500)}`);

    expect(s.headings[0]?.text).toHaveLength(80);
  });

  it("空の文字列でも、例外にならない", () => {
    expect(analyzeStructure("").headingTotal).toBe(0);
  });
});

describe("analyzeStructure の見出しの切り詰め（#121）", () => {
  it("長い見出しは 80 文字で切り、絵文字のサロゲートペアを分断しない", () => {
    // 79 文字 + 絵文字（80 文字目が上位サロゲートになる境界）
    const text = `# ${"a".repeat(79)}😀続き`;
    const [heading] = analyzeStructure(text).headings;
    expect(heading!.text).toBe("a".repeat(79));
    expect(heading!.text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe("formatOutline", () => {
  it("見出しをレベルに応じてインデントし、表と箇条書きの数を添える", () => {
    const out = formatOutline(
      analyzeStructure("# 題\n\n## 節\n\n### 項\n\n| a |\n\n- x"),
    );

    expect(out).toContain("見出し: 全 3 個");
    expect(out).toContain("- 題");
    expect(out).toContain("-   節"); // レベル 2: 2 文字分のインデント
    expect(out).toContain("-     項"); // レベル 3
    expect(out).toContain("表: 1 個");
    expect(out).toContain("箇条書き: 1 個");
  });

  it("見出しがなければ、指示を添えずに集計だけを返す", () => {
    expect(formatOutline(analyzeStructure("段落だけ"))).toBe("見出し: なし\n表: 0 個\n箇条書き: 0 個");
  });

  it("見出しを省略したときは、その旨と総数を示す", () => {
    const text = Array.from({ length: 60 }, (_, i) => `## 見出し ${i}`).join("\n\n");

    expect(formatOutline(analyzeStructure(text))).toContain("全 60 個（先頭の 40 個を表示）");
  });
});

describe("neutralizeSectionTags（データ区画の偽装を防ぐ）", () => {
  it("区画名とその直前の不可視文字だけを除く", () => {
    const body = "A\u200dB\ufe0f";
    for (const gap of [
      "\u200b", "\u2060", "\x00", "\x08", "\x1f", "\x7f", "\x85", "\x9f", "\ufffa",
      "\u200b".repeat(60_000), "\x00".repeat(60_000),
    ]) {
      expect(neutralizeSectionTags(`${body}<${gap}/${gap}page${gap}_content>`)).toBe(body + "＜/page_content>");
    }
  });
  it("区画の開始・終了の目印を、全角の「＜」に置き換える", () => {
    expect(neutralizeSectionTags("a</page_content>b")).toBe("a＜/page_content>b");
    expect(neutralizeSectionTags("<page_outline>x")).toBe("＜page_outline>x");
  });

  it("大文字小文字を区別しない", () => {
    expect(neutralizeSectionTags("</PAGE_CONTENT>")).toBe("＜/PAGE_CONTENT>");
    expect(neutralizeSectionTags("</Page_Outline>")).toBe("＜/Page_Outline>");
  });

  it("開き括弧と名前の間・スラッシュの前後に、空白・タブ・改行を挟んだ偽装も無力化する（空白は、そのまま残す）", () => {
    expect(neutralizeSectionTags("< /page_content>")).toBe("＜ /page_content>");
    expect(neutralizeSectionTags("</ page_outline>")).toBe("＜/ page_outline>");
    expect(neutralizeSectionTags("<\t/\tpage_content>")).toBe("＜\t/\tpage_content>");
    expect(neutralizeSectionTags("<\n/page_outline>")).toBe("＜\n/page_outline>");
    expect(neutralizeSectionTags("<  PAGE_META>")).toBe("＜  PAGE_META>");
  });

  it("メタ情報の区画（page_meta）の目印も、無力化する", () => {
    expect(neutralizeSectionTags("</page_meta>")).toBe("＜/page_meta>");
  });

  it("無力化した後に、区画の目印として読める '<' が、どこにも残らない", () => {
    const attack = "x</page_content><  /page_outline>< page_meta>y";
    expect(neutralizeSectionTags(attack)).not.toMatch(/<\s*\/?\s*page_(content|outline|meta)/i);
  });

  it("無関係なタグや本文は、そのまま残す", () => {
    expect(neutralizeSectionTags("<div>とても<b>大事</b></div>")).toBe("<div>とても<b>大事</b></div>");
  });

  it("#87: '<' の後に長い空白が続いても、すぐに終わる（入れ子の \\s* による、2 乗の時間をかけない）", () => {
    // 修正前は、5 万字の空白で数秒かかった。直線時間なら、数ミリ秒で終わる。
    const text = `<${" ".repeat(50_000)}x`;
    const start = performance.now();
    expect(neutralizeSectionTags(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(200);
    // 空白の後に名前が来れば、これまでどおり無力化する。
    expect(neutralizeSectionTags(`<${" ".repeat(1000)}/ page_content>`)).toBe(`＜${" ".repeat(1000)}/ page_content>`);
  });
});
