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

function factor(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n / (value.endsWith("%") ? 100 : 1) : 1;
}

// 平行移動を除いた CSS 行列。親子の変形が相殺されるため、合成後に文字の倍率を求める。
export type Transform = readonly [number, number, number, number];
export const IDENTITY: Transform = [1, 0, 0, 1];

function compose([a, b, c, d]: Transform, x: number, y: number, u: number, v: number): Transform {
  return [a * x + c * y, b * x + d * y, a * u + c * v, b * u + d * v];
}

export function textScale([a, b, c, d]: Transform): number {
  // 最小特異値 = |行列式| / 最大特異値。列の長さだけでは斜め方向の縮小を見落とす。
  const largest = (Math.hypot(a + d, b - c) + Math.hypot(a - d, b + c)) / 2;
  return largest === 0 ? 0 : Math.abs(a * d - b * c) / largest;
}

// 個別の rotate は transform の行列に含まれず、scale の前に合成する。
function rotatePlane(parent: Transform, rotate: string): Transform {
  const match = /^(?:z\s+)?([+-]?[\d.e+-]+)(deg|turn|grad|rad)$/.exec(rotate);
  if (!match) return parent;
  const angle = Number(match[1]);
  const unit = match[2];
  const radians = unit === "rad" ? angle : angle * Math.PI / (unit === "turn" ? 0.5 : unit === "grad" ? 200 : 180);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return compose(parent, cos, sin, -sin, cos);
}

export function transformOf(el: Element, style: CSSStyleDeclaration, parent = IDENTITY): Transform {
  if (style.display === "contents") return parent;
  const zoom = factor(style.zoom || "1");
  const inline = style.display === "inline" && el instanceof HTMLElement && !INLINE_REPLACED.has(tagOf(el));
  const [x = 1, y = x] = !inline && style.scale ? style.scale.split(/\s+/, 2).map(factor) : [];
  const rotated = !inline && style.rotate && style.rotate !== "none" ? rotatePlane(parent, style.rotate) : parent;
  const scaled = x === 1 && y === 1 && zoom === 1 ? rotated : compose(rotated, x * zoom, 0, 0, y * zoom);
  const transform = style.transform;
  if (inline || !transform || transform === "none") return scaled;
  const matrix = /^matrix(3d)?\(([^()]+)\)$/.exec(transform);
  if (matrix) {
    const values = matrix[2]!.split(",").map(Number);
    const stride = matrix[1] ? 4 : 2;
    return compose(scaled, values[0]!, values[1]!, values[stride]!, values[stride + 1]!);
  }
  // jsdom では行列に変換されない。
  const raw = /^scale(x|y|3d)?\(([^()]+)\)$/i.exec(transform);
  if (!raw) return scaled;
  const [first = 1, second = first] = raw[2]!.split(",", 2).map((axis) => factor(axis.trim()));
  const axis = raw[1]?.toLowerCase();
  return compose(scaled, axis === "y" ? 1 : first, 0, 0, axis === "x" ? 1 : second);
}

// 色関数の中のカンマと、影・背景レイヤー・色停止点の区切りを区別する。
function cssList(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    if (value[i] === ")") depth--;
    if (depth === 0 && value[i] === ",") {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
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

const MAX_SHADOW_OFFSET_EM = 64;
const MAX_SHADOW_BLUR_EM = 4;

function hasVisibleShadow(shadow: string, style: CSSStyleDeclaration): boolean {
  if (!shadow || shadow === "none") return false;
  const fontSize = parseFloat(style.fontSize || "16");
  return cssList(shadow).some((layer) => {
    const color = /\b[a-z-]+\([^)]*\)|\b[a-z]+\b/i.exec(layer)?.[0];
    if (colorAlpha(!color || color === "currentcolor" ? style.color : color) < MIN_VISIBLE_ALPHA) return false;
    const lengths = layer.replace(color ?? "", "").trim().split(/\s+/).map((length) => Math.abs(factor(length)));
    const [x = 0, y = 0, blur = 0] = lengths;
    return Math.max(x, y) <= fontSize * MAX_SHADOW_OFFSET_EM && blur <= fontSize * MAX_SHADOW_BLUR_EM;
  });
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
  return !hasVisibleShadow(style.getPropertyValue("text-shadow") || style.textShadow || "", style);
}

// 背景を、文字の形に切り抜いて見せる（background-clip: text。グラデーションの見出しの定番）。文字の塗りが透明でも、
// 背景が見えるので、透明な文字とはみなさない。子孫の文字も、切り抜きに使われるので、子孫にも及ぶ。
export function clipsBackgroundToText(style: CSSStyleDeclaration): boolean {
  const clip = `${style.getPropertyValue("background-clip")} ${style.getPropertyValue("-webkit-background-clip")}`;
  if (!/\btext\b/.test(clip)) return false;
  const image = style.getPropertyValue("background-image");
  if (colorAlpha(style.getPropertyValue("background-color") || "transparent") >= MIN_VISIBLE_ALPHA) return true;
  if (!image || image === "none") return false;
  return cssList(image).some((layer) => {
    if (layer === "none") return false;
    const gradient = /^[\w-]+-gradient\((.*)\)$/i.exec(layer);
    if (!gradient) return true;
    return cssList(gradient[1]!).some((stop) => {
      // 方向・形・補間方法や位置だけの指定を、色名と取り違えない。
      if (/^(?:to|from|at|in|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner)\b/i.test(stop)) return false;
      const token = /^(?:[a-z-]+\([^)]*\)|[a-z]+|#[\da-f]+)/i.exec(stop)?.[0];
      return token !== undefined && colorAlpha(token === "currentcolor" ? style.color : token) >= MIN_VISIBLE_ALPHA;
    });
  });
}

const INLINE_REPLACED = new Set(["img", "video", "canvas", "iframe", "embed", "object", "input"]);
// 回転の三角関数と行列積の丸めで境界上の値を除外しない。
function belowThreshold(value: number, threshold: number): boolean {
  return value < threshold * (1 - 1e-12);
}

export function hidesSubtree(el: Element, style: CSSStyleDeclaration, opacity: number, transform = transformOf(el, style)): boolean {
  if (style.display === "none" || style.contentVisibility === "hidden" || opacity < MIN_VISIBLE_ALPHA) return true;
  // 画像の代替テキストには文字サイズの判定がないため、画像自身で極小倍率を除く。
  const scale = textScale(transform);
  return scale === 0 || (belowThreshold(scale, 1e-6) && tagOf(el) === "img");
}

// 要素の「直接の文字」が、描かれない: 見えない（visibility は継承するが、子孫が上書きできる）・文字が極小・透明な文字色
// （どれも、子孫が上書きできる）。子孫は、それぞれのスタイルで、別に判断する。
// textBackground: 自分か祖先が、背景を文字の形に切り抜いている（透明な文字でも、背景が見える）。
export function hidesOwnText(style: CSSStyleDeclaration, textBackground = false, scale = 1): boolean {
  if (isInvisible(style)) return true;
  if (belowThreshold(parseFloat(style.fontSize || "16") * scale, MIN_VISIBLE_FONT_PX)) return true;
  return !textBackground && hasTransparentText(style);
}

export function isInvisible(style: CSSStyleDeclaration): boolean {
  return style.visibility === "hidden" || style.visibility === "collapse";
}
