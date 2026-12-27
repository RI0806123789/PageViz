// 計算済みのスタイルの値から、利用者に見えない（描かれない）かを判断する（#269。visibility.ts から分けた）。
// 不透明度・変形・色のアルファ・影・文字の形の切り抜きなど。CSS の値の解釈だけを持ち、文書をたどらず、書き換えない。
// 要素と祖先のたどり方・刈り取りは visibility.ts、計算済みのスタイルの取得も、そちらで行う。
import { tagOf } from "./dom";

// 透明とみなす不透明度（opacity の積・色のアルファ）。これ未満は、人の目には見えない（#46。以前は、ちょうど 0 だけで、
// opacity: 0.001 の文字を素通りさせた）。
const MIN_VISIBLE_ALPHA = 0.01;
// 見えるとみなす文字の大きさ（px）。これ未満は、読めない（以前は、ちょうど 0 だけで、font-size: 0.01px を素通りさせた）。
const MIN_VISIBLE_FONT_PX = 1;

// opacity（計算済みの値）。指定がない・読めないときは 1。
export function opacityOf(style: CSSStyleDeclaration): number {
  const value = style.opacity === "" ? 1 : Number(style.opacity);
  let opacity = Number.isFinite(value) ? value : 1;
  if (style.display === "contents") return 1;
  const filter = style.filter;
  if (filter && filter !== "none") {
    for (const match of filter.matchAll(/(?:^|\s)opacity\(([^()]*)\)/gi)) {
      const amount = match[1]?.trim() ?? "";
      const alpha = parseFloat(amount) / (amount.endsWith("%") ? 100 : 1);
      if (Number.isFinite(alpha)) opacity *= Math.max(0, Math.min(1, alpha));
    }
  }
  return opacity;
}

// 回転では軸の成分が 0 になりうるため、列の長さで横・縦の倍率を測る。
function collapsed(style: CSSStyleDeclaration): boolean {
  const nearZero = (n: number): boolean => Math.abs(n) < 1e-6;
  const scale = style.scale;
  if (scale && scale !== "none") {
    const axes = scale.split(/\s+/, 2);
    if (axes.some((axis) => nearZero(parseFloat(axis) / (axis.endsWith("%") ? 100 : 1)))) return true;
  }
  const transform = style.transform;
  if (!transform || transform === "none") return false;
  const matrix = /^matrix(3d)?\(([^()]+)\)$/.exec(transform);
  if (matrix) {
    const values = matrix[2]!.split(",").map(Number);
    const stride = matrix[1] ? 4 : 2;
    return nearZero(Math.hypot(values[0]!, values[1]!)) || nearZero(Math.hypot(values[stride]!, values[stride + 1]!));
  }
  // jsdom など、行列に変換されない環境。
  const raw = /^scale(?:x|y|3d)?\(([^()]+)\)$/i.exec(transform);
  return !!raw && raw[1]!.split(",", 2).some((axis) => nearZero(parseFloat(axis)));
}

// 色のアルファ（0〜1）。計算済みの値（rgb()・rgba()・color()・oklch() などの「/ アルファ」・transparent）を読む。
// 読めない形なら 1（見えるとみなす。読めない値で、本文を消さない）。
export function colorAlpha(value: string): number {
  const color = value.trim().toLowerCase();
  if (color === "") return 1;
  if (color === "transparent") return 0;
  const match = /^[a-z-]+\((.*)\)$/.exec(color);
  if (!match) return 1;
  const inner = match[1] as string;
  let alpha: string | undefined;
  const slash = inner.lastIndexOf("/");
  if (slash >= 0) {
    alpha = inner.slice(slash + 1);
  } else {
    const parts = inner.split(",");
    if (parts.length === 4) alpha = parts[3];
  }
  if (alpha === undefined) return 1;
  const text = alpha.trim();
  if (text === "none") return 0;
  const number = parseFloat(text);
  if (!Number.isFinite(number)) return 1;
  return text.endsWith("%") ? number / 100 : number;
}

