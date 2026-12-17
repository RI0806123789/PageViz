// 組み込みの関数・アクセサを、読み込み時に取り出して、プロパティを引かない形で呼ぶための部品（#97）。
// コンテンツスクリプト（src/content/dom.ts）と viewer（src/viewer/primordials.ts・natives.ts）の、両方の守りの土台。
// 以前は、それぞれに別々に書かれていて、取り出せないときの扱いなどが食い違っていた。
// 各コンテキストは、別々にバンドルされるので、このモジュールも、それぞれの中で、読み込み時に評価される。
//
// uncurryThis(fn) = Function.prototype.call.bind(fn)。束縛した関数の呼び出しは、プロパティを引かない
// （bind・call・Reflect.apply は、ここで、1 回だけ引く）。

// このファイルでは、プロトタイプのメソッドを、取り出して保持する（それが目的）。
/* oxlint-disable typescript/unbound-method */

const {
  apply: reflectApplyNative,
  getOwnPropertyDescriptor: getDescriptorNative,
  getPrototypeOf: getPrototypeOfNative,
} = Reflect;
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

/**
 * プロトタイプのアクセサの getter を、取り出す（なければ null）。そのプロトタイプ自身になければ、親をたどる
 * （Chromium では、自身にある。jsdom は、URL の href などを、親のプロトタイプに持つ）。
 */
export function getterOf(proto: object, key: PropertyKey): ((self: unknown) => unknown) | null {
  for (let current: object | null = proto; current !== null; current = getPrototypeOfNative(current)) {
    const descriptor = getDescriptorNative(current, key);
    if (!descriptor) continue;
    return descriptor.get ? uncurryThis(descriptor.get as (this: unknown) => unknown) : null;
  }
  return null;
}

/**
 * プロトタイプのアクセサを読む関数（getterOf）。取り出せなければ（この環境にない）、対象のプロパティを、直接読む。
 * 取り出せないときの扱いは、コンテンツスクリプトと viewer で、これに揃える（#97）。
 */
export function accessorOf<T>(proto: object, key: string): (self: object) => T {
  const get = getterOf(proto, key);
  if (get) return get as (self: object) => T;
  return (self) => (self as Record<string, unknown>)[key] as T;
}
