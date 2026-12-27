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
  const blocks = normalizeNewlines(buffer, options.flush === true).split("\n\n");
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
   * "too-large": 区切りの空行が届かないまま、残りが上限を超えた。
   * "incomplete": 終端に、書きかけの行だけが残った（flushSseEvents）。
   */
  status: "ok" | "too-large" | "incomplete";
}

/**
 * 少しずつ届く文字列をためて、完結したイベントを順に取り出す（#262。以前は、gemini.ts の読み込みの中にあった）。
 * 区切りの空行が届かないまま、大きなデータが続くと、毎回、全体を走査し直すことになる（二乗の時間）。上限で止める。
 */
export class SseEventBuffer {
  private readonly maxPendingChars: number;
  private pending = "";

  /** @param maxPendingChars 未完結のイベント（区切りが届いていない部分）の上限（文字数） */
  constructor(maxPendingChars: number) {
    this.maxPendingChars = maxPendingChars;
  }

  /** 届いた文字列を足し、完結したイベントを取り出す。 */
  push(text: string): SseBufferResult {
    const { events, rest } = takeSseEvents(this.pending + text);
    this.pending = rest;
    return rest.length > this.maxPendingChars ? { events: [], status: "too-large" } : { events, status: "ok" };
  }

  /** ストリームの終端。最後の文字列を足し、残りからイベントを取り出す。 */
  finish(text: string): SseBufferResult {
    const rest = this.pending + text;
    this.pending = "";
    if (rest.length > this.maxPendingChars) return { events: [], status: "too-large" };
    const { events, incomplete } = flushSseEvents(rest);
    return { events, status: incomplete ? "incomplete" : "ok" };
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
