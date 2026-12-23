// 逐次の表示のための、HTML の「単位」の切り出し（DOM に触れない純粋な処理）。
//
// Gemini の応答は、少しずつ届く。部分的な HTML（閉じていないタグ）は、そのままでは描けないので、
// 最も外側の <section> ... </section> が閉じるたびに、そこまでを 1 つの「単位」として切り出す。
// 単位は、文書の連続した切片で、つなぐと元の文書に戻る（先頭の単位は、<head> や <main> などの前置きを含む）。
// 表示側（viewer）は、書きかけの文書へ、この順に追記する（document.write）ので、開いたままの入れ物
// （<main> など）の中に、後の単位が入り、一括で解釈したときと同じ構造になる。
//
// 単位を 1 つも切り出せなかった（<section> がない・閉じない）ときは、呼び出し側が一括の表示に戻す。
//
// 字句の扱い（正規表現だけでは、コメントや文字列の中の "<section>"・属性値の中の ">" で深さを誤る）:
// 1 文字ずつ進む状態機械で、HTML コメント（<!-- ... -->）・rawtext 要素（<style> / <script> 等）・
// 属性値の引用符文字列（= の後ろの "..." / '...'）・自己終了（<section ... />）を見分ける。各文字を 1 回だけ読む線形時間。
import { assertNever } from "../shared/guards";
import { OPENING_FENCE, stripClosingFence } from "./codeFence";

// 中身の文字列を HTML タグとして解釈しない要素（対応する終了タグが現れるまで飛ばす）
const RAWTEXT_TAGS = new Set(["style", "script", "textarea", "title", "xmp"]);

type LexerState =
  | "data"
  | "tag-open"
  | "end-tag-open"
  | "tag-name"
  | "before-attr"
  | "attr-name"
  | "attr-double"
  | "attr-single"
  | "before-value"
  | "attr-unquoted"
  | "self-closing"
  | "markup-dec"
  | "bogus-comment"
  | "comment-start-dash"
  | "comment-start"
  | "comment-start-end"
  | "comment"
  | "comment-end-dash"
  | "comment-end"
  | "comment-end-bang"
  | "rawtext"
  | "rawtext-lt"
  | "rawtext-end-open"
  | "rawtext-end-rest";

// 前置き文の後ろにある、コードフェンスの行（行頭の ``` と言語名・改行まで）
const PREAMBLE_FENCE = /(?:^|\n)[ \t]*`{3,}[^\r\n`]*\r?\n/;
// フェンスのない前置き文のときの、文書の始まり: 行頭の <!doctype>・<html>・<head>・<body>・<main>・<section>。
// 前置きの文の中に書かれたタグ名（例: 「`<main class="viz-screen">` を使った図解です」）は、行頭にないので当たらない（#88）。
const DOCUMENT_START = /(?:^|\n)[ \t]*(<(?:!doctype\b|(?:html|head|body|main|section)[\s/>]))/i;
// 応答が終わっても、フェンスも文書の始まりも見つからないときの、最初の HTML タグ（<!doctype> を含む）
const FIRST_TAG = /<(?:!doctype\b|[a-z][a-z0-9-]*[\s/>])/i;

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isTagSpace(ch: string): boolean {
  return ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\f";
}

export class SectionSplitter {
  private buffer = "";
  /** buffer の中で、字句の走査が終わった位置（各文字を 1 回だけ読む） */
  private scanned = 0;
  /** 今、いくつの <section> の中にいるか */
  private depth = 0;
  private fenceChecked = false;
  private state: LexerState = "data";
  private isClosingTag = false;
  private tagName = "";
  private rawEndTag = "";
  private rawCandidate = "";
  /** これまでに切り出した単位の数 */
  emitted = 0;

