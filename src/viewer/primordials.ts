// 組み込みの関数を、生成物が書き込まれる前（viewer の読み込み時）に、取り出して保持する（#4・#37・#40）。
//
// 生成物（信頼できない JavaScript）は、viewer と同じ Realm で動き、組み込みのプロトタイプを、差し替えられる。
// 実 Chromium で、次の差し替えで、守りの処理（hints.ts の <link> の阻止、viewer のポート）を、迂回できた:
//   - Function.prototype.call   … viewer が `original.call(this, …)` と呼ぶと、差し替えた call が、元の関数
//                                  （取り除きを通らない innerHTML の setter・document.write）を、this として受け取る
//   - String.prototype.indexOf・toLowerCase、RegExp.prototype.test
//                                … 取り除きの走査や、要素名の判定が、偽の結果を返す
// そこで、守りの処理は、呼ぶ時点で、プロトタイプのプロパティを引かない形で、組み込みを呼ぶ:
//   uncurryThis(fn) = Function.prototype.call.bind(fn)。束縛した関数の呼び出しは、プロパティを引かない
//   （bind・call は、ここで、1 回だけ引く）。
//
// 注意: この形でも、引数として渡した値（ユーザーの関数・オブジェクト）は、呼ばれうる（toString など）。
// 値は、ToString を 1 回だけ行い、その結果（プリミティブの文字列）を、調べて、そのまま渡すこと（hints.ts）。

// このファイルでは、プロトタイプのメソッドを、取り出して保持する（それが目的）。
/* oxlint-disable typescript/unbound-method */

// uncurryThis・getterOf・reflectApply は、コンテンツスクリプトと共通（src/shared/intrinsics.ts。#97）。
import { accessorOf, getterOf, reflectApply, uncurryThis } from "../shared/intrinsics";

export { accessorOf, getterOf, reflectApply, uncurryThis };

/** 値を、文字列にする（String(value) と同じ規則。String は、読み込み時のもの）。 */
const StringNative = String;
export const toText = (value: unknown): string => StringNative(value);

const NumberNative = Number;
/** 値を、数にする（Number(value) と同じ規則。Number は、読み込み時のもの。#265）。 */
export const toNumber = (value: unknown): number => NumberNative(value);

export const stringIndexOf = uncurryThis(String.prototype.indexOf as (this: string, search: string, position?: number) => number);
export const stringSlice = uncurryThis(String.prototype.slice as (this: string, start?: number, end?: number) => string);
export const stringCharCodeAt = uncurryThis(String.prototype.charCodeAt as (this: string, index: number) => number);
export const stringToLowerCase = uncurryThis(String.prototype.toLowerCase as (this: string) => string);

// ---------- 配列への写し（Array.from・Array.prototype.push を使わない。#117） ----------
// 生成物は、Array.from・Array.prototype の添字の setter・HTMLCollection/NodeList の length の getter を差し替えられる。
// 長さと要素の取り出しは、呼び出し側が読み込み時に保持した関数で行い、ここでは、配列の添字を定義（[[DefineOwnProperty]]）
// で足す（代入は、Array.prototype の添字の setter を呼びうるため）。記述子は、プロトタイプを持たない（Object.prototype
// の get・set を差し替えられても、アクセサの記述子にならない）。

const defineOwn = Reflect.defineProperty;

/** 配列の末尾に、定義で足す（push や添字への代入は、Array.prototype の差し替え・添字の setter を通りうる）。 */
export function pushOwn<T>(array: T[], value: T): void {
  defineOwn(array, array.length, { __proto__: null, value, writable: true, enumerable: true, configurable: true } as PropertyDescriptor);
}

/** 長さ length の一覧を、at(i) で 1 つずつ取り出して、新しい配列にする。 */
export function listToArray<T>(length: number, at: (index: number) => T): T[] {
  const out: T[] = [];
  for (let i = 0; i < length; i += 1) pushOwn(out, at(i));
  return out;
}