// text-shadow が、見える影を持つか（どれか 1 つの影の色が、透明でない）。
const SHADOW_COLOR_PATTERN = /(?:transparent|currentcolor|[a-z-]+\([^)]*\))/gi;
function hasVisibleShadow(shadow: string): boolean {
  const value = shadow.trim();
  if (value === "" || value === "none") return false;
  const colors = value.match(SHADOW_COLOR_PATTERN);
  if (!colors) return true; // 色を読めない（見えるとみなす）
  return colors.some((color) => colorAlpha(color) >= MIN_VISIBLE_ALPHA);
}

// 文字の塗り（-webkit-text-fill-color。Chrome は、color ではなく、これで文字を塗る）・縁取り・影の、どれも見えない。
function hasTransparentText(style: CSSStyleDeclaration): boolean {
  const fill = style.getPropertyValue("-webkit-text-fill-color") || style.color;
  if (colorAlpha(fill) >= MIN_VISIBLE_ALPHA) return false;
  const strokeWidth = parseFloat(style.getPropertyValue("-webkit-text-stroke-width"));
  if (Number.isFinite(strokeWidth) && strokeWidth > 0) {
    const stroke = style.getPropertyValue("-webkit-text-stroke-color") || style.color;
    if (colorAlpha(stroke) >= MIN_VISIBLE_ALPHA) return false;
  }
  return !hasVisibleShadow(style.getPropertyValue("text-shadow") || style.textShadow || "");
}

// 背景を、文字の形に切り抜いて見せる（background-clip: text。グラデーションの見出しの定番）。文字の塗りが透明でも、
// 背景が見えるので、透明な文字とはみなさない。子孫の文字も、切り抜きに使われるので、子孫にも及ぶ。
export function clipsBackgroundToText(style: CSSStyleDeclaration): boolean {
  const clip = `${style.getPropertyValue("background-clip")} ${style.getPropertyValue("-webkit-background-clip")}`;
  if (!/\btext\b/.test(clip)) return false;
  const image = style.getPropertyValue("background-image");
  return (image !== "" && image !== "none") || colorAlpha(style.getPropertyValue("background-color")) >= MIN_VISIBLE_ALPHA;
}

// 要素と、その子孫のすべてが、描かれない: 箱がない（display:none）・描画の省略（content-visibility:hidden。
// hidden="until-found" もこれになる）・透明（opacity。子孫は上書きできない。祖先の opacity との積で判断する）。
const INLINE_REPLACED = new Set(["img", "video", "canvas", "iframe", "embed", "object", "input"]);
export function hidesSubtree(el: Element, style: CSSStyleDeclaration, opacity: number): boolean {
  if (style.display === "none" || style.contentVisibility === "hidden" || opacity < MIN_VISIBLE_ALPHA) return true;
  // ボックスのない要素と、置換要素以外の HTML インラインには変形が適用されない。
  if (style.display === "contents") return false;
  if (style.display === "inline" && el instanceof HTMLElement && !INLINE_REPLACED.has(tagOf(el))) return false;
  return collapsed(style);
}

// 要素の「直接の文字」が、描かれない: 見えない（visibility は継承するが、子孫が上書きできる）・文字が極小・透明な文字色
// （どれも、子孫が上書きできる）。子孫は、それぞれのスタイルで、別に判断する。
// textBackground: 自分か祖先が、背景を文字の形に切り抜いている（透明な文字でも、背景が見える）。
export function hidesOwnText(style: CSSStyleDeclaration, textBackground = false): boolean {
  if (isInvisible(style)) return true;
  if (style.fontSize !== "" && parseFloat(style.fontSize) < MIN_VISIBLE_FONT_PX) return true;
  return !textBackground && hasTransparentText(style);
}

export function isInvisible(style: CSSStyleDeclaration): boolean {
  return style.visibility === "hidden" || style.visibility === "collapse";
}
