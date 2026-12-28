// 実行時の型の判定の、共通の部品（chrome.* にも DOM にも触れない）。
// 境界（メッセージ・ストレージ・外部の応答）から届く値は、型の宣言だけでは信用できないので、
// 値を読む前に、ここの部品で形を確かめる。

import { safeString } from "./text";

// 読み込み時に取り出して持つ。viewer（生成物のスクリプトと同じ Realm）も parseViewerMessage で isRecord を使うため、
// 生成物が後から Array.isArray を差し替えても、判定が変わらないようにする（#96）。
const isArray = Array.isArray;

/** 配列ではない、普通のオブジェクト（null を除く）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !isArray(value);
}

/**
 * 判別共用体の `switch` の、網羅性の検査。
 * すべての分岐を扱った後の `default:` で呼ぶと、分岐を足し忘れたとき、型検査（`never` に代入できない）で見つかる。
 * 実行時に（型の保証を超えた値が届いて）到達した場合は、黙って進まず、例外にする。
 */
export function assertNever(value: never, context = "判別共用体"): never {
  let shown: string;
  try {
    shown = JSON.stringify(value) ?? safeString(value);
  } catch {
    shown = safeString(value);
  }
  throw new Error(`${context}: 扱っていない値です（${shown.slice(0, 100)}）`);
}
