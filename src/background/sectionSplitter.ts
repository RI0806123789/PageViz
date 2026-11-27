// 逐次の表示のための、HTML の「単位」の切り出し（DOM に触れない純粋な処理）。
//
// Gemini の応答は、少しずつ届く。部分的な HTML（閉じていないタグ）は、そのままでは描けないので、
// 最も外側の <section> ... </section> が閉じるたびに、そこまでを 1 つの「単位」として切り出す。
// 単位は、文書の連続した切片で、つなぐと元の文書に戻る（先頭の単位は、<head> や <main> などの前置きを含む）。
// 表示側（viewer）は、書きかけの文書へ、この順に追記する（document.write）ので、開いたままの入れ物
// （<main> など）の中に、後の単位が入り、一括で解釈したときと同じ構造になる。
//
// 単位を 1 つも切り出せなかった（<section> がない・閉じない）ときは、呼び出し側が一括の表示に戻す。

// <section ...> と </section>。<sectionX> などに誤一致しないよう、名前の直後は空白か > か / に限る。
const SECTION_TAG = /<(\/?)section(?=[\s>/])[^>]*>/gi;

// モデルが、全体をコードフェンスで囲んで返す場合がある（```html5 などの数字・記号つき言語名も許容）。
const OPENING_FENCE = /^```[A-Za-z0-9_+-]*[ \t]*\r?\n/;
const CLOSING_FENCE = /\r?\n?```\s*$/;

export class SectionSplitter {
  private buffer = "";
  /** buffer の中で、タグの走査が終わった位置（途中で切れたタグを、次の追加で、改めて読む） */
  private scanned = 0;
  /** 今、いくつの <section> の中にいるか */
  private depth = 0;
  private fenceChecked = false;
  /** これまでに切り出した単位の数 */
  emitted = 0;

  /** 届いた文字列を渡す。完結した単位が出来ていれば、順に返す。 */
  push(delta: string): string[] {
    this.buffer += delta;
    if (!this.fenceChecked && !this.checkFence()) return [];

    const units: string[] = [];
    let cut = 0; // buffer の先頭から、すでに切り出した位置
    SECTION_TAG.lastIndex = this.scanned;
    for (let match = SECTION_TAG.exec(this.buffer); match; match = SECTION_TAG.exec(this.buffer)) {
      this.scanned = SECTION_TAG.lastIndex;
      if (match[1] === "") {
        this.depth += 1;
      } else if (this.depth > 0) {
        this.depth -= 1; // 対応する開きのない </section> は、数えない
        if (this.depth === 0) {
          units.push(this.buffer.slice(cut, this.scanned));
          cut = this.scanned;
        }
      }
    }
    this.buffer = this.buffer.slice(cut);
    this.scanned -= cut;
    this.emitted += units.length;
    return units;
  }

  /**
   * 応答が終わった。まだ切り出していない残り（最後の単位より後ろの </main> や <script> など）を返す。
   * @param truncated 途中で打ち切られた。完結していない残りは、捨てる（書きかけの要素や、途中の script を出さない）。
   */
  finish(truncated: boolean): string {
    if (!this.fenceChecked) this.checkFence(true);
    if (truncated) return "";
    return this.buffer.replace(CLOSING_FENCE, "");
  }

  // 先頭のコードフェンスを取り除く。まだ判断できない（フェンスかもしれない短い文字列）なら false。
  private checkFence(final = false): boolean {
    const text = this.buffer.trimStart();
    if (!final) {
      if (text.length < 3) return false;
      if (text.startsWith("```") && !/\r?\n/.test(text)) return false; // フェンスの行が、まだ終わっていない
    }
    this.buffer = text.replace(OPENING_FENCE, "");
    this.scanned = 0;
    this.fenceChecked = true;
    return true;
  }
}
