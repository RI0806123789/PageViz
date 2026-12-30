// WCAG のコントラスト比と、半透明の色の合成。図解の配色の検査（テスト・計測）と、viewer の配色の補正
// （src/viewer/contrast.ts。#286）で共通。
//
// viewer では、生成物のスクリプトが動いた後にも呼ぶので、計算には、配列の map・sort や分割代入（反復子）など、差し替えられる
// 組み込みを使わず、添字で読む。hexToRgb は、文字列の操作を使うので、生成物の色には使わない（viewer では、読み込み時に、
// パレットの値を変換するだけ）。

export type Rgb = [number, number, number];

/** 通常の大きさの文字に必要な、WCAG AA のコントラスト比。 */
export const WCAG_AA = 4.5;

/** #rrggbb を RGB にする。 */
export function hexToRgb(hex: string): Rgb {
  const at = (start: number): number => parseInt(hex.slice(start, start + 2), 16);
  return [at(1), at(3), at(5)];
}

/** WCAG の相対輝度（0〜1）。 */
export function luminance(rgb: Rgb): number {
  const linear = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
}

/** 2 色のコントラスト比（1〜21）。 */
export function contrastOf(a: Rgb, b: Rgb): number {
  const first = luminance(a);
  const second = luminance(b);
  return first > second ? (first + 0.05) / (second + 0.05) : (second + 0.05) / (first + 0.05);
}

/** 2 色（#rrggbb）のコントラスト比。 */
export const contrast = (a: string, b: string): number => contrastOf(hexToRgb(a), hexToRgb(b));

/** 透明度 alpha の色 top を、不透明な色 bottom の上に重ねた色。 */
export function composite(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  const mix = (i: 0 | 1 | 2): number => top[i] * alpha + bottom[i] * (1 - alpha);
  return [mix(0), mix(1), mix(2)];
}
