// 生成物（信頼できない HTML・JavaScript）が、リソースヒントや WebRTC で、外のサーバーへ通信するのを防ぐ（#4）。
//
// サンドボックスの CSP（default-src 'none'）は、読み込み（fetch・img・script・style・font・media・frame・form・
// ping・beacon・WebSocket など）を止める。しかし、次は、対象外で、実 Chromium で、外のサーバーへ届くことを確かめた
// （e2e/hints.mjs）。URL・ホスト名に、ページ由来のデータを載せて、外へ出せる:
//   - <link rel="prerender" href="https://…?d=データ">  … 接続に加え、パス・クエリつきの要求そのものが届く
//   - <link rel="preconnect" href="https://データ.example.com"> … ホスト名の解決と接続（要求は、送られない）
//   - new RTCPeerConnection({ iceServers: [{ urls: "stun:データ.example.com" }] }) … STUN の問い合わせ（UDP）
// （prefetch・modulepreload・preload・stylesheet・Speculation Rules・img・CSS の url・@import などは、CSP で止まる。）
//
// 対策（どれも、生成物のスクリプトが動く前に、この window の中に入れる）:
//   1. <link> を、足される前に、塞ぐ。<link> は、要らない（生成物は、外部ファイルを使えない。プロンプトも、そう指示している）。
//      - 生成物の HTML から、すべて取り除く（stripLinkTags）。rel の値では選ばないので、rel="pre&#99;onnect" のような
//        文字参照や、大文字・小文字の違いでは、すり抜けられない。
//      - スクリプトが作る経路も、塞ぐ（guardLinkSinks）: createElement・createElementNS・innerHTML・outerHTML・
//        insertAdjacentHTML・document.write・DOMParser・createContextualFragment・setHTMLUnsafe・appendHTMLUnsafe など。
//        名前に HTML を含むメソッドは、知っているものは <link> を取り除いて通し、知らないもの（新しい API）と、
//        WritableStream で書き込むもの（streamHTMLUnsafe など）は、使えなくする（#4。Chromium 159 で、
//        appendHTMLUnsafe・beforeHTMLUnsafe・streamAppendHTMLUnsafe が、塞がれずに通った）。
//        XML の解析（DOMParser の XML の型・createDocument の link・XSLT）も、使えなくする（XML では、実体参照
//        &#60;link で、文字列の検査をすり抜けられる）。
//        足された後に外す方法は、間に合わない（prerender の要求は、足された瞬間に出る）ので、使わない。
//   2. RTCPeerConnection を、使えなくする（disableWebRtc）。
//   3. kit.ts が、<meta http-equiv="x-dns-prefetch-control" content="off"> を、生成物より前に書く前置きに入れる
//      （ページ内の DNS の先読みを止める。効果は、未検証）。
//   4. 文書を開き直す操作（document.open・document.close と、閉じた後の document.write）を、生成物に使わせない（#47）。
//      document.open() は、HTML の仕様どおり、文書の中身と、文書・window のイベントリスナーを、すべて消す（Blink では、
//      前置きの meta の効果も失われうる）。生成物のスクリプトが、document.open() の後に、自分の <meta> や <a href> を書くと、
//      3 の DNS の先読みの抑止も、viewer が登録したリンクの阻止（click リスナー）も、なくなった。閉じた文書（document.close()
//      の後）への document.write() も、暗黙に document.open() を呼ぶので、同じ。viewer 自身は、読み込み時に保持した
//      関数（natives.ts）を使うので、影響しない。document.write は、viewer が文書を開いてから閉じるまで（setDocumentWritable）だけ
//      使える（生成物の <script> が、書き込みの途中で実行されて、自分の続きを書くのは、そのまま使える）。
//
// 守りの処理そのものを、生成物に、迂回させない（#4・#40。実 Chromium で、変更前のビルドで、次のどれもが通った）:
//   - 組み込みの差し替え（Function.prototype.call で、元の setter を盗む、String.prototype.indexOf・toLowerCase、
//     RegExp.prototype.test）: 組み込みは、読み込み時に取り出したもの（primordials.ts）を、プロパティを引かずに呼ぶ。
//     元の関数は、Reflect.apply（読み込み時のもの）で呼ぶ。
//   - 値の二度読み（toString が、1 回目は "span"、2 回目は "link" を返す）: ToString は、1 回だけ行い、
//     調べた文字列を、そのまま渡す。オプションのオブジェクト（customElements.define の extends）も、1 回だけ読み、
//     作り直して渡す。
//   - 取り除いた後に、つながってできる <link>（<<link>link …>。#40）: 下の「<link> の取り除き」。
//
// これらが効くのは、生成物が、この window の中でしか動けないため。新しい window（別の実行環境）を作る経路
// （about:blank・srcdoc・javascript:・data: の iframe、object、embed）は、CSP の frame-src で止まることを、
// 実 Chromium で確かめた（e2e/hints.mjs）。これが崩れると（CSP を緩めるなど）、ここの対策は、迂回される。
//
// 限界（残る経路）:
//   - 上の経路の、取りこぼし。DOM の、文字列を DOM にする経路は多く、新しい API が足されると、塞げていない口が増えうる
//     （名前に HTML を含まない、新しい API など）。同じ Realm で動く限り、組み込みの差し替えへの備えも、完全ではない。
//   - 次は、確かめられていない（効果・有無が、不明）: ページ内の <a href> による、ブラウザの DNS の先読み
//     （x-dns-prefetch-control で止まる想定）。
//   - 完全に塞ぐには、生成物の JavaScript を、実行させない（iframe の sandbox から allow-scripts を外す、
//     CSP の script-src から 'unsafe-inline' を外す など）しかない。そのとき、生成物は、静的な図・表だけになる
//     （インタラクションを使えなくなる）。判断は、利用者に委ねる。
//
// このファイルは、DOM の組み込みの関数を、置き換える。置き換える前の関数は、ここで取り出して保持し、
// viewer 自身は、natives.ts の関数（置き換える前に、保持したもの）を使う。

