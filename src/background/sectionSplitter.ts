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

// フェンスのない前置き文のときの、文書の始まり: 行頭の <!doctype>・<html>・<head>・<body>・<main>・<section>。
// 前置きの文の中に書かれたタグ名（例: 「`<main class="viz-screen">` を使った図解です」）は、行頭にないので当たらない（#88）。
const DOCUMENT_TAG = /^<(?:!doctype\b|(?:html|head|body|main|section)[\s/>])/i;
// DOCUMENT_TAG のタグ名。行頭の < から、このどれかの書き出しである間だけ、読み進める。
const DOCUMENT_TAG_NAMES = ["<!doctype", "<html", "<head", "<body", "<main", "<section"];
// 応答が終わっても、フェンスも文書の始まりも見つからないときの、最初の HTML タグ（<!doctype> を含む）
const FIRST_TAG = /<(?:!doctype\b|[a-z][a-z0-9-]*[\s/>])/i;

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isTagSpace(ch: string): boolean {
  return ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\f";
}

type PreambleState =
  | "leading" // 応答の先頭の、空白・改行の中
  | "indent" // 行頭の、空白・タブの中
  | "ticks" // 行頭の ` の連続の中
  | "info" // ``` の後ろ（言語名など）
  | "info-cr" // 言語名の後ろの CR
  | "tag" // 行頭の < から
  | "skip-line"; // この行は、フェンスでも文書の始まりでもない

// 前置き文とコードフェンスの後ろで、本文がどこから始まるかを探す。
// 本文の始まりは、① 応答の先頭（空白を除く）の "<"、② 行頭のコードフェンスの行の次、③ 行頭の文書の始まり。
// フェンスの行が、後の差分で届くことがあるので、行頭でない "<" では決めない（#88）。
// 届いた差分だけを 1 回読む（たまった全体を調べ直すと、差分のたびに先頭から走査し、文字数の 2 乗の時間がかかる。#104）。
class PreambleScanner {
  private state: PreambleState = "leading";
  private received = 0;
  private ticks = 0;
  private lineTag = "";
  private lineTagStart = 0;

  /** 本文の開始位置（最初の差分からの通し位置）を返す。まだ判断できないなら undefined。 */
  scan(delta: string): number | undefined {
    const base = this.received;
    this.received += delta.length;
    // 同じ差分の中に両方あれば、フェンスを優先する。そのため、文書の始まりが見つかっても、差分の終わりまで読む。
    let documentStart: number | undefined;

    for (let i = 0; i < delta.length; i += 1) {
      const ch = delta[i]!;
      switch (this.state) {
        case "leading":
          if (/\s/.test(ch)) break;
          if (ch === "<") return base + i; // すでに HTML から始まっている（前置きなし）
          this.state = "indent";
          i -= 1;
          break;

        case "indent":
          if (ch === "`") {
            this.ticks = 1;
            this.state = "ticks";
          } else if (ch === "<") {
            this.lineTag = ch;
            this.lineTagStart = base + i;
            this.state = "tag";
          } else if (ch !== " " && ch !== "\t" && ch !== "\n") {
            this.state = "skip-line";
          }
          break;

        case "ticks":
          if (ch === "`") {
            this.ticks += 1;
          } else {
            this.state = this.ticks >= 3 ? "info" : "skip-line";
            i -= 1;
          }
          break;

        case "info":
          if (ch === "\n") return base + i + 1;
          if (ch === "\r") this.state = "info-cr";
          else if (ch === "`") this.state = "skip-line";
          break;

        case "info-cr":
          if (ch === "\n") return base + i + 1;
          this.state = "skip-line";
          i -= 1;
          break;

        case "tag": {
          const next = this.lineTag + ch;
          const lower = next.toLowerCase();
          if (DOCUMENT_TAG_NAMES.some((name) => name.startsWith(lower))) {
            this.lineTag = next;
            break;
          }
          if (DOCUMENT_TAG.test(next)) documentStart ??= this.lineTagStart;
          this.state = "skip-line";
          i -= 1;
          break;
        }

        case "skip-line": {
          const newline = delta.indexOf("\n", i);
          if (newline === -1) {
            i = delta.length;
          } else {
            i = newline;
            this.state = "indent";
          }
          break;
        }

        default:
          assertNever(this.state, "前置きの判定の状態");
      }
    }

    // <!doctype は、後ろの文字がまだ届いていなくても、決められる
    if (this.state === "tag" && DOCUMENT_TAG.test(this.lineTag)) documentStart ??= this.lineTagStart;
    return documentStart;
  }
}

