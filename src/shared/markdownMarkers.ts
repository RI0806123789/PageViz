// 抽出した本文（content/serialize.ts が作る簡易 Markdown）の、行頭の記号の定義。書き出す側と、構成を数える側
// （background/structure.ts）が、同じ定義を使う（#319）。DOM にも拡張機能の API にも触れない。
//
// 条件は 2 通りあり、拾う広さが違う。
//  - 構造として数える条件（matchHeading・isListLine と、structure.ts の表・フェンス）: 行の形がそろったものだけ。
//  - 打ち消す条件（looksLikeStructure）: ページの文字が構造と読まれうる行。広めに拾う（| と > は後ろに空白がなくても）。
//    拾いすぎても \ が 1 つ増えるだけだが、漏れると、本文が見出し・表・箇条書きとして数えられる（#305）。
//    数える条件を広げるときは、打ち消す条件がそれを含んだままにする。

const MAX_HEADING_LEVEL = 6;
const HEADING_MARKS = `#{1,${MAX_HEADING_LEVEL}}`;
const HEADING_START = new RegExp(`^${HEADING_MARKS} `);
const HEADING_LINE = new RegExp(`^(${HEADING_MARKS})\\s+(.+)$`);
// 箇条書きの記号（- 、1. 、-2. ）の後ろは、空白か行末（中身のない項目）。
const LIST_LINE = /^(?:-|-?\d+\.)(?: |$)/;

/** 書き出した見出しの行（# と半角の空白で始まる）か。 */
export function startsWithHeading(line: string): boolean {
  return HEADING_START.test(line);
}

/** 見出しの行なら、深さ（# の数）と文字。そうでなければ null。 */
export function matchHeading(line: string): { level: number; text: string } | null {
  const match = HEADING_LINE.exec(line);
  return match ? { level: match[1]!.length, text: match[2]! } : null;
}

/** 箇条書きの項目の行（記号だけの行を含む）か。字下げは、呼び出し側で扱う。 */
export function isListLine(line: string): boolean {
  return LIST_LINE.test(line);
}

/** ページの文字をそのまま 1 行で出すと、見出し・コードフェンス・表・引用・箇条書きと読まれうるか。 */
export function looksLikeStructure(line: string): boolean {
  return startsWithHeading(line) || line.startsWith("```") || line.startsWith("|") || line.startsWith(">") || isListLine(line);
}
