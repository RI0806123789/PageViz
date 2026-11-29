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

const { apply: reflectApplyNative, getOwnPropertyDescriptor: getDescriptorNative } = Reflect;
const bindNative = Function.prototype.bind;
const callNative = Function.prototype.call;

/** fn を、this を最初の引数として受け取る関数にする（呼ぶとき、Function.prototype.call を引かない）。 */
export function uncurryThis<This, Args extends unknown[], Result>(
  fn: (this: This, ...args: Args) => Result,
): (self: This, ...args: Args) => Result {
  return reflectApplyNative(bindNative, callNative, [fn]) as (self: This, ...args: Args) => Result;
}

/** Reflect.apply（読み込み時のもの）。 */
export const reflectApply: typeof Reflect.apply = reflectApplyNative;

/** プロトタイプのアクセサの getter を、取り出す（なければ null）。 */
export function getterOf(proto: object, key: PropertyKey): ((self: unknown) => unknown) | null {
  const get = getDescriptorNative(proto, key)?.get;
  return get ? uncurryThis(get as (this: unknown) => unknown) : null;
}

/** 値を、文字列にする（String(value) と同じ規則。String は、読み込み時のもの）。 */
const StringNative = String;
export const toText = (value: unknown): string => StringNative(value);

export const stringIndexOf = uncurryThis(String.prototype.indexOf as (this: string, search: string, position?: number) => number);
export const stringSlice = uncurryThis(String.prototype.slice as (this: string, start?: number, end?: number) => string);
export const stringCharCodeAt = uncurryThis(String.prototype.charCodeAt as (this: string, index: number) => number);

const DOMExceptionNative = DOMException;
/** DOMException を作る（DOMException は、読み込み時のもの）。 */
export const domException = (message: string, name: string): DOMException => new DOMExceptionNative(message, name);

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
