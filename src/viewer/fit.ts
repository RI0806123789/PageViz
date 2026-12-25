// 1 画面の図解（#80。<main class="viz-screen">）を、画面に収める（最終手段の縮小）。
//
// 部品集（kit.ts）が、main を画面の縦横いっぱいの段組みにする。プロンプトで量を 1 画面分に絞らせているが、
// それでも中身が画面より高いと、main が画面より高くなる。そのときだけ、main を transform: scale で縮めて、
// 画面の高さに収める。縮めた分、main の幅と最小の高さを 1/倍率 に広げてから縮めるので、見た目は、画面の縦横いっぱいのまま。
// 縮小時は position: absolute; top: 0; left: 0 で通常フローから外し、縮小前のレイアウト高さが <body> と
// documentElement.scrollHeight を押し広げないようにする（#108）。
// 画面の高さは、横のスクロールバーの分を除いた <html> の clientHeight で測り、main の最小の高さも同じ値（px）にそろえる（#93）。
//
// - 倍率は、収まる最大の値を二分探索で求める（縮めると、幅が広がって並べ直されるので、高さは倍率に比例しない）。
// - 下限（SCREEN_MIN_SCALE）より縮めない。下限でも収まらなければ、下限で止め、はみ出した分はスクロールで見る
//   （内容は切り捨てない）。
// - 収まっていれば（倍率 1）、縮めない（position・transform などを外す。最小の高さだけは、画面の高さの px で当てる。#93）。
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

/**
 * 倍率に応じた、main のインラインのスタイル。
 * 縮めるときは position: absolute; top: 0; left: 0 で通常フローから外す（#108）。
 * transform: scale() は見た目だけを縮めるため、通常フローのままでは <body> と documentElement.scrollHeight が
 * 縮小前のレイアウト高さ（min-height: 画面の高さ / 倍率 を含む）のまま残り、図解の下に余白と縦スクロールバーが生じる。
 * 絶対配置にするとスクロール範囲が変換後の視覚ボックスにそろい、収まればスクロールなし、下限超過時も
 * 余計な下部余白なしで縦スクロールでき、幅の広い表の横スクロールも保たれる。
 * 最小の高さは、倍率 1 でも、収まりを比べる基準（<html> の clientHeight）と同じ px で当てる（#93）。
 * 部品集の min-height:100vh のままだと、横のスクロールバーがある画面では、vh がスクロールバーの分を引かないので、
 * main が、どの倍率でも基準より高くなり、収まる図解まで下限の倍率に縮められていた。
 * 画面の高さが読めない（0）ときは、最小の高さを当てない（部品集の 100vh のまま）。
 */
export function screenStyles(scale: number, viewportHeight: number): Record<string, string> {
  const styles: Record<string, string> = {};
  const factor = scale < 1 ? 1 / scale : 1;
  if (scale < 1) {
    styles.position = "absolute";
    styles.top = "0";
    styles.left = "0";
    styles.transform = `scale(${scale})`;
    styles["transform-origin"] = "0 0";
    styles.width = `${100 * factor}%`;
  }
  if (viewportHeight > 0) styles["min-height"] = `${viewportHeight * factor}px`;
  return styles;
}

const STYLE_NAMES = ["position", "top", "left", "transform", "transform-origin", "width", "min-height"] as const;

function applyScale(main: Element, scale: number, viewportHeight: number): void {
  const styles = screenStyles(scale, viewportHeight);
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
  const root = docRoot(doc);
  const fit = (height: number): number => {
    const scale = fitScale((candidate) => {
      applyScale(main, candidate, height);
      return rectOf(main).height;
    }, height);
    applyScale(main, scale, height);
    return scale;
  };
  const height = clientHeightOf(root);
  const scale = fit(height);
  // 横スクロールバーの出入りに一度だけ追従する。
  const nextHeight = clientHeightOf(root);
  return nextHeight === height ? scale : fit(nextHeight);
}
