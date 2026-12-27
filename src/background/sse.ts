// Server-Sent Events（Gemini の :streamGenerateContent?alt=sse の応答）の解釈。DOM・通信に触れない純粋な処理。
//
// 応答は、空行で区切られたイベントの並びで、各イベントは "data: <JSON>" の行を持つ。
// 通信の区切りは、イベントの区切りとは無関係なので、読み込んだ文字列をためて、完結したイベントだけを取り出す。

function dataOf(block: string): string | null {
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line.startsWith("data:")) continue; // コメント（:）や、ほかのフィールドは使わない
    data.push(line.slice(5).replace(/^ /, ""));
  }
  return data.length ? data.join("\n") : null;
}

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
  const blocks = normalizeNewlines(buffer, options.flush === true).split("\n\n");
  const rest = blocks.pop() ?? "";

  const events: string[] = [];
  for (const block of blocks) {
    const event = dataOf(block);
    if (event !== null) events.push(event);
  }
  return { events, rest };
}

/**
 * ストリームの終端で、区切りの空行が届かないまま残った文字列から、イベントを取り出す（#95。以前は、gemini.ts が、
 * BOM の除去・改行の正規化を、takeSseEvents と別に書き直していた）。
 * @returns events: 残りに含まれていた、完結したとみなすイベントの data
 *          incomplete: 空行・コメント以外の行が残っていたのに、イベントが 1 つも取り出せなかった（"dat" のような、
 *                      書きかけの行で終わった）。呼び出し側は、途中で途切れた応答として扱う。
 */
export function flushSseEvents(rest: string): { events: string[]; incomplete: boolean } {
  const { events } = takeSseEvents(`${rest}\n\n`, { flush: true });
  const meaningful = normalizeNewlines(rest, true)
    .split("\n")
    .some((line) => line.trim() !== "" && !line.startsWith(":"));
  return { events, incomplete: meaningful && events.length === 0 };
}

export interface SseBufferResult {
  /** 完結したイベントの data。status が "ok" でなければ空 */
  events: string[];
  /**
   * "too-large": イベントが上限を超えた。
   * "incomplete": 終端に、書きかけの行だけが残った（flushSseEvents）。
   */
  status: "ok" | "too-large" | "incomplete";
}

/**
 * 少しずつ届く文字列をためて、完結したイベントを順に取り出す（#262。以前は、gemini.ts の読み込みの中にあった）。
 * 新しい部分だけを走査し、イベントが確定した時に一度だけ連結する（#213）。
 */
export class SseEventBuffer {
  private parts: string[] = [];
  private length = 0;
  private first = true;
  private afterCr = false;
  private afterNewline = false;
  private readonly maxPendingChars: number;

  constructor(maxPendingChars: number) {
    this.maxPendingChars = maxPendingChars;
  }

  private takeBlock(): string {
    const block = this.parts.join("");
    this.parts = [];
    this.length = 0;
    return block;
  }

  push(text: string): SseBufferResult {
    const events: string[] = [];
    if (!text) return { events, status: "ok" };
    if (this.first && text.startsWith("\uFEFF")) text = text.slice(1);
    this.first = false;

    // CR の時点で改行を確定し、チャンクをまたいで続く LF は読み飛ばす。
    if (this.afterCr && text.startsWith("\n")) text = text.slice(1);
    this.afterCr = text.endsWith("\r");
    let chunk = text.replace(/\r\n?/g, "\n");
    if (this.afterNewline) chunk = "\n" + chunk;
    // 最後の改行は、次の文字が届くまで区切りかどうか分からない。
    let start = 0;
    for (;;) {
      const boundary = chunk.indexOf("\n\n", start);
      this.afterNewline = boundary === -1 && start < chunk.length && chunk.endsWith("\n");
      const end = boundary === -1 ? chunk.length - Number(this.afterNewline) : boundary;
      this.length += end - start;
      if (this.length > this.maxPendingChars) return { events: [], status: "too-large" };
      if (end > start) this.parts.push(chunk.slice(start, end));
      if (boundary === -1) break;
      const event = dataOf(this.takeBlock());
      if (event !== null) events.push(event);
      start = boundary + 2;
    }
    return { events, status: "ok" };
  }

  finish(text: string): SseBufferResult {
    const result = this.push(text);
    if (result.status !== "ok") return result;
    const last = flushSseEvents(this.takeBlock());
    this.afterCr = this.afterNewline = false;
    this.first = true;
    if (last.incomplete) return { events: [], status: "incomplete" };
    return { events: result.events.concat(last.events), status: "ok" };
  }
}

// 先頭の UTF-8 BOM（\uFEFF）を取り除き（1 行目の "data:" の一致を妨げないため）、改行を \n にそろえる。
// 改行は、\r\n・\r・\n のいずれでもよい。
// ストリームの途中では、末尾が単独の \r のとき次に \n が続いて 1 つの \r\n になるかもしれないので残すが、
// 直前も改行（\r\n\r・\r\r・\n\r）なら、次に何が来ても空行の区切り自体は確定しているので \n\n にする
// （次チャンク先頭に \n が来ても、空行として読み飛ばされる）。終端（flush）では末尾の \r も \n に確定させる。
function normalizeNewlines(buffer: string, flush: boolean): string {
  const stripped = buffer.startsWith("\uFEFF") ? buffer.slice(1) : buffer;
  return flush
    ? stripped.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    : stripped
        .replace(/\r\n/g, "\n")
        .replace(/\r(?!$)/g, "\n")
        .replace(/\n\r$/, "\n\n");
}
