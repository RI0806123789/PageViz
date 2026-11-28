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
// 対策（どちらも、生成物のスクリプトが動く前に、この window の中に入れる）:
//   1. <link> を、足される前に、塞ぐ。<link> は、要らない（生成物は、外部ファイルを使えない。プロンプトも、そう指示している）。
//      - 生成物の HTML から、すべて取り除く（stripLinkTags）。rel の値では選ばないので、rel="pre&#99;onnect" のような
//        文字参照や、大文字・小文字の違いでは、すり抜けられない。
//      - スクリプトが作る経路も、塞ぐ（guardLinkSinks）: createElement・createElementNS・innerHTML・outerHTML・
//        insertAdjacentHTML・document.write・DOMParser・createContextualFragment・setHTMLUnsafe など。
//        足された後に外す方法は、間に合わない（prerender の要求は、足された瞬間に出る）ので、使わない。
//   2. RTCPeerConnection を、使えなくする（disableWebRtc）。
//   3. kit.ts が、<meta http-equiv="x-dns-prefetch-control" content="off"> を入れる（ページ内の DNS の先読みを止める。効果は、未検証）。
//
// これらが効くのは、生成物が、この window の中でしか動けないため。新しい window（別の実行環境）を作る経路
// （about:blank・srcdoc・javascript:・data: の iframe、object、embed）は、CSP の frame-src で止まることを、
// 実 Chromium で確かめた（e2e/hints.mjs）。これが崩れると（CSP を緩めるなど）、ここの対策は、迂回される。
//
// 限界（残る経路）:
//   - 上の経路の、取りこぼし。DOM の、文字列を DOM にする経路は多く、新しい API が足されると、塞げていない口が増えうる。
//   - 次の 2 つは、確かめられていない（効果・有無が、不明）: ページ内の <a href> による、ブラウザの DNS の先読み
//     （x-dns-prefetch-control で止まる想定）。
//   - 完全に塞ぐには、生成物の JavaScript を、実行させない（iframe の sandbox から allow-scripts を外す）しかない。
//     そのとき、生成物は、静的な図・表だけになる（インタラクションを使えなくなる）。判断は、利用者に委ねる。
//
// このファイルは、DOM の組み込みの関数を、置き換える。置き換える前の関数は、ここで取り出して保持し、
// viewer 自身は、natives.ts の関数（置き換える前に、保持したもの）を使う。

// lint の例外（このファイルだけ）:
//  - unbound-method: プロトタイプのアクセサ・メソッドを、取り出して、置き換える（this は、置き換えの中で、call・apply で渡す）。
//  - no-base-to-string: 置き換える前の関数と同じ規則（任意の値を、文字列にする）で、文字列にする。
//    toString を持つ物で、取り除きを、すり抜けさせないため。
/* oxlint-disable typescript/unbound-method, typescript/no-base-to-string */

// ---------- <link> の取り除き ----------
// 文字列を、前から 1 回だけ走査する（線形時間）。正規表現では、閉じていない <link を、たくさん並べた文字列で、
// 計算量が、文字数の 2 乗になり、viewer を固められる。
//
// 取り除くもの: <link ...> の開始タグ。属性の値（" ' で囲まれた部分）の中の > は、タグの終わりとしない。
// <link-element>（カスタム要素）・<linkage> は、対象にしない。
//
// 状態を持つ（LinkFilter）。タグの途中で、書き込みが分かれる場合に備える。
//   <link rel="prerender" href="https://…?       ← 1 つ目の書き込み（</section> を属性の値に入れて、単位を分ける、
//   x">                                           ← 2 つ目の書き込み           document.write を 2 回に分ける、など）
// 書き込みごとに、別々に調べると、どちらにも、閉じた <link> がなく、すり抜ける。ブラウザの HTML パーサーは、
// 書き込みをまたいで、1 つのタグとして解釈する。閉じていない <link（と、その途中の <l・<li・<lin）は、
// 次の書き込みまで、保留して、つなげてから調べる。
export interface LinkFilter {
  /** 次の書き込みを渡し、<link> を取り除いた文字列を返す（保留中の分は、含まれない）。 */
  push(chunk: string): string;
  /** 保留中の分を捨てて、最初の状態に戻す。文書を開き直すときに呼ぶ。 */
  reset(): void;
}

