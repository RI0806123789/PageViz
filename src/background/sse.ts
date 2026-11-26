// Server-Sent Events（Gemini の :streamGenerateContent?alt=sse の応答）の解釈。DOM・通信に触れない純粋な処理。
//
// 応答は、空行で区切られたイベントの並びで、各イベントは "data: <JSON>" の行を持つ。
// 通信の区切りは、イベントの区切りとは無関係なので、読み込んだ文字列をためて、完結したイベントだけを取り出す。

/**
 * たまった文字列から、完結したイベントの data を取り出す。
 * @returns events: 完結したイベントの data（複数行の data は、改行でつなぐ。data のないイベントは含めない）
 *          rest: 区切りがまだ届いていない、残りの文字列（次の読み込みの先頭に足す）
 */
export function takeSseEvents(buffer: string): { events: string[]; rest: string } {
  // 改行は、\r\n・\r・\n のいずれでもよい。（末尾が \r だけのときは、次に \n が続くかもしれないので、そのまま残す）
  const normalized = buffer.replace(/\r\n/g, "\n").replace(/\r(?!$)/g, "\n");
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