  /** 届いた文字列を渡す。完結した単位が出来ていれば、順に返す。 */
  push(delta: string): string[] {
    this.buffer += delta;
    if (!this.fenceChecked && !this.checkFence()) return [];

    const units: string[] = [];
    let cut = 0; // buffer の先頭から、すでに切り出した位置
    const buf = this.buffer;
    const len = buf.length;

    const completeTag = (endIndex: number, selfClosing: boolean): void => {
      const name = this.tagName;
      if (this.isClosingTag) {
        this.state = "data";
        if (name === "section" && this.depth > 0) {
          this.depth -= 1; // 対応する開きのない </section> は、数えない
          if (this.depth === 0) {
            units.push(buf.slice(cut, endIndex));
            cut = endIndex;
          }
        }
        return;
      }
      // HTML では <section/> も自己終了にならず、開始タグとして開く（閉じタグが来るまで section の中になる）。
      // そのため selfClosing に関わらず深さを増やす（実際の DOM の入れ子と、深さをそろえる）。
      if (name === "section") {
        this.depth += 1;
      }
      if (!selfClosing && RAWTEXT_TAGS.has(name)) {
        this.rawEndTag = name;
        this.state = "rawtext";
      } else {
        this.state = "data";
      }
    };

    for (let i = this.scanned; i < len; i += 1) {
      const ch = buf[i]!;
      switch (this.state) {
        case "data":
          if (ch === "<") this.state = "tag-open";
          break;

        case "tag-open":
          if (ch === "!") {
            this.state = "markup-dec";
          } else if (ch === "?") {
            this.state = "bogus-comment";
          } else if (ch === "/") {
            this.state = "end-tag-open";
          } else if (isAsciiAlpha(ch.charCodeAt(0))) {
            this.isClosingTag = false;
            this.tagName = ch.toLowerCase();
            this.state = "tag-name";
          } else if (ch !== "<") {
            this.state = "data";
          }
          break;

        case "end-tag-open":
          if (isAsciiAlpha(ch.charCodeAt(0))) {
            this.isClosingTag = true;
            this.tagName = ch.toLowerCase();
            this.state = "tag-name";
          } else if (ch === ">") {
            this.state = "data";
          } else if (ch === "<") {
            this.state = "tag-open";
          } else {
            this.state = "bogus-comment";
          }
          break;

        case "tag-name":
          if (isTagSpace(ch)) {
            this.state = "before-attr";
          } else if (ch === "/") {
            this.state = "self-closing";
          } else if (ch === ">") {
            completeTag(i + 1, false);
          } else if (this.tagName.length < 16) {
            this.tagName += ch.toLowerCase();
          }
          break;

        case "before-attr":
          // 属性名の前（属性名の後ろ・引用符の値の後ろも、ここで扱う）。"=" の後ろでない引用符は、
          // HTML の仕様どおり属性名の一部とし、値の始まりとみなさない（#89。<p class="a""> で、次の引用符まで読み飛ばしていた）。
          if (ch === "/") {
            this.state = "self-closing";
          } else if (ch === "=") {
            this.state = "before-value";
          } else if (ch === ">") {
            completeTag(i + 1, false);
          } else if (!isTagSpace(ch)) {
            this.state = "attr-name";
          }
          break;

        case "attr-name":
          if (isTagSpace(ch)) {
            this.state = "before-attr";
          } else if (ch === "/") {
            this.state = "self-closing";
          } else if (ch === "=") {
            this.state = "before-value";
          } else if (ch === ">") {
            completeTag(i + 1, false);
          }
          break;

        case "before-value":
          // 属性値の先頭。引用符なら文字列、空白は読み飛ばし、それ以外は引用符なしの値（末尾の "/" も値の一部）。
          if (ch === '"') {
            this.state = "attr-double";
          } else if (ch === "'") {
            this.state = "attr-single";
          } else if (ch === ">") {
            completeTag(i + 1, false);
          } else if (!isTagSpace(ch)) {
            this.state = "attr-unquoted";
          }
          break;

        case "attr-unquoted":
          if (isTagSpace(ch)) {
            this.state = "before-attr";
          } else if (ch === ">") {
            completeTag(i + 1, false);
          }
          break;

        case "attr-double":
          if (ch === '"') this.state = "before-attr";
          break;

        case "attr-single":
          if (ch === "'") this.state = "before-attr";
          break;

        case "self-closing":
          // ">" 以外は、属性名の前として読み直す（引用符も、属性名の一部。#89）
          if (ch === ">") {
            completeTag(i + 1, true);
          } else {
            this.state = "before-attr";
            i -= 1;
          }
          break;

        case "markup-dec":
          if (ch === "-") {
            this.state = "comment-start-dash";
          } else if (ch === ">") {
            this.state = "data";
          } else {
            this.state = "bogus-comment";
          }
          break;

        case "bogus-comment":
          if (ch === ">") this.state = "data";
          break;

        case "comment-start-dash":
          if (ch === "-") {
            this.state = "comment-start";
          } else if (ch === ">") {
            this.state = "data";
          } else {
            this.state = "bogus-comment";
          }
          break;

        case "comment-start":
          if (ch === "-") {
            this.state = "comment-start-end";
          } else if (ch === ">") {
            this.state = "data";
          } else {
            this.state = "comment";
          }
          break;

        case "comment-start-end":
          if (ch === "-") {
            this.state = "comment-end";
          } else if (ch === ">") {
            this.state = "data";
          } else {
            this.state = "comment";
          }
          break;

        case "comment":
          if (ch === "-") this.state = "comment-end-dash";
          break;

        case "comment-end-dash":
          if (ch === "-") this.state = "comment-end";
          else this.state = "comment";
          break;

        case "comment-end":
          if (ch === ">") {
            this.state = "data";
          } else if (ch === "!") {
            this.state = "comment-end-bang";
          } else if (ch !== "-") {
            this.state = "comment";
          }
          break;

        case "comment-end-bang":
          if (ch === "-") {
            this.state = "comment-end-dash";
          } else if (ch === ">") {
            this.state = "data";
          } else {
            this.state = "comment";
          }
          break;

        case "rawtext":
          if (ch === "<") this.state = "rawtext-lt";
          break;

        case "rawtext-lt":
          if (ch === "/") {
            this.rawCandidate = "";
            this.state = "rawtext-end-open";
          } else if (ch !== "<") {
            this.state = "rawtext";
          }
          break;

        case "rawtext-end-open":
          if (isAsciiAlpha(ch.charCodeAt(0))) {
            this.rawCandidate += ch.toLowerCase();
            if (!this.rawEndTag.startsWith(this.rawCandidate)) {
              this.state = "rawtext";
            }
          } else if (this.rawCandidate === this.rawEndTag && ch === ">") {
            this.state = "data";
          } else if (this.rawCandidate === this.rawEndTag && (isTagSpace(ch) || ch === "/")) {
            this.state = "rawtext-end-rest";
          } else if (ch === "<") {
            this.state = "rawtext-lt";
          } else {
            this.state = "rawtext";
          }
          break;

        case "rawtext-end-rest":
          if (ch === ">") {
            this.state = "data";
          } else if (ch === "<") {
            this.state = "rawtext-lt";
          }
          break;

        default:
          // 状態を足したのに、ここの分岐を足し忘れると、型検査で見つかる（#121）。
          assertNever(this.state, "SectionSplitter の状態");
      }
    }

    this.scanned = len - cut;
    if (cut > 0) this.buffer = buf.slice(cut);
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
    return stripClosingFence(this.buffer);
  }