const DOMExceptionNative = DOMException;
/** DOMException を作る（DOMException は、読み込み時のもの）。 */
export const domException = (message: string, name: string): DOMException => new DOMExceptionNative(message, name);

// ---------- 弱参照の表（WeakMap.prototype の get・set は、生成物が差し替えられる。#331） ----------

const WeakMapNative = WeakMap;
const weakMapGet = uncurryThis(WeakMap.prototype.get as (this: WeakMap<WeakKey, unknown>, key: WeakKey) => unknown);
const weakMapSet = uncurryThis(WeakMap.prototype.set as (this: WeakMap<WeakKey, unknown>, key: WeakKey, value: unknown) => unknown);

/** key ごとに make を 1 回だけ呼び、覚えた値を返す関数を作る。value は undefined にできない。 */
export function weakMemo<K extends WeakKey, V>(make: (key: K) => V): (key: K) => V {
  const values = new WeakMapNative<WeakKey, unknown>();
  return (key) => {
    let value = weakMapGet(values, key) as V | undefined;
    if (value === undefined) {
      value = make(key);
      weakMapSet(values, key, value);
    }
    return value;
  };
}

// ---------- 文字の比較（toLowerCase・正規表現を使わない） ----------

/**
 * text の [from, to) が、word（小文字の ASCII）と、ASCII の大文字・小文字を区別せずに一致するか。
 * HTML の要素名と同じく、ASCII の大文字だけを小文字とみなす（"K"（ケルビン記号）などは、k としない）。
 */
export function equalsAsciiIgnoreCase(text: string, from: number, to: number, word: string): boolean {
  if (to - from !== word.length) return false;
  for (let i = 0; i < word.length; i += 1) {
    const code = stringCharCodeAt(text, from + i);
    const lower = code >= 65 && code <= 90 ? code + 32 : code;
    if (lower !== stringCharCodeAt(word, i)) return false;
  }
  return true;
}

// ---------- URL（リンクのクリックの扱いで使う。#47） ----------
// 生成物は、window.URL・URL.prototype の href・protocol の getter を差し替えて、内部のアンカー（#sec1）の
// クリックを、任意の外部 URL を開く依頼にすり替えられた（new URL(…) の結果を、偽の値にできる）。
// URL のコンストラクターと、アクセサの getter は、読み込み時に、取り出したものを使う。

const URLNative = URL;
const getUrlHref = accessorOf<string>(URL.prototype, "href");
const getUrlProtocol = accessorOf<string>(URL.prototype, "protocol");

export interface ParsedUrl {
  href: string;
  protocol: string;
}

/** URL を解釈する（読み込み時の URL・getter を使う）。解釈できなければ null。base は、相対 URL を解決する基準。 */
export function parseUrl(input: string, base?: string): ParsedUrl | null {
  try {
    const url = new URLNative(input, base);
    return {
      href: toText(getUrlHref(url)),
      protocol: toText(getUrlProtocol(url)),
    };
  } catch {
    return null;
  }
}

const decodeUriComponentNative = decodeURIComponent;
/** decodeURIComponent（読み込み時のもの）。不正な % があれば、例外（URIError）。 */
export const decodeUriComponent = (text: string): string => decodeUriComponentNative(text);

const CODE_SPACE = 32;
/**
 * 先頭と末尾の、C0 制御文字と空白（U+0000〜U+0020）を取り除く。URL の解釈（WHATWG URL）と同じ範囲
 * （String.prototype.trim は、全角空白・NBSP なども取り除くので、使わない。差し替えにも備える）。
 */
export function trimUrlSpaces(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && stringCharCodeAt(text, start) <= CODE_SPACE) start += 1;
  while (end > start && stringCharCodeAt(text, end - 1) <= CODE_SPACE) end -= 1;
  return stringSlice(text, start, end);
}
