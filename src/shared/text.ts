// 文字列の整形の、共通の部品（chrome.* にも DOM にも触れない）。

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
