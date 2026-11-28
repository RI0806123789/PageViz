// モデルが、HTML 全体をコードフェンスで囲んで返す場合の処理。
// 一括の表示（応答が揃ってから、中身を取り出す）と、逐次の表示（先頭・末尾を、届いた分から取り除く）の
// 両方で、同じ定義を使う。言語名は、```html5 のように数字・記号を含むものも許す。

// 逐次の表示で、先頭の ```html 行（3 個以上の ` と言語名・属性・改行まで）。
export const OPENING_FENCE = /^`{3,}[^\r\n`]*\r?\n/;
// 逐次の表示で、末尾の ``` 行（および閉じフェンス後に続く、HTML タグを含まない補足文）。
// 生の HTML 内部の <pre>```...```</pre> は後ろに </pre>（<）が続くため一致しない。
export const CLOSING_FENCE = /\r?\n?[ \t]*`{3,}[ \t]*(?:\r?\n[^<]*)?$/;

// モデルがコードフェンスで囲って返した場合に、中身の HTML だけ取り出す。
// ```html5 等の言語名、1 行フェンス、フェンス前後の短い説明文にも対応する（生 HTML 内部の <pre>```...```</pre> は壊さない）。
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  // 全体がコードフェンスで囲まれている場合（複数行・1 行とも）
  const wholeMultiline = /^(`{3,})[^\r\n`]*\r?\n([\s\S]*?)\r?\n?\1$/.exec(trimmed);
  if (wholeMultiline) return wholeMultiline[2]!.trim();
  const wholeSingleLine = /^(`{3,})(?:[a-zA-Z0-9_+-]+[ \t]+)?([\s\S]+?)\1$/.exec(trimmed);
  if (wholeSingleLine) return wholeSingleLine[2]!.trim();

  // 先頭または末尾に説明文が付いていて、その中に HTML のコードフェンスがある場合
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) {
    const embeddedMultiline = /(?:^|\r?\n)[ \t]*(`{3,})[^\r\n`]*\r?\n([\s\S]*?)\r?\n?[ \t]*\1[ \t]*(?=\r?\n|$)/.exec(
      trimmed,
    );
    if (embeddedMultiline?.[2]?.includes("<")) return embeddedMultiline[2].trim();
    const embeddedSingleLine = /(`{3,})(?:[a-zA-Z0-9_+-]+[ \t]+)?([^\r\n]*<[^\r\n]*)\1/.exec(trimmed);
    if (embeddedSingleLine?.[2]) return embeddedSingleLine[2].trim();
  }
  return trimmed;
}
