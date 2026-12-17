// 生成物の HTML から <link> と、フレームを作る要素（iframe・frame・object・embed・fencedframe・portal）を取り除く
// （#4。#51 で hints.ts から分けた。フレームを作る要素は #84）。
// DOM にも、window にも触れない、文字列だけの処理（hints.ts が、guardLinkSinks と、文書への書き込みで使う）。
//
// <link> は、リソースヒント（prerender・preconnect）で、外のサーバーへ通信できる（e2e/hints.mjs で確かめた）。
// 生成物は、外部ファイルを使えない（プロンプトも、そう指示している）ので、<link> は、要らない。
// フレームを作る要素（#84）: <iframe srcdoc> の文書は、通信なしで作られるので、CSP の frame-src では止まらないと考えられる
// （仕様の読み。実 Chromium では未確認）。その文書は、sandbox のため、viewer とは別の不透明なオリジンになり、viewer の守り
// （この取り除き・hints.ts の置き換え・disableWebRtc）が入らない。そこで、prerender・WebRTC が、そのまま使えてしまう。
// 生成物が、フレームを使う正当な理由はないので、<link> と同じく、タグごと取り除く（以下、まとめて「塞ぐ要素」と呼ぶ）。
// 開始タグだけを取り除く（</iframe> などの終了タグは、対応する開始タグがなければ、HTML のパーサーが無視する）。
// 中身（<iframe> の中の文字・<object> の代替の内容）は、ふつうの HTML として残るが、その中の塞ぐ要素も、同じ走査で取り除く。
// 組み込みは、primordials.ts のもの（読み込み時に取り出したもの）を、プロパティを引かずに呼ぶ
// （生成物が String.prototype.indexOf などを差し替えても、取り除きを、迂回されない。#4・#40）。
import {
  equalsAsciiIgnoreCase,
  stringCharCodeAt,
  stringIndexOf,
  stringSlice,
} from "./primordials";

// ---------- 塞ぐ要素の名前 ----------
// 接頭辞を除いた名前（ASCII の大文字・小文字を区別しない）。変更不可にして、添字で読む（Array.prototype の反復子を、
// 生成物が差し替えても、迂回されない）。
//  - link: リソースヒント（#4）
//  - iframe・frame・object・embed・fencedframe・portal: 新しい文書（別の実行環境）を作る（#84）
const BLOCKED_TAG_NAMES: readonly string[] = Object.freeze(["link", "iframe", "frame", "object", "embed", "fencedframe", "portal"]);

// text の [from, to) が、塞ぐ要素の名前か。
function isBlockedLocalName(text: string, from: number, to: number): boolean {
  for (let i = 0; i < BLOCKED_TAG_NAMES.length; i += 1) {
    if (equalsAsciiIgnoreCase(text, from, to, BLOCKED_TAG_NAMES[i] as string)) return true;
  }
  return false;
}

