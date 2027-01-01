// 文字列の整形の、共通の部品（chrome.* にも DOM にも触れない）。

/** 例外の報告中に、文字列への変換で別の例外を起こさないようにする。 */
export function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "(表示できない値)";
  }
}

/**
 * 先頭から end 文字（UTF-16 のコード単位）までを切り出す。ただし、切り口が、サロゲートペア（絵文字など）の
 * 途中（上位サロゲートの直後）になるときは、その 1 文字手前で切る。分断された、壊れた文字を出さないため。
 * end が 0 以下なら空文字、text の長さ以上なら、text そのまま。
 */
export function sliceSafe(text: string, end: number): string {
  if (end <= 0) return "";
  if (end >= text.length) return text;
  const last = text.charCodeAt(end - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end);
}

// 長さで切るときに付ける印
export const ELLIPSIS = "…";

/**
 * max 文字（UTF-16 のコード単位。印を含む）以内に切り詰める。切ったときは、末尾に「…」を付ける。
 * 印も入らない上限（0 以下）なら、空文字（#296）。サロゲートペアを途中で分断しない（sliceSafe）。ページの題名・URL と、Gemini のエラー文の、両方で使う（#121）。
 */
export function clipWithEllipsis(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < ELLIPSIS.length) return "";
  return `${sliceSafe(text, max - ELLIPSIS.length)}${ELLIPSIS}`;
}
