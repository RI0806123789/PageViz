// Server-Sent Events（Gemini の :streamGenerateContent?alt=sse の応答）の解釈。DOM・通信に触れない純粋な処理。
//
// 応答は、空行で区切られたイベントの並びで、各イベントは "data: <JSON>" の行を持つ。
// 通信の区切りは、イベントの区切りとは無関係なので、読み込んだ文字列をためて、完結したイベントだけを取り出す。

export interface TakeSseOptions {
  /** ストリームの終端か。true なら、末尾の単独 \r も改行として確定させる。 */
  flush?: boolean;
}

/**
 * たまった文字列から、完結したイベントの data を取り出す。
 * @returns events: 完結したイベントの data（複数行の data は、改行でつなぐ。data のないイベントは含めない）
 *          rest: 区切りがまだ届いていない、残りの文字列（次の読み込みの先頭に足す）
 */
export function takeSseEvents(buffer: string, options: TakeSseOptions = {}): { events: string[]; rest: string } {
  // 先頭に UTF-8 BOM（\uFEFF）が付いている場合は取り除く（1 行目の "data:" の一致を妨げないため）。
  const stripped = buffer.startsWith("\uFEFF") ? buffer.slice(1) : buffer;
  // 改行は、\r\n・\r・\n のいずれでもよい。
  // ストリームの途中では、末尾が単独の \r のとき次に \n が続いて 1 つの \r\n になるかもしれないので残すが、
  // 直前も改行（\r\n\r・\r\r・\n\r）なら、次に何が来ても空行の区切り自体は確定しているので \n\n にする
  // （次チャンク先頭に \n が来ても、空行として読み飛ばされる）。終端（flush）では末尾の \r も \n に確定させる。
  const normalized = options.flush
    ? stripped.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    : stripped
        .replace(/\r\n/g, "\n")
        .replace(/\r(?!$)/g, "\n")
        .replace(/\n\r$/, "\n\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";

  const events: string[] = [];
  for (const block of blocks) {
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue; // コメント（:）や、ほかのフィールドは使わない
      data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0) events.push(data.join("\n"));
  }
  return { events, rest };
}
