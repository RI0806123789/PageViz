import { describe, expect, it } from "vitest";
import { formatSeconds, formatSummary, parseSummary, renderTable } from "./report.mjs";

describe("要約の書式と読み取り", () => {
  it("要約のようなログを無視し、最後の要約行を読む", () => {
    const log = "1 件失敗（2 件中）\r\nすべて成功（10 件）\r\nINFO 1 件失敗（2 件中）";
    expect(parseSummary(log)).toEqual({ total: 10, failed: 0 });
    expect(parseSummary("PASS  すべて成功（10 件）")).toBeNull();
  });

  it("検査なしを成功と表示しない", () => {
    const summary = formatSummary(0, 0);
    expect(summary).not.toContain("成功");
    expect(parseSummary(summary)).toEqual({ total: 0, failed: 0 });
  });

  it("すべて成功した要約を、書いたとおりに読み取れる", () => {
    expect(parseSummary(`PASS  a\n\n${formatSummary(35, 0)}\n`)).toEqual({ total: 35, failed: 0 });
  });

  it("失敗のある要約を、書いたとおりに読み取れる", () => {
    expect(parseSummary(`FAIL  a\n\n${formatSummary(35, 2)}\n`)).toEqual({ total: 35, failed: 2 });
  });

  it("要約がなければ（途中で落ちた・タイムアウト）、null", () => {
    expect(parseSummary("PASS  a\nPASS  b\n")).toBeNull();
    expect(parseSummary("")).toBeNull();
  });

  it("検査名に数字や「件」があっても、要約の行だけを読む", () => {
    const text = `PASS  3 件の検査が揃う\n${formatSummary(10, 0)}`;
    expect(parseSummary(text)).toEqual({ total: 10, failed: 0 });
  });
});

describe("renderTable", () => {
  it("名前をそろえ、成功は PASS・それ以外は FAIL、件数と時間を並べる", () => {
    const table = renderTable([
      { name: "ui", status: "成功", total: 49, failed: 0, ms: 12_345, attempts: 1 },
      { name: "extension", status: "失敗", total: 35, failed: 2, ms: 8_000, attempts: 1 },
    ]);
    const [first, second] = table.split("\n");
    // 名前は、いちばん長いもの（extension = 9 文字）にそろえ、そのあとに 2 空白
    expect(first).toMatch(/^PASS {2}ui {9}成功/);
    expect(first).toContain("49/49");
    expect(first).toContain("12.3 秒");
    expect(second).toContain("FAIL  extension  失敗");
    expect(second).toContain("33/35");
  });

  it("要約が読めなかったスイートは、件数を「-」にし、再実行したときは何回目かを示す", () => {
    const [row] = renderTable([{ name: "theme", status: "異常終了", total: null, failed: null, ms: 1_000, attempts: 2 }]).split("\n");
    expect(row).toContain("異常終了（2 回目で）");
    expect(row).toContain("-");
  });

  it("formatSeconds は小数 1 桁", () => {
    expect(formatSeconds(1_250)).toBe("1.3 秒");
  });
});