export class SectionSplitter {
  /** まだ切り出していない、受け取った文字列 */
  private buffer = "";
  /** 今、いくつの <section> の中にいるか */
  private depth = 0;
  /** 本文の始まりを探している間だけ、持つ */
  private preamble: PreambleScanner | null = new PreambleScanner();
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
    // 字句の走査は、まだ読んでいない部分（buffer の末尾）だけを読む。buffer を 1 文字ずつ読むと、連結でつながった
    // 文字列が、差分のたびに 1 本にまとめ直され、文字数の 2 乗の時間がかかる（#104）。
    let input = delta;
    if (this.preamble) {
      const bodyStart = this.preamble.scan(delta);
      if (bodyStart === undefined) return [];
      this.buffer = this.buffer.slice(bodyStart);
      input = this.buffer;
      this.preamble = null;
    }

    const units: string[] = [];
    let cut = 0; // buffer の先頭から、すでに切り出した位置
    const offset = this.buffer.length - input.length; // input が、buffer のどこから始まるか

    const completeTag = (endIndex: number, selfClosing: boolean): void => {
      const name = this.tagName;
      if (this.isClosingTag) {
        this.state = "data";
        if (name === "section" && this.depth > 0) {
          this.depth -= 1; // 対応する開きのない </section> は、数えない
          if (this.depth === 0) {
            units.push(this.buffer.slice(cut, endIndex));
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

    for (let i = 0; i < input.length; i += 1) {
      const ch = input[i]!;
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
            completeTag(offset + i + 1, false);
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
            completeTag(offset + i + 1, false);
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
            completeTag(offset + i + 1, false);
          }
          break;

        case "before-value":
          // 属性値の先頭。引用符なら文字列、空白は読み飛ばし、それ以外は引用符なしの値（末尾の "/" も値の一部）。
          if (ch === '"') {
            this.state = "attr-double";
          } else if (ch === "'") {
            this.state = "attr-single";
          } else if (ch === ">") {
            completeTag(offset + i + 1, false);
          } else if (!isTagSpace(ch)) {
            this.state = "attr-unquoted";
          }
          break;

        case "attr-unquoted":
          if (isTagSpace(ch)) {
            this.state = "before-attr";
          } else if (ch === ">") {
            completeTag(offset + i + 1, false);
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
            completeTag(offset + i + 1, true);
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

    if (cut > 0) this.buffer = this.buffer.slice(cut);
    this.emitted += units.length;
    return units;
  }

  /**
   * 応答が終わった。まだ切り出していない残り（最後の単位より後ろの </main> や <script> など）を返す。
   * @param truncated 途中で打ち切られた。完結していない残りは、捨てる（書きかけの要素や、途中の script を出さない）。
   */
  finish(truncated: boolean): string {
    if (this.preamble) this.stripPreambleAtEnd();
    if (truncated) return "";
    return stripClosingFence(this.buffer);
  }

  // 応答が終わっても、本文の始まりが決まらなかった。このときだけ、行頭でない最初のタグも受け入れる
  // （一括の表示の stripCodeFence に近づける）。
  private stripPreambleAtEnd(): void {
    const text = this.buffer.trimStart();
    const tag = FIRST_TAG.exec(text);
    this.buffer = tag ? text.slice(tag.index) : text.replace(OPENING_FENCE, "");
    this.preamble = null;
  }
}