// lint の例外（このファイルだけ）:
//  - unbound-method: プロトタイプのアクセサ・メソッドを、取り出して、置き換える（this は、置き換えの中で、Reflect.apply で渡す）。
/* oxlint-disable typescript/unbound-method */

import {
  domException,
  equalsAsciiIgnoreCase,
  reflectApply,
  stringCharCodeAt,
  stringIndexOf,
  stringSlice,
  toText,
} from "./primordials";

// ---------- <link> の取り除き ----------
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
    if (!equalsAsciiIgnoreCase(text, localNameStart(text, start + 1, nameEnd), nameEnd, "link")) {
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

// 値を、1 回だけ文字列にして、<link> を取り除く（toString が、呼ぶたびに違う値を返しても、調べた文字列を渡す）。
const stripValue = (value: unknown): string => stripLinkTags(toText(value));
// 書き込み（innerHTML など）の値。null は、そのまま（innerHTML = null は、空にする、という意味）。
const stripSetterValue = (value: unknown): unknown => (value === null ? null : stripValue(value));

// 文書に書き込むとき、書き込み元ごとに、別の流れ（フィルター）で扱う（上の、書き込みをまたぐ <link>）。
//  - viewer 自身の書き込み（filterWrite）
//  - 生成物の document.write・writeln（scriptWriteFilter）
// 共有すると、生成物が document.write("<lin") と書いたとき、保留した分が、後の viewer の書き込みの先頭に、
// 巻き込まれた（#50）。保留した分は、まだ文書に書かれていないので、元の流れの続きの書き込みとだけ、つなげる。
// 文書を開き直すとき（viewer/index.ts）に、resetWrites する。
const writeFilter = createLinkFilter();
const scriptWriteFilter = createLinkFilter();

/** 文書へ書き込む文字列から、<link> を取り除く（書き込みをまたぐ分を含む）。 */
export const filterWrite = (html: string): string => writeFilter.push(html);
/** 文書を開き直すときに呼ぶ（保留中の分を捨てる）。 */
export const resetWrites = (): void => {
  writeFilter.reset();
  scriptWriteFilter.reset();
};

// viewer が、文書を開いてから、閉じるまでの間か（生成物の document.write が使えるのは、この間だけ。上の 4）。
// 閉じる前に、false にする（close() の中で、DOMContentLoaded などのリスナーが動いて、document.write で、閉じた文書を
// 暗黙に開き直せるため）。
let documentWritable = false;
/** viewer が、文書を開いた（true）・閉じる（false）ときに呼ぶ。 */
export const setDocumentWritable = (writable: boolean): void => {
  documentWritable = writable;
};

type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;
const NS_HTML = "http://www.w3.org/1999/xhtml";

/** 要素の名前（接頭辞つきを含む）の、接頭辞を除いた名前が link か（大文字・小文字を区別しない）。 */
export function isLinkName(name: string): boolean {
  return equalsAsciiIgnoreCase(name, localNameStart(name, 0, name.length), name.length, "link");
}

// 名前空間の引数（null・undefined は null。ほかは、1 回だけ文字列にする）。
const namespaceOf = (value: unknown): string | null => (value === null || value === undefined ? null : toText(value));

// 変更できない形で、プロトタイプの関数を、置き換える（読み込み時だけ呼ぶ）。
function replaceMethod(proto: object | undefined, name: string, make: (original: AnyFunction) => AnyFunction): void {
  if (!proto) return;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name);
  if (!descriptor || typeof descriptor.value !== "function") return;
  try {
    Object.defineProperty(proto, name, {
      value: make(descriptor.value as AnyFunction),
      writable: false,
      configurable: false,
      enumerable: descriptor.enumerable ?? false,
    });
  } catch {
    // すでに変更できない場合など。そのままにする
  }
}