// 保留する、閉じていないタグの、最大の長さ。超えたら、捨てる（際限なく、ためない）。
const MAX_HELD_CHARS = 100_000;

// 前から走査して、<link> を取り除く。閉じていない末尾の <link … は、held に返す。
function scan(text: string): { output: string; held: string } {
  let output = "";
  let copiedUpTo = 0; // output に写した位置
  let from = 0;
  for (;;) {
    const start = text.indexOf("<", from);
    if (start === -1) break;
    // 名前: <link（大文字・小文字を区別しない）。
    const rest = text.slice(start + 1, start + 5).toLowerCase();
    if (rest.length < 4 && "link".startsWith(rest)) {
      // 文字列の終わりで、<  <l  <li  <lin のどれか。名前の続きを待つ。
      return { output: output + text.slice(copiedUpTo, start), held: text.slice(start) };
    }
    if (rest !== "link") {
      from = start + 1;
      continue;
    }
    const after = text.charAt(start + 5);
    if (after !== "" && /[\w-]/.test(after)) {
      from = start + 1; // <link-element・<linkage など
      continue;
    }
    // <link の属性を、タグの終わり（引用符の外の >）まで、読み進める。
    let k = start + 5;
    let end = -1;
    while (k < text.length) {
      const ch = text.charAt(k);
      if (ch === '"' || ch === "'") {
        const close = text.indexOf(ch, k + 1);
        if (close === -1) break; // 引用符が、閉じていない
        k = close + 1;
      } else if (ch === ">") {
        end = k + 1;
        break;
      } else {
        k += 1;
      }
    }
    if (end === -1) {
      // 閉じていない。次の書き込みを待つ。
      return { output: output + text.slice(copiedUpTo, start), held: text.slice(start) };
    }
    output += text.slice(copiedUpTo, start);
    copiedUpTo = end;
    from = end;
  }
  return { output: output + text.slice(copiedUpTo), held: "" };
}

export function createLinkFilter(): LinkFilter {
  let held = "";
  return {
    push(chunk) {
      const { output, held: next } = scan(held + chunk);
      held = next.length > MAX_HELD_CHARS ? "" : next;
      return output;
    },
    reset() {
      held = "";
    },
  };
}

/** 1 つの文字列から、<link> を、すべて取り除く（閉じていない <link … は、捨てる）。 */
export function stripLinkTags(html: string): string {
  return scan(html).output;
}

// 文字列にして、<link> を取り除く。null は、そのまま（innerHTML = null は、空にする、という意味）。
// 文字列でない値は、置き換える前の関数と同じ規則で、文字列にする（toString を持つ物で、すり抜けさせない）。
function strip(value: unknown): unknown {
  return value === null ? null : stripLinkTags(String(value));
}

// 文書に書き込むとき（viewer 自身と、生成物の document.write）に、共通で使う。1 つの文書への書き込みは、
// 1 つの流れとして扱う（上の、書き込みをまたぐ <link>）。文書を開き直すとき（viewer/index.ts）に、resetWrites する。
const writeFilter = createLinkFilter();

/** 文書へ書き込む文字列から、<link> を取り除く（書き込みをまたぐ分を含む）。 */
export const filterWrite = (html: string): string => writeFilter.push(html);
/** 文書を開き直すときに呼ぶ（保留中の分を捨てる）。 */
export const resetWrites = (): void => writeFilter.reset();

type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;
const NS_HTML = "http://www.w3.org/1999/xhtml";

// 変更できない形で、プロトタイプの関数を、置き換える。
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

// 変更できない形で、プロトタイプのアクセサの、書き込みだけを、置き換える。
function replaceSetter(proto: object | undefined, name: string, make: (original: (this: unknown, value: unknown) => void) => (this: unknown, value: unknown) => void): void {
  if (!proto) return;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name);
  if (!descriptor?.set) return;
  try {
    Object.defineProperty(proto, name, {
      get: descriptor.get,
      set: make(descriptor.set as (this: unknown, value: unknown) => void),
      configurable: false,
      enumerable: descriptor.enumerable ?? false,
    });
  } catch {
    // そのままにする
  }
}

// ローカル名（名前空間の接頭辞を除いたもの）が link か。
const isLinkName = (qualifiedName: unknown): boolean => String(qualifiedName).split(":").pop()?.toLowerCase() === "link";

