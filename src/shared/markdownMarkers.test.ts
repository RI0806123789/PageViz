// 行頭の記号の定義（#319）。書き出す側（content/serialize.ts）が打ち消す範囲が、数える側（background/structure.ts）の
// 条件を含むことも確かめる。
import { describe, expect, it } from "vitest";
import { analyzeStructure } from "../background/structure";
import { extractPage } from "../content/extract";
import { isListLine, looksLikeStructure, matchHeading, startsWithHeading } from "./markdownMarkers";

describe("見出しの行", () => {
  it.each([1, 6])("# が %i 個なら、見出し", (level) => {
    const line = `${"#".repeat(level)} 題`;
    expect(startsWithHeading(line)).toBe(true);
    expect(matchHeading(line)).toEqual({ level, text: "題" });
    expect(looksLikeStructure(line)).toBe(true);
  });

  it.each(["#", "#タグ", "####### 七つ"])("%j は、見出しでない", (line) => {
    expect(startsWithHeading(line)).toBe(false);
    expect(matchHeading(line)).toBeNull();
    expect(looksLikeStructure(line)).toBe(false);
  });
});

describe("箇条書きの行", () => {
  it.each(["-", "- a", "3. c", "12.", "-2.", "-2. a"])("%j は、項目の行（記号だけ・負の番号を含む）", (line) => {
    expect(isListLine(line)).toBe(true);
    expect(looksLikeStructure(line)).toBe(true);
  });

  it.each(["--", "-a", "-5 度", "1.5 倍", "1.a", "1) a", ". a", "  - a"])("%j は、項目の行でない", (line) => {
    expect(isListLine(line)).toBe(false);
    expect(looksLikeStructure(line)).toBe(false);
  });
});

describe("打ち消す条件と、数える条件", () => {
  it.each(["|", "|a", ">", ">a", "```", "````md", "```inline```"])("%j は、打ち消す", (line) => {
    expect(looksLikeStructure(line)).toBe(true);
  });

  it("構成の集計に影響する行は、すべて打ち消す", () => {
    const marks = ["", "#", "##", "######", "#######", "-", "--", "1.", "-2.", "+", "*", "|", ">", "`", "``", "```", "````", "\\"];
    const lines = marks.flatMap((mark) => ["", " "].flatMap((gap) => ["", "a", "|", "```"].map((rest) => `${mark}${gap}${rest}`.trim())));
    const baseline = analyzeStructure("段落\n# 後");
    // 後ろの行も見るので、コードフェンスを開く行（後ろの見出しが数えられなくなる）も、影響する行に入る。
    const affecting = lines.filter((line) => JSON.stringify(analyzeStructure(`${line}\n# 後`)) !== JSON.stringify(baseline));
    expect(affecting.length).toBeGreaterThan(20);
    expect(affecting.filter((line) => !looksLikeStructure(line))).toEqual([]);
  });
});

describe("書き出しから集計まで", () => {
  function outline(html: string, fill?: string) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (fill !== undefined) doc.querySelector("p")!.textContent = fill;
    const { text } = extractPage(doc);
    return { text, structure: analyzeStructure(text) };
  }

  it.each(["-", "-2.", "-2. 古い値", "# a", "###### 六", "```", "````python", "|", "| a |", "> x"])(
    "段落の %j は、構造として数えない",
    (body) => {
      const { structure } = outline("<p></p><h2>後</h2>", body);
      expect(structure).toMatchObject({ headingTotal: 1, tableCount: 0, listCount: 0 });
    },
  );

  it("字下げした見出し・段落・コードがあっても、同じリストのまま", () => {
    const { structure } = outline("<ul><li>親<h3>節</h3><p>続き</p><pre>- コード</pre></li><li>次</li></ul>");
    expect(structure).toMatchObject({ headingTotal: 1, tableCount: 0, listCount: 1 });
  });

  it("中の ``` より長いフェンスで囲み、中の行は数えない", () => {
    const { text, structure } = outline("<pre>```\n# コード\n- x\n````\n| y |</pre><h2>後</h2>");
    expect(text.startsWith("`````\n")).toBe(true);
    expect(structure).toMatchObject({ headingTotal: 1, tableCount: 0, listCount: 0 });
  });
});
