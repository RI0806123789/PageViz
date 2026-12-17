// 1 画面の図解（#80。<main class="viz-screen">）を、画面に収める（最終手段の縮小）。
//
// 部品集（kit.ts）が、main を画面の縦横いっぱいの段組みにする。プロンプトで量を 1 画面分に絞らせているが、
// それでも中身が画面より高いと、main が画面より高くなる。そのときだけ、main を transform: scale で縮めて、
// 画面の高さに収める。縮めた分、main の幅と最小の高さを 1/倍率 に広げてから縮めるので、見た目は、画面の縦横いっぱいのまま。
//
// - 倍率は、収まる最大の値を二分探索で求める（縮めると、幅が広がって並べ直されるので、高さは倍率に比例しない）。
// - 下限（SCREEN_MIN_SCALE）より縮めない。下限でも収まらなければ、下限で止め、はみ出した分はスクロールで見る
//   （内容は切り捨てない）。
// - 収まっていれば（倍率 1）、何もしない（main のインラインのスタイルを外す）。
// - 生成物の CSS が勝たないよう、main のインラインのスタイルにする。文書の操作は、natives.ts の保持した関数で行う。
// - 描画アニメーション（draw.ts）のカーソルは、getScreenCTM・getBoundingClientRect で位置を読むので、縮めても合う。
import { SCREEN_CLASS, SCREEN_MIN_SCALE } from "../shared/constants";
import { clientHeightOf, docRoot, queryAllOf, rectOf, removeStyleProperty, setStyleProperty } from "./natives";

// 二分探索の回数。倍率の誤差は (1 - 下限) / 2^回数（0.25 / 64 ≒ 0.004）。
const SEARCH_STEPS = 6;
// 高さの比較の誤差（小数の px の丸め）。
const TOLERANCE_PX = 0.5;

/**
 * 画面に収まる倍率を求める（DOM に触れない計算。単体テストの対象）。
 * @param heightAt 倍率を当てはめたときの、見た目の高さ（px）を返す
 * @param viewportHeight 画面の高さ（px）
 * @param minScale 倍率の下限
 * @returns 1（縮めない）〜 minScale
 */
export function fitScale(heightAt: (scale: number) => number, viewportHeight: number, minScale: number = SCREEN_MIN_SCALE): number {
  if (!(viewportHeight > 0) || heightAt(1) <= viewportHeight + TOLERANCE_PX) return 1;
  if (heightAt(minScale) > viewportHeight + TOLERANCE_PX) return minScale;
  let fits = minScale;
  let tooBig = 1;
  for (let i = 0; i < SEARCH_STEPS; i += 1) {
    const mid = (fits + tooBig) / 2;
    if (heightAt(mid) <= viewportHeight + TOLERANCE_PX) fits = mid;
    else tooBig = mid;
  }
  return fits;
}

/** 倍率に応じた、main のインラインのスタイル。倍率 1 なら空（外す）。 */
export function screenStyles(scale: number): Record<string, string> {
  if (scale >= 1) return {};
  const inverse = 100 / scale;
  return {
    transform: `scale(${scale})`,
    "transform-origin": "0 0",
    width: `${inverse}%`,
    "min-height": `${inverse}vh`,
  };
}

const STYLE_NAMES = ["transform", "transform-origin", "width", "min-height"] as const;

function applyScale(main: Element, scale: number): void {
  const styles = screenStyles(scale);
  for (const name of STYLE_NAMES) {
    const value = styles[name];
    if (value === undefined) removeStyleProperty(main, name);
    else setStyleProperty(main, name, value);
  }
}

/** 1 画面の図解の main（body の直下の main.viz-screen）。なければ null。 */
export function screenMainOf(doc: Document): Element | null {
  return queryAllOf(docRoot(doc), `body > main.${SCREEN_CLASS}`)[0] ?? null;
}

/**
 * 1 画面の図解を、画面に収める。書き込み・追記・画面の大きさの変化のたびに呼ぶ。
 * 1 画面の図解でなければ、何もしない。当てはめた倍率を返す（1 = 縮めていない）。
 */
export function fitScreen(doc: Document): number {
  const main = screenMainOf(doc);
  if (!main) return 1;
  const viewportHeight = clientHeightOf(docRoot(doc));
  const scale = fitScale(
    (candidate) => {
      applyScale(main, candidate);
      return rectOf(main).height; // transform を含む、見た目の高さ
    },
    viewportHeight,
  );
  applyScale(main, scale);
  return scale;
}
