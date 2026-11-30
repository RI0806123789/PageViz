// オーバーレイを Top Layer に載せ直す頻度の上限（overlay.ts の keepOnTopLayer。#38）。chrome.* にも DOM にも触れない
// （promotion.test.ts が確かめる）。
//
// 載せ合いを続けないための上限は、通算ではなく、時間あたりの回数にする。以前は通算 50 回で、ページが popover を
// 50 回以上出し入れすると、上限を使い切って、それ以後は、載せ直さなかった（結果の上に、ページの画面が残った）。

/** 載せ直しの頻度を数える、時間の窓（ミリ秒） */
export const PROMOTION_WINDOW_MS = 1_000;
/** 窓の中で、載せ直してよい回数 */
export const MAX_PROMOTIONS_PER_WINDOW = 5;

/**
 * 今、載せ直してよいか。よければ 0、まだなら、待つべきミリ秒（1 以上）を返す。
 * times は、載せ直した時刻（古い順）。窓の外になった分は、取り除く（書き換える）。
 * 上限を超えても、捨てずに、窓が空くまで遅らせる（呼び出し側は、返った時間の後に、もう一度呼ぶ）。
 */
export function promotionDelay(
  times: number[],
  now: number,
  windowMs = PROMOTION_WINDOW_MS,
  max = MAX_PROMOTIONS_PER_WINDOW,
): number {
  while (times.length > 0 && now - (times[0] ?? now) >= windowMs) times.shift();
  if (times.length < max) return 0;
  return Math.max(1, windowMs - (now - (times[0] ?? now)));
}
