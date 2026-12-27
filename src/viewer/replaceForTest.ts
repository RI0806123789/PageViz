// テスト用: 組み込み（プロトタイプのメソッド・アクセサ、グローバル）を、処理の間だけ差し替える（#269）。
// 生成物のスクリプトによる差し替えを、再現するためのもの。natives.test.ts と primordials.test.ts で共通。

/**
 * target[key] を descriptor で差し替えて run を実行し、必ず元に戻す。run の戻り値を返す。
 * 書かなかった属性（writable など）は、元の値を引き継ぐ。親から受け継いだプロパティなら、自分のプロパティとして足し、後で外す。
 * 確かめる（expect）のは、戻した後に行うこと（テストの道具も、同じ組み込みを使うため）。
 */
export function withReplaced<T>(target: object, key: PropertyKey, descriptor: PropertyDescriptor, run: () => T): T {
  if (!(key in target)) throw new Error(`プロパティがない: ${String(key)}`);
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { ...descriptor, configurable: true });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  }
}