// 変更できない形で、プロトタイプのアクセサの、書き込みだけを、置き換える（読み込み時だけ呼ぶ）。
function replaceSetter(proto: object | undefined, name: string, make: (original: AnyFunction) => AnyFunction): void {
  if (!proto) return;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name);
  if (!descriptor?.set) return;
  try {
    Object.defineProperty(proto, name, {
      get: descriptor.get,
      set: make(descriptor.set as AnyFunction),
      configurable: false,
      enumerable: descriptor.enumerable ?? false,
    });
  } catch {
    // そのままにする
  }
}

// 引数の index 番目（HTML の文字列）から、<link> を取り除いて、元の関数を呼ぶ。
// 引数の配列（残余引数。自分の要素だけを持つ）は、渡された範囲だけを書き換える（範囲の外に書くと、
// Array.prototype の、生成物が足した setter・getter を、通りうる）。
const withStrippedArgument = (original: AnyFunction, index: number): AnyFunction =>
  function (this: unknown, ...args: unknown[]) {
    if (index < args.length) args[index] = stripValue(args[index]);
    return reflectApply(original, this, args);
  };

// 使えなくした関数。呼ぶと、例外にする。
const disabled = (name: string): AnyFunction =>
  function () {
    throw domException(`${name} は、使えません。`, "NotSupportedError");
  };

// 名前に HTML を含むメソッドのうち、HTML の文字列を受け取るもの（名前 → 引数の位置）。
// ここにない名前（新しい API）は、使えなくする。stream で始まるもの（WritableStream で書き込む）も、使えなくする。
const HTML_ARGUMENT_INDEX: Readonly<Record<string, number>> = {
  insertAdjacentHTML: 1,
  setHTML: 0,
  setHTMLUnsafe: 0,
  afterHTML: 0,
  afterHTMLUnsafe: 0,
  appendHTML: 0,
  appendHTMLUnsafe: 0,
  beforeHTML: 0,
  beforeHTMLUnsafe: 0,
  prependHTML: 0,
  prependHTMLUnsafe: 0,
  replaceWithHTML: 0,
  replaceWithHTMLUnsafe: 0,
  parseHTML: 0,
  parseHTMLUnsafe: 0,
};
// 名前に HTML を含むが、HTML の文字列から DOM を作らないもの（そのまま）。
const HTML_NAMES_WITHOUT_PARSING = new Set(["getHTML", "createHTMLDocument"]);