  // 先頭の前置き文とコードフェンスを取り除く（文書の始まりより前を捨てる）。
  // まだ判断できない（フェンスや文書の始まりが、まだ届いていない）なら false。
  // 例: "以下に図解します。\n```html\n<!doctype html>..."（前置き文を残すと、図解の先頭に、前置きの文とフェンスの行が出る）
  // 前置きの文の中のタグ名（"`<main>` を使った図解です"）を、本文の始まりと取り違えないよう、届いている途中は、
  // 行頭の文書の始まり（DOCUMENT_START）でだけ決める。フェンスの行が、後の差分で届くことがあるため（#88）。
  // 応答が終わったときだけ、行頭でない最初のタグも受け入れる（一括の表示の stripCodeFence に近づける）。
  private checkFence(final = false): boolean {
    const text = this.buffer.trimStart();
    let body: string | undefined;
    if (text.startsWith("<")) {
      body = text; // すでに HTML から始まっている（前置きなし）
    } else {
      const fence = PREAMBLE_FENCE.exec(text);
      if (fence) {
        body = text.slice(fence.index + fence[0].length);
      } else {
        const start = DOCUMENT_START.exec(text);
        if (start) body = text.slice(start.index + start[0].length - start[1]!.length);
      }
    }
    if (body === undefined) {
      if (!final) return false; // 前置きの途中かもしれない。次の追加を待つ。
      const tag = FIRST_TAG.exec(text);
      body = tag ? text.slice(tag.index) : text.replace(OPENING_FENCE, "");
    }
    this.buffer = body;
    this.scanned = 0;
    this.fenceChecked = true;
    return true;
  }
}