/**
 * スクリプトが、<link> を作る・文字列から作る経路を、塞ぐ。
 * 作る経路（createElement など）は、<link> の代わりに、何もしない要素（span）を返す。
 * 文字列から作る経路（innerHTML など）は、文字列から <link> を取り除いて、渡す。
 */
export function guardLinkSinks(view: Window & typeof globalThis): void {
  // 作る経路
  replaceMethod(view.Document?.prototype, "createElement", (original) =>
    function (this: unknown, tag, ...rest) {
      return isLinkName(tag) ? original.call(this, "span") : original.call(this, tag, ...rest);
    });
  replaceMethod(view.Document?.prototype, "createElementNS", (original) =>
    function (this: unknown, namespace, qualifiedName, ...rest) {
      return namespace === NS_HTML && isLinkName(qualifiedName)
        ? original.call(this, namespace, "span")
        : original.call(this, namespace, qualifiedName, ...rest);
    });
  // 組み込みの要素を拡張する形（customElements.define(…, { extends: "link" })）で、<link> を作る経路
  replaceMethod(view.CustomElementRegistry?.prototype, "define", (original) =>
    function (this: unknown, name, constructor, options) {
      const extended = typeof options === "object" && options !== null ? (options as { extends?: unknown }).extends : undefined;
      if (extended !== undefined && isLinkName(extended)) throw new view.DOMException("link は、拡張できません。", "NotSupportedError");
      return original.call(this, name, constructor, options);
    });

  // 文字列から作る経路（書き込み）
  for (const proto of [view.Element?.prototype, view.ShadowRoot?.prototype]) {
    replaceSetter(proto, "innerHTML", (original) =>
      function (this: unknown, value) {
        original.call(this, strip(value));
      });
  }
  replaceSetter(view.Element?.prototype, "outerHTML", (original) =>
    function (this: unknown, value) {
      original.call(this, strip(value));
    });

  // 文字列から作る経路（関数）
  replaceMethod(view.Element?.prototype, "insertAdjacentHTML", (original) =>
    function (this: unknown, position, text) {
      return original.call(this, position, strip(text));
    });
  for (const proto of [view.Element?.prototype, view.ShadowRoot?.prototype]) {
    replaceMethod(proto, "setHTMLUnsafe", (original) =>
      function (this: unknown, html, ...rest) {
        return original.call(this, strip(html), ...rest);
      });
    replaceMethod(proto, "setHTML", (original) =>
      function (this: unknown, html, ...rest) {
        return original.call(this, strip(html), ...rest);
      });
  }
  replaceMethod(view.Range?.prototype, "createContextualFragment", (original) =>
    function (this: unknown, html) {
      return original.call(this, strip(html));
    });
  replaceMethod(view.DOMParser?.prototype, "parseFromString", (original) =>
    function (this: unknown, source, ...rest) {
      return original.call(this, strip(source), ...rest);
    });
  replaceMethod(view.Document, "parseHTMLUnsafe", (original) =>
    function (this: unknown, html, ...rest) {
      return original.call(this, strip(html), ...rest);
    });
  // 生成物が、自分で、document.write・writeln を呼ぶ経路。viewer 自身の書き込みと、同じ流れ（writeFilter）で扱う
  // （viewer 自身は、置き換える前の関数を使い、取り除きは、filterWrite で、自分で行う）。
  for (const name of ["write", "writeln"]) {
    replaceMethod(view.Document?.prototype, name, (original) =>
      function (this: unknown, ...texts) {
        return original.call(this, filterWrite(texts.map(String).join("")));
      });
  }
}

// このウィンドウで、ICE（STUN・TURN の問い合わせ）を始められる、コンストラクター。
const WEBRTC_CONSTRUCTORS = ["RTCPeerConnection", "webkitRTCPeerConnection"];

/** RTCPeerConnection を、使えなくする（後から、生成物が、復元できないよう、変更不可にする）。 */
export function disableWebRtc(view: Window): void {
  for (const name of WEBRTC_CONSTRUCTORS) {
    try {
      Object.defineProperty(view, name, { value: undefined, writable: false, configurable: false });
    } catch {
      // すでに変更不可の場合など。そのままにする
    }
  }
}
