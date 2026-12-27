// AGENTS.md は、CLAUDE.md の写し（Claude Code 以外のエージェント向け。#39）。片方だけを直すと、内容がずれ、
// 誤った前提で作業する原因になる。CLAUDE.md を直したら、`cp CLAUDE.md AGENTS.md` で写すこと。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// vitest は、リポジトリの直下で動く（drawio.test.mjs と同じく、cwd から探す）。
// 改行コード（作業コピーの CRLF）と先頭の BOM は、内容の違いとして扱わない。
const read = (name) =>
  fs.readFileSync(path.join(process.cwd(), name), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

/** 最初に違う行（1 始まり）と、その行の両方の内容。同じなら null。 */
function firstDifference(expected, actual) {
  const a = expected.split("\n");
  const b = actual.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return { line: i + 1, "CLAUDE.md": a[i] ?? "（ファイルの終わり）", "AGENTS.md": b[i] ?? "（ファイルの終わり）" };
  }
  return null;
}

describe("AGENTS.md", () => {
  it("CLAUDE.md と同じ内容である（ずれていたら `cp CLAUDE.md AGENTS.md` で写す）", () => {
    const claude = read("CLAUDE.md");
    expect(claude.length).toBeGreaterThan(1000); // 空の検査で素通りしない
    expect(firstDifference(claude, read("AGENTS.md")), "AGENTS.md が CLAUDE.md とずれています").toBeNull();
  });

  it("firstDifference は、最初に違う行と、行の過不足を示す", () => {
    expect(firstDifference("a\nb\nc", "a\nb\nc")).toBeNull();
    expect(firstDifference("a\nb\nc", "a\nB\nc")).toEqual({ line: 2, "CLAUDE.md": "b", "AGENTS.md": "B" });
    expect(firstDifference("a\nb", "a\nb\nc")).toEqual({ line: 3, "CLAUDE.md": "（ファイルの終わり）", "AGENTS.md": "c" });
    expect(firstDifference("a\nb\nc", "a\nb")).toEqual({ line: 3, "CLAUDE.md": "c", "AGENTS.md": "（ファイルの終わり）" });
  });
});