// 対象（プロトタイプ・コンストラクター）の、名前に HTML を含むメソッドと、書き込みのアクセサを、塞ぐ。
function guardHtmlNamedMembers(target: object | undefined): void {
  if (!target) return;
  for (const name of Object.getOwnPropertyNames(target)) {
    if (!name.includes("HTML") || HTML_NAMES_WITHOUT_PARSING.has(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    if (!descriptor) continue;
    if (typeof descriptor.value === "function") {
      const index = Object.hasOwn(HTML_ARGUMENT_INDEX, name) ? HTML_ARGUMENT_INDEX[name] : undefined;
      replaceMethod(target, name, (original) =>
        index === undefined || name.startsWith("stream") ? disabled(name) : withStrippedArgument(original, index));
    } else if (descriptor.set) {
      // innerHTML・outerHTML（書き込み）
      replaceSetter(target, name, (original) =>
        function (this: unknown, value: unknown) {
          reflectApply(original, this, [stripSetterValue(value)]);
        });
    }
  }
}

// 名前で、使えなくする（グローバルの、コンストラクターなど。後から、生成物が、復元できないよう、変更不可にする）。
function removeGlobals(view: Window, names: readonly string[]): void {
  for (const name of names) {
    try {
      Object.defineProperty(view, name, { value: undefined, writable: false, configurable: false });
    } catch {
      // すでに変更不可の場合など。そのままにする
    }
  }
}

/**
 * スクリプトが、<link> を作る・文字列から作る経路を、塞ぐ。
 * 作る経路（createElement など）は、<link> の代わりに、何もしない要素（span）を返す。
 * 文字列から作る経路（innerHTML など）は、文字列から <link> を取り除いて、渡す。
 */
export function guardLinkSinks(view: Window & typeof globalThis): void {
  // ---- 作る経路 ----
  replaceMethod(view.Document?.prototype, "createElement", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length > 0) {
        const tag = toText(args[0]);
        args[0] = isLinkName(tag) ? "span" : tag;
      }
      return reflectApply(original, this, args);
    });
  replaceMethod(view.Document?.prototype, "createElementNS", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length > 1) {
        const namespace = namespaceOf(args[0]);
        const name = toText(args[1]);
        args[0] = namespace;
        args[1] = namespace === NS_HTML && isLinkName(name) ? "span" : name;
      }
      return reflectApply(original, this, args);
    });
  // XML の文書を、名前を指定して作る（文書の要素が、XHTML の link になる）
  replaceMethod(view.DOMImplementation?.prototype, "createDocument", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length > 1) {
        const namespace = namespaceOf(args[0]);
        const name = args[1] === null ? "" : toText(args[1]);
        args[0] = namespace;
        args[1] = namespace === NS_HTML && isLinkName(name) ? "span" : name;
      }
      return reflectApply(original, this, args);
    });
  // 組み込みの要素を拡張する形（customElements.define(…, { extends: "link" })）で、<link> を作る経路。
  // オプションは、1 回だけ読み、作り直して渡す（getter が、2 回目に link を返す、二度読みを防ぐ。
  // extends は、自分のプロパティとして持たせ、Object.prototype の、生成物が足した getter を通らない）。
  replaceMethod(view.CustomElementRegistry?.prototype, "define", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length > 2) {
        const options = args[2];
        if ((typeof options === "object" && options !== null) || typeof options === "function") {
          const raw = (options as { extends?: unknown }).extends;
          const extended = raw === undefined ? undefined : toText(raw);
          if (extended !== undefined && isLinkName(extended)) throw domException("link は、拡張できません。", "NotSupportedError");
          args[2] = { extends: extended };
        }
      }
      return reflectApply(original, this, args);
    });

  // ---- 文字列から作る経路 ----
  // 名前に HTML を含むもの（innerHTML・outerHTML・insertAdjacentHTML・setHTMLUnsafe・appendHTMLUnsafe・
  // Document.parseHTMLUnsafe など。知らないもの・stream で始まるものは、使えなくする）
  for (const target of [
    view.Element?.prototype,
    view.ShadowRoot?.prototype,
    view.Document?.prototype,
    view.Document,
    view.DocumentFragment?.prototype,
    view.Node?.prototype,
    view.HTMLElement?.prototype,
    view.HTMLTemplateElement?.prototype,
    view.Range?.prototype,
    view.DOMImplementation?.prototype,
  ]) {
    guardHtmlNamedMembers(target);
  }
  replaceMethod(view.Range?.prototype, "createContextualFragment", (original) => withStrippedArgument(original, 0));
  // DOMParser: HTML だけを許す。XML の型（text/xml・application/xml・application/xhtml+xml・image/svg+xml）は、
  // 使えなくする（XML では、実体参照 <!ENTITY e "&#60;link …"> で、文字列の検査をすり抜けて、link を作れた）。
  replaceMethod(view.DOMParser?.prototype, "parseFromString", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length < 2) return reflectApply(original, this, args);
      const type = toText(args[1]);
      if (type !== "text/html") throw domException("HTML 以外の解析は、使えません。", "NotSupportedError");
      return reflectApply(original, this, [stripValue(args[0]), type]);
    });
  // execCommand("insertHTML", …, html)（編集可能な要素への、HTML の挿入）
  replaceMethod(view.Document?.prototype, "execCommand", (original) =>
    function (this: unknown, ...args: unknown[]) {
      if (args.length > 0) {
        const command = toText(args[0]);
        args[0] = command;
        if (args.length > 2 && equalsAsciiIgnoreCase(command, 0, command.length, "inserthtml")) args[2] = stripValue(args[2]);
      }
      return reflectApply(original, this, args);
    });
  // 文書を開き直す操作（上の 4）。open() は、引数なしでも、3 引数（window.open と同じ）でも、使えなくする。
  // viewer 自身は、読み込み時に保持した関数（natives.ts）を使う。
  for (const name of ["open", "close"]) {
    replaceMethod(view.Document?.prototype, name, () => disabled(`document.${name}`));
  }
  // 生成物が、自分で、document.write・writeln を呼ぶ経路。viewer 自身の書き込みとは別の流れ（scriptWriteFilter）で扱う
  // （viewer 自身は、置き換える前の関数を使い、取り除きは、filterWrite で、自分で行う）。
  // 文書が閉じた後は、使えなくする（暗黙の document.open() で、文書とリスナーが消えるため。上の 4）。
  for (const name of ["write", "writeln"]) {
    replaceMethod(view.Document?.prototype, name, (original) =>
      function (this: unknown, ...texts: unknown[]) {
        if (!documentWritable) throw domException(`document.${name} は、文書が閉じた後は、使えません。`, "InvalidStateError");
        let joined = "";
        for (let i = 0; i < texts.length; i += 1) joined += toText(texts[i]);
        return reflectApply(original, this, [scriptWriteFilter.push(joined)]);
      });
  }
  // XSLT（変換の結果として、任意の要素を作れる）。この Chromium には、ない（あれば、使えなくする）
  removeGlobals(view, ["XSLTProcessor"]);
}

// このウィンドウで、ICE（STUN・TURN の問い合わせ）を始められる、コンストラクター。
const WEBRTC_CONSTRUCTORS = ["RTCPeerConnection", "webkitRTCPeerConnection"];

/** RTCPeerConnection を、使えなくする（後から、生成物が、復元できないよう、変更不可にする）。 */
export function disableWebRtc(view: Window): void {
  removeGlobals(view, WEBRTC_CONSTRUCTORS);
}