// ---------- <link> の取り除き ----------
// （ここでの「<link>」は、塞ぐ要素のすべてを指す。規則は、名前の判定のほかは、同じ。）
// 文字列を、前から 1 回だけ走査する（線形時間）。正規表現や、取り除いた後に走査し直す方法では、閉じていない <link や、
// <<<<link>link>link>… を、たくさん並べた文字列で、計算量が、文字数の 2 乗になり、viewer を固められる。
//
// タグ名: < の次から、区切り（空白・/・>）の前まで（HTML の解釈と同じ。タグ名の途中の < は、タグ名の一部）。
// 取り除くもの: タグ名の、最後の : または < の後ろ（接頭辞を除いた名前）が、link（大文字・小文字を区別しない）の、
// 開始タグ。その最初の < から、タグの終わり（引用符の外の >）まで。属性の値（" ' で囲まれた部分）の中の > は、
// タグの終わりとしない。<link-element>（カスタム要素）・<linkage>・<link:x> は、対象にしない。
//   - 接頭辞つき（<h:link …/>）は、HTML では、ただの要素だが、XML の断片の解釈（XML の文書の要素の innerHTML など）では、
//     XHTML の link になる。
//   - 最初の < から取り除くので、<l<link>ink …> の <l も、一緒に消える。取り除いた後に、つながってできる <link（#40。
//     <<link>link …>・<l<link>ink …>）は、できない。さらに、取り除いた場所には、空白を 1 つ置く（< の直後が空白なら、
//     タグにならない。念のための、二重の備え）。
//
// <script>・<style> の中（#50）: 本物の HTML パーサーは、この中の <link …> をタグにしない（ただの文字）。JavaScript の
// 比較式（if (a<link && b>0)）や、数式の文字列を、「取り除き」で壊さないため、これらの中（と、思われる範囲）では、
// 取り除かず、< の直後に /**/ を挟む（<link → </**/link）。`</` は、HTML では終了タグ（または、> までの bogus comment）に
// なり、開始タグ <link> には、決してならない。JavaScript では、/**/ は、コメントなので、式の意味は、変わらない。
// この「思われる範囲」は、字句だけで推測する（<script・<style の開始から、対応する終了タグまで）。外れても、安全側
// （範囲を外れた <link は、取り除く。範囲の中と誤認した <link は、/**/ で、タグでなくなる）。
//
// 状態を持つ（LinkFilter）。タグの途中で、書き込みが分かれる場合に備える。
//   <link rel="prerender" href="https://…?       ← 1 つ目の書き込み（</section> を属性の値に入れて、単位を分ける、
//   x">                                           ← 2 つ目の書き込み           document.write を 2 回に分ける、など）
// 書き込みごとに、別々に調べると、どちらにも、閉じた <link> がなく、すり抜ける。ブラウザの HTML パーサーは、
// 書き込みをまたいで、1 つのタグとして解釈する。閉じていない <link（と、その途中の <l・<li・<lin。接頭辞つきも）は、
// 次の書き込みまで、保留して、つなげてから調べる。
export interface LinkFilter {
  /** 次の書き込みを渡し、<link> を取り除いた文字列を返す（保留中の分は、含まれない）。 */
  push(chunk: string): string;
  /** 保留中の分を捨てて、最初の状態に戻す。文書を開き直すときに呼ぶ。 */
  reset(): void;
}

// 保留する、閉じていないタグの、最大の長さ。超えたら、捨てる（際限なく、ためない）。
const MAX_HELD_CHARS = 100_000;

const CODE_LT = 60; // <
const CODE_GT = 62; // >
const CODE_DQ = 34; // "
const CODE_SQ = 39; // '
const CODE_COLON = 58; // :

// HTML のタグ名の区切り（空白・/・>）。CR は、HTML の入力の前処理で、LF になる。
const isTagNameEnd = (code: number): boolean =>
  code === 9 || code === 10 || code === 12 || code === 13 || code === 32 || code === 47 || code === CODE_GT;

// タグ名 [from, to) の、接頭辞を除いた名前の、始まり（最後の : または < の次）。
function localNameStart(text: string, from: number, to: number): number {
  for (let i = to - 1; i >= from; i -= 1) {
    const code = stringCharCodeAt(text, i);
    if (code === CODE_COLON || code === CODE_LT) return i + 1;
  }
  return from;
}

const CODE_SLASH = 47; // /

// ASCII の英字か（タグ名の最初の文字になりうるか）
const isAsciiAlpha = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

// 走査の状態（書き込みをまたぐ）。いま、<script>・<style> の中と思われるか。
interface ScanState {
  raw: "" | "script" | "style";
}

// 前から走査して、<link> を取り除く。閉じていない末尾の <link … は、held に返す。
function scan(text: string, state: ScanState): { output: string; held: string } {
  const length = text.length;
  let output = "";
  let copiedUpTo = 0; // output に写した位置
  let from = 0;
  for (;;) {
    const start = stringIndexOf(text, "<", from);
    if (start === -1) break;
    // <script>・<style> の中と思われる範囲の終わり（終了タグ。名前は / の後ろ。`</` は、名前の区切りで始まるため、別に調べる）。
    if (state.raw !== "" && start + 2 <= length && stringCharCodeAt(text, start + 1) === CODE_SLASH) {
      let end2 = start + 2;
      while (end2 < length && !isTagNameEnd(stringCharCodeAt(text, end2))) end2 += 1;
      if (end2 === length) return { output: output + stringSlice(text, copiedUpTo, start), held: stringSlice(text, start) };
      if (equalsAsciiIgnoreCase(text, start + 2, end2, state.raw)) state.raw = "";
    }
    let nameEnd = start + 1;
    while (nameEnd < length && !isTagNameEnd(stringCharCodeAt(text, nameEnd))) nameEnd += 1;
    if (nameEnd === length) {
      // 文字列の終わりで、タグ名が終わっていない（<  <l  <lin  <p  <h:li など）。続きで、link になりうる
      // （<p の続きが <link> なら、<p<link> は、最初の < から取り除く）ので、次の書き込みを待つ。
      // ただし、< の直後が、英字・<・:・/ のどれでもなければ（x<10・<50% など）、タグ名にならない（HTML では、
      // 文字の < になる）ので、待たず、そのまま出す（#50。待って捨てると、末尾の「x<10」が「x」になった）。
      // 1 つの文字列（stripLinkTags）では、捨てる（文書の終わりの、書きかけのタグは、ブラウザも捨てる）。
      const next = start + 1 < length ? stringCharCodeAt(text, start + 1) : -1;
      if (next === -1 || isAsciiAlpha(next) || next === CODE_LT || next === CODE_COLON || next === CODE_SLASH) {
        return { output: output + stringSlice(text, copiedUpTo, start), held: stringSlice(text, start) };
      }
      from = start + 1;
      continue;
    }
    // <script>・<style> の中と思われる範囲の、始まり（タグ名が、そのものだけのとき）。
    if (state.raw === "") {
      if (equalsAsciiIgnoreCase(text, start + 1, nameEnd, "script")) state.raw = "script";
      else if (equalsAsciiIgnoreCase(text, start + 1, nameEnd, "style")) state.raw = "style";
    }
    if (!isBlockedLocalName(text, localNameStart(text, start + 1, nameEnd), nameEnd)) {
      // タグ名の途中の < は、このタグ名の一部として、いま調べた（同じ所で終わり、接頭辞を除いた名前も同じ）。
      from = nameEnd;
      continue;
    }
    if (state.raw !== "") {
      // <script>・<style> の中と思われる範囲: 取り除かず、< の直後に /**/ を挟む（上の説明）。タグの終わりは、
      // 探さない（取り除かないので、要らない）。名前の中の < は、最初の < から始まる `</` の、bogus comment に入る。
      output += stringSlice(text, copiedUpTo, start + 1) + "/**/";
      copiedUpTo = start + 1;
      from = nameEnd;
      continue;
    }
    // 属性を、タグの終わり（引用符の外の >）まで、読み進める。
    let k = nameEnd;
    let end = -1;
    while (k < length) {
      const code = stringCharCodeAt(text, k);
      if (code === CODE_DQ || code === CODE_SQ) {
        const close = stringIndexOf(text, code === CODE_DQ ? '"' : "'", k + 1);
        if (close === -1) break; // 引用符が、閉じていない
        k = close + 1;
      } else if (code === CODE_GT) {
        end = k + 1;
        break;
      } else {
        k += 1;
      }
    }
    if (end === -1) {
      // 閉じていない。次の書き込みを待つ。
      return { output: output + stringSlice(text, copiedUpTo, start), held: stringSlice(text, start) };
    }
    output += stringSlice(text, copiedUpTo, start) + " ";
    copiedUpTo = end;
    from = end;
  }
  return { output: output + stringSlice(text, copiedUpTo), held: "" };
}

export function createLinkFilter(): LinkFilter {
  let held = "";
  const state: ScanState = { raw: "" };
  return {
    push(chunk) {
      const { output, held: next } = scan(held + chunk, state);
      held = next.length > MAX_HELD_CHARS ? "" : next;
      return output;
    },
    reset() {
      held = "";
      state.raw = "";
    },
  };
}

/** 1 つの文字列から、<link> を、すべて取り除く（閉じていない <link … は、捨てる）。 */
export function stripLinkTags(html: string): string {
  const { output, held } = scan(html, { raw: "" });
  // 末尾の < だけは、文字の <（HTML では、そのまま文字になる）。ほかの書きかけのタグは、ブラウザも捨てる。
  return held === "<" ? output + held : output;
}

/** 要素の名前（接頭辞つきを含む）の、接頭辞を除いた名前が link か（大文字・小文字を区別しない）。 */
export function isLinkName(name: string): boolean {
  return equalsAsciiIgnoreCase(name, localNameStart(name, 0, name.length), name.length, "link");
}

/** 要素の名前（接頭辞つきを含む）の、接頭辞を除いた名前が、塞ぐ要素（link とフレームを作る要素。#84）か。 */
export function isBlockedTagName(name: string): boolean {
  return isBlockedLocalName(name, localNameStart(name, 0, name.length), name.length);
}
